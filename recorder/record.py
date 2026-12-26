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
import threads  # noqa: E402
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
    symtab = None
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
    return out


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


LOCKS = threads.Locks()


def lock_id(address):
    return "L%x" % address


def each_thread(current):
    """Selects every thread in turn and yields its source frames. GDB frame objects die when
    another thread is selected, so they are read afresh here and must not be kept."""
    selected = gdb.selected_thread()
    try:
        for viz_id in range(threads.thread_count()):
            found = selected if viz_id == current else threads.gdb_thread(viz_id)
            if found is None:
                continue
            found.switch()
            yield viz_id, user_frames(gdb.newest_frame())
    finally:
        selected.switch()


def name_locks(current):
    """Gives new mutexes a name from the variables that lead to them."""
    found = []
    for _, live in each_thread(current):
        for f in live:
            for sym in variables(f):
                try:
                    value, kind = sym.value(f), sym.type.strip_typedefs()
                    if value.address is not None:
                        found.append((sym.name, int(value.address), kind, False))
                    if kind.code == gdb.TYPE_CODE_PTR and HEAP.find(int(value)):
                        found.append((sym.name, int(value), kind.target().strip_typedefs(), True))
                except (gdb.error, gdb.MemoryError):
                    continue
    for address in LOCKS.unnamed():
        LOCKS.name(address, found)


def snapshot(index, blocked=False):
    frame = user_frame(gdb.newest_frame())
    sal = frame.find_sal()
    line, func, line_start = sal.line, frame.name(), not blocked and sal.pc == frame.pc()
    HEAP.update(State.line or line)
    State.line = line
    CTX.learned = []
    CTX.budget = values.STACK_BUDGET
    CTX.assigned = set(ASSIGNED.findall(State.executed))
    State.executed = source_line(line)
    current = threads.current_id()
    CTX.locks = {l["address"]: (None if l["owner"] < 0 else l["owner"]) for l in LOCKS.read()}
    CTX.threads = threads.handles()

    # what exists in every thread, before any value is read
    pointers, extents_found, alive = [], [], {"globals"}
    for _, live in each_thread(current):
        pointers.append(int(gdb.newest_frame().read_register("sp")))
        for f in live:
            extents_found += extents(variables(f), f, frame_id(f))
            alive.add(frame_id(f))
    if LOCKS.unnamed():
        name_locks(current)
    CTX.stacks = threads.stack_ranges(pointers)
    CTX.live = extents(global_variables(user_frame(gdb.newest_frame()))) + extents_found
    CTX.alive = alive
    State.declared = {entry for entry in State.declared if entry[0] in alive}

    described = {}
    for viz_id, live in each_thread(current):
        described[viz_id] = stack(live)
    frames = list(described[current])
    frame = user_frame(gdb.newest_frame())
    globals_ = global_variables(frame)
    if globals_:
        frames.append({"id": "globals", "func": "(global)", "line": 0, "vars": [describe(s, frame) for s in globals_]})
    step = {"kind": "step", "index": index, "thread": current, "line": line, "func": func,
            "lineStart": line_start, "frames": frames, "heap": heap_blocks(), "stdout": new_output()}
    if threads.thread_count() > 1 or blocked:
        add_threads(step, current, described, blocked)
    return step


def add_threads(step, current, described, blocked):
    locks = LOCKS.read()
    step["locks"] = [{"id": lock_id(l["address"]), "name": LOCKS.name(l["address"]),
                      "owner": None if l["owner"] < 0 else l["owner"]} for l in locks]
    step["threads"] = []
    states = threads.states(threads.thread_count())
    owners = {l["address"]: l["owner"] for l in locks}
    for viz_id, (state, target, waits_on) in enumerate(states):
        # stopped just before taking something that is free: it is not waiting for anything
        if (threads.STATES[state] == "mutex" and owners.get(waits_on, -1) < 0) or (
                threads.STATES[state] == "join" and threads.STATES[states[target][0]] == "done"):
            state = 1  # ready
        entry = {"id": viz_id, "state": threads.STATES[state], "frames": described.get(viz_id, []),
                 "holds": [lock_id(l["address"]) for l in locks if l["owner"] == viz_id]}
        if entry["state"] == "ready" and viz_id == current:
            entry["state"] = "running"
        if entry["state"] == "mutex":
            entry["waitsOn"] = lock_id(waits_on)
        if entry["state"] == "join":
            entry["joins"] = target
        if entry["state"] == "done":
            entry["frames"] = []
        step["threads"].append(entry)


def setup():
    for command in ("set pagination off", "set confirm off", "set print thread-events off",
                    "set breakpoint pending on", "handle all nostop noprint pass",
                    "handle SIGINT nostop noprint pass",
                    "handle " + " ".join(FAULTS) + " stop print nopass",
                    "set exec-wrapper env LD_PRELOAD=" + shlex.quote(CFG["libviz"])
                    + (" VIZ_SCHEDULE_FILE=" + shlex.quote(CFG["scheduleFile"]) if CFG.get("scheduleFile") else "")):
        ex(command)
    for depth in range(1, 6):
        ex("skip -gfi /usr/include" + "/*" * depth)
    gdb.events.stop.connect(on_stop)
    gdb.events.exited.connect(on_exit)
    ex("break main")
    ex("break viz_double_free")
    ex("break viz_switched")
    ex("break viz_blocked")


def advance():
    """Moves to the next position in the user's source. Returns False when the run is over."""
    command = "step"
    while True:
        ex(command)
        if not gdb.selected_inferior().pid:
            return False
        if State.signal is not None:
            return False
        if threads.select_a_live_thread():
            command = "continue"  # until the next holder of the turn reports in
            continue
        frame = gdb.selected_frame()
        if frame.name() == "viz_switched":
            threads.follow(SOURCE, State.symtab, user_frame)
            if not gdb.selected_inferior().pid or State.signal is not None:
                return False
            frame = gdb.selected_frame()
        if frame.name() in ("viz_double_free", "viz_blocked"):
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
        elif frame.name() == "viz_blocked":
            end["reason"] = "deadlock" if threads.number("viz_outcome") == 1 else "stuck"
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
        if running:
            State.symtab = gdb.selected_frame().find_sal().symtab
            # 'step' must not wander into libviz
            ex("skip -gfi " + os.path.join(CFG["nativeDir"], "*"))
        if running and CFG["language"] == "cpp":
            ex("catch catch")  # 'step' would otherwise run past a throw
        index, limit_hit, size = 0, False, 0
        while running:
            if index >= CFG["maxSteps"] or size >= MAX_TRACE_BYTES:
                limit_hit = True
                break
            size += write(snapshot(index))
            index += 1
            running = advance()
        if gdb.selected_inferior().pid and gdb.selected_frame().name() == "viz_blocked":
            if user_frame(gdb.selected_frame()) is not None:
                write(snapshot(index, blocked=True))  # who waits for whom, at the moment it stuck
        write(ending(limit_hit))
    if gdb.selected_inferior().pid:
        ex("kill")


main()
