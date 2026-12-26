"""Runs the program under GDB line by line and writes a JSONL trace. Run by src/record.ts."""
import json
import os
import re
import shlex
import signal
import sys

import gdb

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import heap as heap_module  # noqa: E402
import values  # noqa: E402

CFG = json.load(open(os.environ["VIZ_CONFIG"], encoding="utf-8"))
SOURCE = os.path.realpath(CFG["source"])
OUTPUT_CHUNK = 64 * 1024
OUTPUT_TAIL = 1024 * 1024
MAX_FRAMES = 20  # plus main
MAX_TRACE_BYTES = 30 * 1000 * 1000
ASSIGNED = re.compile(r"([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*=(?!=)")
FAULTS = ("SIGSEGV", "SIGBUS", "SIGFPE", "SIGILL", "SIGABRT")


def ex(command):
    return gdb.execute(command, to_string=True)


class State:
    exit_code = None
    signal = None
    stdout_pos = 0
    line = 0  # line of the previous step: what caused the new heap events
    executed = ""  # text of that line
    source = []
    declared = set()  # (frame id, name) of locals whose declaration has been passed


def on_stop(event):
    State.signal = event.stop_signal if isinstance(event, gdb.SignalEvent) else None


def on_exit(event):
    State.exit_code = getattr(event, "exit_code", None)


def in_source(frame):
    sal = frame.find_sal()
    return bool(sal.symtab) and os.path.realpath(sal.symtab.fullname()) == SOURCE


def user_frame(frame):
    while frame is not None and not in_source(frame):
        frame = frame.older()
    return frame


def new_output(limit=OUTPUT_CHUNK):
    try:
        with open(CFG["stdoutFile"], "rb") as f:
            f.seek(State.stdout_pos)
            data = f.read(limit)
    except OSError:
        return ""
    # keep a split UTF-8 character for the next step
    for cut in range(0, 4):
        try:
            text = data[: len(data) - cut].decode("utf-8")
            State.stdout_pos += len(data) - cut
            return text
        except UnicodeDecodeError:
            continue
    State.stdout_pos += len(data)
    return data.decode("utf-8", "replace")


HEAP = heap_module.HeapTable()
CTX = values.Context(HEAP)


def hidden(sym):
    """Variables the compiler invented, such as the ones behind a range-for."""
    return sym.name.startswith("__")


def variables(frame):
    out, seen = [], set()
    block = frame.block()
    while block is not None:
        for sym in block:
            if (sym.is_argument or sym.is_variable) and sym.name not in seen and not hidden(sym):
                seen.add(sym.name)
                out.append(sym)
        if block.function is not None:
            break
        block = block.superblock
    return out


def global_variables(frame):
    symtab = frame.find_sal().symtab
    out = []
    for block in (symtab.global_block(), symtab.static_block()):
        for sym in block:
            if sym.is_variable and sym.symtab and os.path.realpath(sym.symtab.fullname()) == SOURCE:
                out.append(sym)
    return sorted(out, key=lambda s: s.line)


def not_yet_declared(sym, frame_key, line):
    """True while execution has not passed the declaration of a local."""
    if sym.is_argument or (frame_key, sym.name) in State.declared:
        return False
    if line > sym.line:
        State.declared.add((frame_key, sym.name))
        return False
    return True


def describe(sym, frame, pending=False):
    CTX.name = sym.name
    out = {"name": sym.name.split("[abi:")[0], "type": str(sym.type), "addr": None, "state": "ok", "value": None}
    try:
        value = sym.value(frame)
        if value.address is not None:
            out["addr"] = hex(int(value.address))
        if pending or (not sym.is_argument and sym.addr_class != gdb.SYMBOL_LOC_STATIC and values.is_pattern(value)):
            out["state"] = "uninitialized"
        else:
            out["value"] = values.convert(value, CTX)
    except (gdb.error, gdb.MemoryError, UnicodeError):
        out["state"], out["value"] = "unreadable", None
    return out


def frame_id(frame):
    older = frame.older()
    base = older.read_register("sp") if older is not None else frame.read_register("rbp")
    return "%s@%x" % (frame.name(), int(base))


def user_frames(frame):
    """Source frames from the innermost to main; a deep recursion keeps the top ones and main."""
    frames = []
    while frame is not None:
        if in_source(frame):
            frames.append(frame)
            if frame.name() == "main":
                break
        frame = frame.older()
    return frames[:MAX_FRAMES] + frames[MAX_FRAMES:][-1:]


def stack(frames):
    out = []
    for frame in frames:
        key, line = frame_id(frame), frame.find_sal().line
        out.append({"id": key, "func": frame.name(), "line": line, "vars": [
            describe(s, frame, not_yet_declared(s, key, line)) for s in variables(frame)]})
    live = {f["id"] for f in out}
    State.declared = {entry for entry in State.declared if entry[0] in live}
    return out


def stack_bounds():
    with open("/proc/%d/maps" % gdb.selected_inferior().pid) as maps:
        for line in maps:
            if line.rstrip().endswith("[stack]"):
                low, high = line.split()[0].split("-")
                return int(low, 16), int(high, 16)
    return 0, 0


def source_line(number):
    return State.source[number - 1] if 0 < number <= len(State.source) else ""


