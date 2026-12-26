import os, socket, sys
STEPS = [("connect", 0), ("connect", 1), ("send", 0, b"a\n"), ("send", 1, b"b\n"), ("close", 0), ("close", 1)]
req = open(sys.argv[1], "rb", buffering=0)
ack = open(sys.argv[2], "wb", buffering=0)
socks, pending = {}, list(STEPS)
while req.read(1):
    if not pending:
        ack.write(b"e")
        break
    op = pending.pop(0)
    if op[0] == "connect":
        socks[op[1]] = socket.create_connection(("127.0.0.1", 18765), timeout=5)
    elif op[0] == "send":
        socks[op[1]].sendall(op[2])
    else:
        socks.pop(op[1]).close()
    ack.write(b"g")
