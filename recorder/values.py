"""Turns gdb.Value into the trace's Value objects. Pointers are never followed recursively."""
import itertools
import re

import gdb
import gdb.printing

MAX_ITEMS = 100
MAX_DEPTH = 6
MAX_TEXT = 200
PATTERN = 0xFE


class Context:
    def __init__(self, heap):
        self.heap = heap
        self.stack = (0, 0)
        self.sp = 0
        self.globals = []  # (start, end) of the source file's global variables
        self.innermost = []  # (start, end) of the innermost frame's variables (leaf locals sit below sp)
        self.dead = {}  # address of a pointer -> target that belonged to a finished frame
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


def classify(ctx, addr, holder):
    if addr == 0:
        return "null", None
    found = ctx.heap.find(addr)
    if found:
        return ("freed" if found[0].free_line is not None else "valid"), found
    if holder is not None and ctx.dead.get(holder) == addr:
        return "dead-frame", None
    low, high = ctx.stack
    if low <= addr < high:
        if addr < ctx.sp and not any(start <= addr < end for start, end in ctx.innermost):
            if holder is not None:
                ctx.dead[holder] = addr
            return "dead-frame", None
        return "valid", None
    if any(start <= addr < end for start, end in ctx.globals):
        return "valid", None
    return "unknown", None


def pointer(value, target_type, ctx):
    addr = int(value)
    holder = int(value.address) if value.address is not None else None
    status, found = classify(ctx, addr, holder)
    out = {"kind": "pointer", "addr": hex(addr), "status": status}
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


def convert(value, ctx, depth=0):
    kind = value.type.strip_typedefs()
    code = kind.code
    if depth > MAX_DEPTH:
        return {"kind": "raw", "text": "…"}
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
                "items": [convert(value[low + i], ctx, depth + 1) for i in range(min(total, MAX_ITEMS))]}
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


def block_value(block, ctx):
    """Contents of a live block whose element type is known."""
    element = block.type
    count = block.size // element.strip_typedefs().sizeof
    address = gdb.Value(block.addr).cast(element.pointer())
    if count == 1:
        return convert(address.dereference(), ctx, 1)
    return {"kind": "array", "total": count,
            "items": [convert((address + i).dereference(), ctx, 1) for i in range(min(count, MAX_ITEMS))]}
