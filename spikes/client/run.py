import gdb
def ex(c): return gdb.execute(c, to_string=True)
for c in ("set pagination off", "set confirm off", "set breakpoint pending on",
          "set environment LD_PRELOAD ./idle.so", "set startup-with-shell off"):
    ex(c)
ex("break main"); ex("break viz_idle")
ex("run")
steps = 0
while steps < 500 and gdb.selected_inferior().pid and gdb.selected_frame().name() != "viz_idle":
    s = gdb.selected_frame().find_sal()
    if not s.symtab or not s.symtab.filename.endswith("echo.c"):
        ex("finish"); continue
    ex("step"); steps += 1
alive = gdb.selected_inferior().pid and gdb.selected_frame().name() == "viz_idle"
print("RESULT steps=%d end=%s" % (steps, "server-idle" if alive else "other"))
if gdb.selected_inferior().pid:
    ex("kill")
