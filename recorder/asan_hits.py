"""Counts how often the faulty line ran before AddressSanitizer reported."""
import json
import os
import shlex

import gdb

CFG = json.load(open(os.environ["VIZ_CONFIG"], encoding="utf-8"))
for command in ("set pagination off", "set confirm off", "set breakpoint pending on"):
    gdb.execute(command, to_string=True)
faulty = gdb.Breakpoint(source=CFG["source"], line=CFG["line"])
faulty.ignore_count = 10 ** 9
for name in ("__asan::ReportGenericError", "__asan::ReportDoubleFree"):
    gdb.execute("break " + name, to_string=True)
words = " ".join(shlex.quote(a) for a in CFG["args"])
gdb.execute("run %s < %s > %s 2>&1" % (words, shlex.quote(CFG["stdinFile"]), shlex.quote(CFG["outFile"])), to_string=True)
if gdb.selected_inferior().pid:
    name = gdb.selected_frame().name() or ""
    if "Report" in name:
        with open(CFG["resultFile"], "w") as out:
            json.dump({"hits": faulty.hit_count}, out)
    gdb.execute("kill", to_string=True)
