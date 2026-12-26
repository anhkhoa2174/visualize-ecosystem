"""Follows the thread that holds libviz's run token, and reads every thread's state."""
import os
import re
import struct

import gdb

THREAD = struct.Struct("=IIQ")  # struct viz_thread
LOCK = struct.Struct("=QiI")  # struct viz_lock
STATES = {1: "ready", 2: "mutex", 3: "cond", 4: "join", 5: "other", 6: "done", 7: "other"}
SYMBOL = re.compile(r"^(.+?)(?: \+ (\d+))? in section")


def number(expression):
    return int(gdb.parse_and_eval(expression))


def thread_count():
    try:
        return number("viz_thread_count")
    except gdb.error:
        return 1


def current_id():
    return number("viz_current") if thread_count() > 1 else 0


def read(symbol, layout, count):
    if not count:
        return []
    base = number("(unsigned long)&" + symbol)
    data = bytes(gdb.selected_inferior().read_memory(base, layout.size * count))
    return [layout.unpack_from(data, i * layout.size) for i in range(count)]


def gdb_thread(viz_id):
    tid = number("viz_tids[%d]" % viz_id)
    return next((t for t in gdb.selected_inferior().threads() if t.ptid[1] == tid), None)


def source_breakpoints(source, symtab):
    """A new thread has no frame in the source yet (std::thread enters through library code):
    stop it at whichever source line it runs first."""
    lines = sorted({entry.line for entry in symtab.linetable() if entry.line})
    return [gdb.Breakpoint(source=source, line=line, internal=True, temporary=True) for line in lines]


def select_a_live_thread():
    """True if the selected thread had ended, so that another one was selected instead."""
    if not gdb.selected_inferior().pid:
        return False
    try:
        thread = gdb.selected_thread()
        if thread is not None and thread.is_valid():
            return False
    except (gdb.error, SystemError):  # GDB has already forgotten the thread
        pass
    gdb.selected_inferior().threads()[0].switch()
    return True


def follow(source, symtab, user_frame):
    """Stopped in viz_switched: bring the new token holder to its next position in the source."""
    while True:
        thread = gdb.selected_thread().global_num
        frame = user_frame(gdb.selected_frame())
        if frame is not None:
            points = [gdb.Breakpoint("*%#x" % frame.pc(), internal=True, temporary=True)]
        else:
            points = source_breakpoints(source, symtab)
        for point in points:
            point.thread = thread
        gdb.execute("continue", to_string=True)
        while select_a_live_thread():  # that thread ended on the way
            gdb.execute("continue", to_string=True)
        for point in points:
            if point.is_valid():
                point.delete()
        alive = gdb.selected_inferior().pid
        if not alive or gdb.selected_frame().name() != "viz_switched":
            return
        # the thread blocked again before reaching its code: follow the next holder


def field_path(type_, offset):
    """Name of the member at `offset` inside a variable of `type_`, as '.field' or '[i]'."""
    kind = type_.strip_typedefs()
    if kind.code == gdb.TYPE_CODE_ARRAY:
        element = kind.target()
        index, rest = divmod(offset, element.sizeof)
        return "[%d]%s" % (index, field_path(element, rest))
    if kind.code == gdb.TYPE_CODE_STRUCT:
        for f in reversed(kind.fields()):
            start = getattr(f, "bitpos", None)
            if start is not None and start // 8 <= offset:
                if kind.name and kind.name.startswith("std::"):
                    return ""  # the inside of std::mutex is noise
                return ".%s%s" % (f.name, field_path(f.type, offset - start // 8))
    return ""


class Locks:
    def __init__(self):
        self.names = {}  # address -> name, fixed the first time it is seen

    def unnamed(self):
        return [l["address"] for l in self.read() if l["address"] not in self.names]

    def name(self, address, variables=()):
        """A global keeps its symbol name; otherwise the local, or the pointer to a heap object."""
        if address not in self.names:
            found = SYMBOL.match(gdb.execute("info symbol %#x" % address, to_string=True))
            label = None
            if found:
                base, offset = found.group(1), int(found.group(2) or 0)
                symbol = gdb.lookup_global_symbol(base) or gdb.lookup_static_symbol(base)
                label = base + (field_path(symbol.type, offset) if symbol else "")
            for name, start, type_, through_pointer in variables:
                if label or not start <= address < start + type_.sizeof:
                    continue
                path = field_path(type_, address - start)
                if through_pointer:
                    path = "->" + path[1:] if path.startswith(".") else path
                label = name + path
            self.names[address] = label or "mutex %d" % (len(self.names) + 1)
        return self.names[address]

    def read(self):
        try:
            count = number("viz_lock_count")
        except gdb.error:
            return []
        return [{"address": address, "owner": owner} for address, owner, _ in read("viz_locks", LOCK, count)]


def states(count):
    return read("viz_threads", THREAD, count)


def stack_ranges(stack_pointers):
    """(low, high, sp) of the mapping that holds each thread's stack pointer."""
    mappings = []
    with open("/proc/%d/maps" % gdb.selected_inferior().pid) as maps:
        for line in maps:
            low, high = line.split()[0].split("-")
            mappings.append((int(low, 16), int(high, 16)))
    return [(low, high, sp) for sp in stack_pointers for low, high in mappings if low <= sp < high]


def handles():
    """pthread_t value -> libviz thread id."""
    try:
        count = thread_count()
        return {value: i for i, (value,) in enumerate(read("viz_handles", struct.Struct("=Q"), count))}
    except gdb.error:
        return {}
