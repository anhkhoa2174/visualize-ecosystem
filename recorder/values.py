"""Turns gdb.Value into the trace's Value objects. Pointers are never followed recursively."""
import itertools
import re

import gdb
import gdb.printing

MAX_ITEMS = 100
MAX_DEPTH = 6
MAX_TEXT = 200
STACK_BUDGET = 600  # array items per step, so big grids cannot blow up the trace
HEAP_BUDGET = 600
PATTERN = 0xFE


class Context:
    def __init__(self, heap):
        self.heap = heap
        self.stacks = []  # (low, high, sp) per thread
        self.live = []  # (start, end, owner) of every variable in a live frame, and globals
        self.alive = set()  # owners that are still on the stack
        self.assigned = set()  # names the last executed line assigned to
        self.name = None  # variable being converted
        self.targets = {}  # address of a pointer -> (target, owner of the target or None if dead)
        self.budget = 0
        self.locks = {}  # mutex address -> owning thread id, or None
        self.threads = {}  # pthread_t -> thread id
        self.learned = []  # blocks that just got a type


def scalar(text):
    return {"kind": "scalar", "text": text[:MAX_TEXT]}


def is_pattern(value):
    """True if every byte still holds the auto-var-init / libviz fill pattern."""
    size = value.type.strip_typedefs().sizeof
    if value.address is None or size < 4:
        return False
    data = bytes(gdb.selected_inferior().read_memory(int(value.address), min(size, 4096)))
    return data.count(PATTERN) == len(data)


def read_text(addr):
    data = b""
    try:
        for i in range(MAX_TEXT):
            byte = bytes(gdb.selected_inferior().read_memory(addr + i, 1))
            if byte == b"\0":
                break
            data += byte
    except gdb.error:
        return None
    return data.decode("utf-8", "backslashreplace")


def variable_at(ctx, addr):
    return next((v for v in ctx.live if v[0] <= addr < v[1]), None)


def classify(ctx, addr, holder):
    """Returns (status, heap block and offset, start of the variable pointed into)."""
    if addr == 0:
        return "null", None, None
    found = ctx.heap.find(addr)
    if found:
        return ("freed" if found[0].free_line is not None else "valid"), found, None
    variable = variable_at(ctx, addr)
    sp = next((sp for low, high, sp in ctx.stacks if low <= addr < high), None)
    if sp is None:
        if variable:
            return "valid", None, variable[0]
        return "unknown", None, None

    # A stack address can be reused by a later call, so remember who owned the target.
    if ctx.name in ctx.assigned:
        ctx.targets.pop(holder, None)
    seen = ctx.targets.get(holder)
    if seen and seen[0] == addr:
        owner = seen[1]
        if owner in ctx.alive and variable and variable[2] == owner:
            return "valid", None, variable[0]
        return "dead-frame", None, None
    if variable:
        owner, result = variable[2], ("valid", None, variable[0])
    elif addr < sp:  # -mno-red-zone: nothing live sits below sp
        owner, result = None, ("dead-frame", None, None)
    else:
        return "valid", None, None
    if holder is not None:
        ctx.targets[holder] = (addr, owner)
    return result


def pointer(value, target_type, ctx):
    addr = int(value)
    holder = int(value.address) if value.address is not None else None
    status, found, start = classify(ctx, addr, holder)
    out = {"kind": "pointer", "addr": hex(addr), "status": status}
    if start is not None and start != addr:
        out["base"], out["offset"] = hex(start), addr - start
    target = target_type.strip_typedefs()
    if found:
        block, offset = found
        out["blockId"], out["offset"] = block.id, offset
        if offset == 0 and block.type is None and block.free_line is None and target.code not in (
                gdb.TYPE_CODE_VOID, gdb.TYPE_CODE_FUNC) and 0 < target.sizeof <= block.size:
            block.type = target_type
            ctx.learned.append(block)
    if target.code == gdb.TYPE_CODE_INT and target.sizeof == 1 and status in ("valid", "unknown"):
        text = read_text(addr)
        if text is not None:
            out["text"] = text
    return out


def field(name, value, ctx, depth):
    try:
        converted = convert(value, ctx, depth)
        state = "ok"
    except (gdb.error, gdb.MemoryError, UnicodeError):
        converted, state = None, "unreadable"
    return {"name": name, "type": str(value.type), "addr": None, "state": state, "value": converted}


