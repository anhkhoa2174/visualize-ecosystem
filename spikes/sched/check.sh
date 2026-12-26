#!/bin/sh
# 20 identical runs must reach the deadlock with identical traces
set -e
cd "$(dirname "$0")"
gcc -g3 -O0 -pthread abba.c -o abba
gcc -O1 -shared -fPIC -pthread sched.c -o sched.so -ldl
: > traces.txt
for i in $(seq 20); do
    timeout 60 gdb -nx -q -batch -x run.py ./abba 2>&1 | grep '^TRACE' >> traces.txt || echo "TRACE FAILED" >> traces.txt
done
echo "runs: $(wc -l < traces.txt), deadlocks: $(grep -c 'DEADLOCK$' traces.txt), distinct: $(sort -u traces.txt | wc -l)"
sort -u traces.txt
