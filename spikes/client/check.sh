#!/bin/sh
# 20 runs must produce the same epoll_wait event sequence, none hanging
set -e
cd "$(dirname "$0")"
gcc -g3 -O0 echo.c -o echo_srv
gcc -O1 -shared -fPIC idle.c -o idle.so -ldl
: > traces.txt
for i in $(seq 20); do
    rm -f req ack ev.log; mkfifo req ack
    python3 -I client.py req ack & cl=$!
    out=$(VIZ_REQ=req VIZ_ACK=ack VIZ_LOG=ev.log timeout 10 gdb -nx -q -batch -x run.py ./echo_srv 2>&1 | grep '^RESULT' || echo "RESULT FAILED")
    kill $cl 2>/dev/null || true; wait $cl 2>/dev/null || true
    echo "$out | $(cat ev.log 2>/dev/null)" >> traces.txt
done
rm -f req ack
echo "runs: $(wc -l < traces.txt), idle: $(grep -c 'end=server-idle' traces.txt), distinct: $(sort -u traces.txt | wc -l)"
sort -u traces.txt