def pretty(value, printer, ctx, depth):
    hint = printer.display_hint() if hasattr(printer, "display_hint") else None
    summary = str(printer.to_string()) if hint == "string" or not hasattr(printer, "children") else None
    if summary is not None:
        return scalar(summary)
    children = list(itertools.islice(printer.children(), MAX_ITEMS * (2 if hint == "map" else 1) + 1))
    title = str(printer.to_string() or "")
    named = hint != "map" and hint != "array" and children and not str(children[0][0]).startswith("[")
    if named:
        return {"kind": "struct", "fields": [field(str(n), gdb.Value(c) if not isinstance(c, gdb.Value) else c, ctx, depth + 1)
                                             for n, c in children]}
    if hint == "map":
        pairs = zip(children[0::2], children[1::2])
        items = [{"kind": "struct", "fields": [field("key", k[1], ctx, depth + 1), field("value", v[1], ctx, depth + 1)]}
                 for k, v in itertools.islice(pairs, MAX_ITEMS)]
    else:
        items = [convert(c, ctx, depth + 1) for _, c in children[:MAX_ITEMS]]
    total = len(items)
    if len(children) > total * (2 if hint == "map" else 1):
        declared = re.search(r"(?:length|with) (\d+)", title)
        total = int(declared.group(1)) if declared else total + 1
    return {"kind": "array", "items": items, "total": total}


def items(total, element, ctx, depth):
    out = []
    for i in range(min(total, MAX_ITEMS)):
        if ctx.budget <= 0:
            break
        ctx.budget -= 1
        out.append(convert(element(i), ctx, depth + 1))
    return out


SYNC_NAMES = {"pthread_mutex_t": "mutex", "std::mutex": "mutex", "std::recursive_mutex": "mutex",
              "std::timed_mutex": "mutex", "pthread_cond_t": "cond", "std::condition_variable": "cond",
              "pthread_t": "thread", "std::thread": "thread"}


def sync_kind(kind):
    """'mutex', 'cond' or 'thread' for a synchronisation type, under any of its typedef names."""
    while True:
        name = kind.unqualified().name
        if name in SYNC_NAMES:
            return SYNC_NAMES[name]
        if kind.code != gdb.TYPE_CODE_TYPEDEF:
            return None
        kind = kind.target()


def sync(value, what, ctx):
    """What a mutex or a thread handle means, instead of the library's bytes."""
    if what == "thread":
        if value.type.strip_typedefs().code == gdb.TYPE_CODE_STRUCT:
            value = value["_M_id"]["_M_thread"]
        owner = ctx.threads.get(int(value))
        return None if owner is None else {"kind": "sync", "sync": what, "owner": owner}
    address = None if value.address is None else int(value.address)
    return {"kind": "sync", "sync": what, "owner": ctx.locks.get(address) if what == "mutex" else None}


def convert(value, ctx, depth=0):
    kind = value.type.strip_typedefs()
    code = kind.code
    if depth > MAX_DEPTH:
        return {"kind": "raw", "text": "…"}
    what = sync_kind(value.type)
    if what:
        found = sync(value, what, ctx)
        if found:
            return found
    if code == gdb.TYPE_CODE_PTR:
        if depth and is_pattern(value):
            return scalar("?")
        return pointer(value, value.type.strip_typedefs().target(), ctx)
    if code in (gdb.TYPE_CODE_REF, gdb.TYPE_CODE_RVALUE_REF):
        address = value.referenced_value().address
        return pointer(address, kind.target(), ctx)
    if code == gdb.TYPE_CODE_ARRAY:
        low, high = kind.range()
        total = max(high - low + 1, 0)
        return {"kind": "array", "total": total,
                "items": items(total, lambda i: value[low + i], ctx, depth)}
    if code in (gdb.TYPE_CODE_STRUCT, gdb.TYPE_CODE_UNION):
        printer = gdb.default_visualizer(value)
        if printer is not None:
            try:
                return pretty(value, printer, ctx, depth)
            except (gdb.error, gdb.MemoryError, UnicodeError, ValueError, OverflowError):
                return {"kind": "raw", "text": str(kind)[:MAX_TEXT]}
        fields = []
        for f in kind.fields():
            if not hasattr(f, "bitpos") or f.artificial:
                continue  # static members and vtable pointers
            fields.append(field(f.name or str(f.type), value[f], ctx, depth + 1))
        return {"kind": "struct", "fields": fields}
    if depth and is_pattern(value):
        return scalar("?")
    return scalar(str(value))


def has_flexible_member(element):
    kind = element.strip_typedefs()
    if kind.code != gdb.TYPE_CODE_STRUCT or not kind.fields():
        return False
    last = kind.fields()[-1].type.strip_typedefs()
    return last.code == gdb.TYPE_CODE_ARRAY and last.sizeof == 0


def block_value(block, ctx):
    """Contents of a live block whose element type is known."""
    element = block.type
    address = gdb.Value(block.addr).cast(element.pointer())
    if element.strip_typedefs().code == gdb.TYPE_CODE_STRUCT:
        try:
            element = address.dynamic_type.target()  # a Circle held through Shape*
            address = gdb.Value(block.addr).cast(element.pointer())
        except gdb.error:
            pass
    size = element.strip_typedefs().sizeof
    count = block.size // size
    if count == 1 or block.size % size or has_flexible_member(element):
        return convert(address.dereference(), ctx, 1)
    return {"kind": "array", "total": count,
            "items": items(count, lambda i: (address + i).dereference(), ctx, 0)}
