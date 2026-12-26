"""Runs the program under GDB line by line and writes a JSONL trace. Run by src/record.ts."""
import json
import os
import shlex
import signal

import gdb

CFG = json.load(open(os.environ["VIZ_CONFIG"], encoding="utf-8"))
SOURCE = os.path.realpath(CFG["source"])
OUTPUT_CHUNK = 64 * 1024


def ex(command):
    return gdb.execute(command, to_string=True)


class State:
    exit_code = None
    signal = None
    stdout_pos = 0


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


def new_output():
    try:
        with open(CFG["stdoutFile"], "rb") as f:
            f.seek(State.stdout_pos)
            data = f.read(OUTPUT_CHUNK)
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


def variables(frame):
    out, seen = [], set()
    block = frame.block()
    while block is not None:
        for sym in block:
            if (sym.is_argument or sym.is_variable) and sym.name not in seen:
                seen.add(sym.name)
                out.append(sym)
        if block.function is not None:
            break
        block = block.superblock
    return out


def describe(sym, frame):
    try:
        value = {"kind": "raw", "text": str(sym.value(frame))[:200]}
        state = "ok"
    except gdb.error:
        value, state = None, "unreadable"
    return {"name": sym.name, "type": str(sym.type), "addr": None, "state": state, "value": value}


def frame_id(frame):
    older = frame.older()
    base = older.read_register("sp") if older is not None else frame.read_register("rbp")
    return "%s@%x" % (frame.name(), int(base))


def stack(frame):
    frames = []
    while frame is not None:
        if in_source(frame):
            frames.append({"id": frame_id(frame), "func": frame.name(), "line": frame.find_sal().line,
                           "vars": [describe(s, frame) for s in variables(frame)]})
            if frame.name() == "main":
                break
        frame = frame.older()
    return frames


def snapshot(index, frame):
    sal = frame.find_sal()
    return {"kind": "step", "index": index, "thread": gdb.selected_thread().num - 1, "line": sal.line,
            "func": frame.name(), "lineStart": sal.pc == frame.pc(), "frames": stack(frame), "heap": [],
            "stdout": new_output()}


def setup():
    for command in ("set pagination off", "set confirm off", "set print thread-events off",
                    "set breakpoint pending on", "handle SIGPIPE nostop noprint pass",
                    "handle SIGUSR1 nostop noprint pass", "handle SIGUSR2 nostop noprint pass",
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
    end["stdout"] = new_output()
    return end


def main():
    setup()
    with open(CFG["traceFile"], "w", encoding="utf-8") as trace:
        def write(record):
            trace.write(json.dumps(record) + "\n")
            trace.flush()

        write({"kind": "header", "version": 1, "source": CFG["source"], "language": CFG["language"],
               "args": CFG["args"], "maxSteps": CFG["maxSteps"]})
        words = [shlex.quote(a) for a in CFG["args"]]
        ex("run %s < %s > %s 2>&1" % (" ".join(words), shlex.quote(CFG["stdinFile"]), shlex.quote(CFG["stdoutFile"])))
        running = bool(gdb.selected_inferior().pid) and State.signal is None and in_source(gdb.selected_frame())
        index, limit_hit = 0, False
        while running:
            if index >= CFG["maxSteps"]:
                limit_hit = True
                break
            write(snapshot(index, gdb.selected_frame()))
            index += 1
            running = advance()
        write(ending(limit_hit))
    if gdb.selected_inferior().pid:
        ex("kill")


main()