def heap_blocks():
    """Block contents. Converting one block can type others, so repeat until nothing new."""
    done = {}
    CTX.budget = values.HEAP_BUDGET
    CTX.name = None
    pending = HEAP.visible()
    while pending:
        for block in pending:
            entry = {"id": block.id, "addr": hex(block.addr), "size": block.size, "allocLine": block.alloc_line,
                     "state": "live" if block.free_line is None else "freed", "value": None}
            if block.free_line is not None:
                entry["freeLine"] = block.free_line
            done[block.id] = entry
            if block.type is not None:
                entry["type"] = str(block.type)
                if block.free_line is None:
                    try:
                        entry["value"] = values.block_value(block, CTX)
                    except (gdb.error, gdb.MemoryError, UnicodeError):
                        pass
        pending = [b for b in CTX.learned if b.id in done and "type" not in done[b.id]]
        CTX.learned = []
    return [done[i] for i in sorted(done)]


def extent(sym, frame=None, owner="globals"):
    value = sym.value(frame) if frame is not None else sym.value()
    if value.address is None:
        return None
    start = int(value.address)
    return start, start + sym.type.sizeof, owner


def extents(symbols, frame=None, owner="globals"):
    out = []
    for sym in symbols:
        try:
            found = extent(sym, frame, owner)
        except (gdb.error, gdb.MemoryError):
            continue
        if found:
            out.append(found)
    return out


def snapshot(index, frame):
    sal = frame.find_sal()
    HEAP.update(State.line or sal.line)
    State.line = sal.line
    CTX.stack = stack_bounds()
    CTX.sp = int(gdb.newest_frame().read_register("sp"))
    CTX.learned = []
    CTX.budget = values.STACK_BUDGET
    CTX.assigned = set(ASSIGNED.findall(State.executed))
    State.executed = source_line(sal.line)
    globals_ = global_variables(frame)
    live = user_frames(frame)
    CTX.live = extents(globals_)
    for f in live:
        CTX.live += extents(variables(f), f, frame_id(f))
    CTX.alive = {frame_id(f) for f in live} | {"globals"}
    frames = stack(live)
    if globals_:
        frames.append({"id": "globals", "func": "(global)", "line": 0, "vars": [describe(s, frame) for s in globals_]})
    return {"kind": "step", "index": index, "thread": gdb.selected_thread().num - 1, "line": sal.line,
            "func": frame.name(), "lineStart": sal.pc == frame.pc(), "frames": frames, "heap": heap_blocks(),
            "stdout": new_output()}


def setup():
    for command in ("set pagination off", "set confirm off", "set print thread-events off",
                    "set breakpoint pending on", "handle all nostop noprint pass",
                    "handle SIGINT nostop noprint pass",
                    "handle " + " ".join(FAULTS) + " stop print nopass",
                    "set exec-wrapper env LD_PRELOAD=" + shlex.quote(CFG["libviz"])):
        ex(command)
    for depth in range(1, 6):
        ex("skip -gfi /usr/include" + "/*" * depth)
    gdb.events.stop.connect(on_stop)
    gdb.events.exited.connect(on_exit)
    ex("break main")
    ex("break viz_double_free")


def advance():
    """Moves to the next position in the user's source. Returns False when the run is over."""
    command = "step"
    while True:
        ex(command)
        if not gdb.selected_inferior().pid:
            return False
        if State.signal is not None:
            return False
        frame = gdb.selected_frame()
        if frame.name() == "viz_double_free":
            return False
        if in_source(frame):
            return True
        command = "finish" if user_frame(frame.older()) is not None else "continue"


def exit_signal():
    """Name of the signal that killed the program without stopping it first."""
    try:
        number = int(gdb.parse_and_eval("$_exitsignal"))
    except (gdb.error, TypeError):
        return None
    return signal.Signals(number).name


def ending(limit_hit):
    end = {"kind": "end", "reason": "exit"}
    if gdb.selected_inferior().pid:
        frame = gdb.selected_frame()
        where = user_frame(frame)
        if where is not None:
            end["line"] = where.find_sal().line
        if State.signal is not None:
            end.update(reason="signal", signal=State.signal)
        elif frame.name() == "viz_double_free":
            end["reason"] = "double-free"
        elif limit_hit:
            end["reason"] = "step-limit"
    elif State.signal is not None:
        end.update(reason="signal", signal=State.signal)
    elif State.exit_code is not None:
        end["exitCode"] = State.exit_code
    else:
        killed = exit_signal()
        if killed:
            end.update(reason="signal", signal=killed)
    end["stdout"] = new_output(OUTPUT_TAIL)
    if os.path.getsize(CFG["stdoutFile"]) > State.stdout_pos + 3:
        end["truncated"] = True
    return end


def main():
    setup()
    with open(CFG["source"], encoding="utf-8", errors="replace") as f:
        State.source = f.read().split("\n")
    with open(CFG["traceFile"], "w", encoding="utf-8") as trace:
        def write(record):
            written = trace.write(json.dumps(record) + "\n")
            trace.flush()
            return written

        write({"kind": "header", "version": 1, "source": CFG["source"], "language": CFG["language"],
               "args": CFG["args"], "maxSteps": CFG["maxSteps"]})
        words = [shlex.quote(a) for a in CFG["args"]]
        ex("run %s < %s > %s 2>&1" % (" ".join(words), shlex.quote(CFG["stdinFile"]), shlex.quote(CFG["stdoutFile"])))
        running = bool(gdb.selected_inferior().pid) and State.signal is None and in_source(gdb.selected_frame())
        if running and CFG["language"] == "cpp":
            ex("catch catch")  # 'step' would otherwise run past a throw
        index, limit_hit, size = 0, False, 0
        while running:
            if index >= CFG["maxSteps"] or size >= MAX_TRACE_BYTES:
                limit_hit = True
                break
            size += write(snapshot(index, gdb.selected_frame()))
            index += 1
            running = advance()
        write(ending(limit_hit))
    if gdb.selected_inferior().pid:
        ex("kill")


main()
