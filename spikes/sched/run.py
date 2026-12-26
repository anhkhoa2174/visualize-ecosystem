import gdb
def ex(c): return gdb.execute(c, to_string=True)
SRC = "abba.c"
for c in ("set pagination off", "set confirm off", "set breakpoint pending on",
          "set environment LD_PRELOAD ./sched.so", "set environment VIZ_SCHEDULE 1,2,1,2,1",
          "set startup-with-shell off"):
    ex(c)
ex("break main"); ex("break viz_switched"); ex("break viz_deadlock")
ex("run")

def user_file(f):
    s = f.find_sal()
    return bool(s.symtab) and s.symtab.filename.endswith(SRC)

def follow():
    """Stopped in viz_switched on the new token holder: bring it back to user code."""
    f = gdb.selected_frame()
    while f is not None and not user_file(f):
        f = f.older()
    if f is not None:
        gdb.Breakpoint("*%#x" % f.pc(), temporary=True)
    else:
        addr = int(gdb.parse_and_eval("(long)viz_entry"))
        gdb.Breakpoint(gdb.block_for_pc(addr).function.name, temporary=True)
    ex("continue")

trace = []
for _ in range(100):
    name = gdb.selected_frame().name()
    if name == "viz_deadlock":
        trace.append("DEADLOCK"); break
    if name == "viz_switched":
        follow(); continue
    f = gdb.selected_frame()
    if not user_file(f):
        if name != "trampoline":
            trace.append("LOST %s" % name); break
        ex("continue")  # thread function returned; the next holder reports itself
        if not gdb.selected_inferior().pid:
            trace.append("EXIT"); break
        continue
    trace.append("%d:%d" % (int(gdb.parse_and_eval("(int)viz_current")), f.find_sal().line))
    ex("step")
    if not gdb.selected_inferior().pid:
        trace.append("EXIT"); break
print("TRACE " + " ".join(trace))
if gdb.selected_inferior().pid:
    ex("kill")
