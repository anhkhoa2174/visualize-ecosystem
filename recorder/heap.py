"""Mirrors libviz's event ring into a table of heap blocks."""
import bisect
import struct

import gdb

EVENT = struct.Struct("=IIQQQQ")  # struct viz_event
CAP = 65536
ALLOC, FREE = 1, 2
MAX_BLOCKS = 500


class Block:
    def __init__(self, block_id, addr, size, line):
        self.id, self.addr, self.size, self.alloc_line = block_id, addr, size, line
        self.free_line = None
        self.type = None  # gdb.Type of one element, learned from a typed pointer


class HeapTable:
    def __init__(self):
        self.blocks = {}  # by address
        self.starts = []
        self.seen = 0
        self.base = None

    def update(self, line):
        """Consumes new events; `line` is the source line that was executing."""
        try:
            count = int(gdb.parse_and_eval("viz_event_count"))
            if self.base is None:
                self.base = int(gdb.parse_and_eval("(unsigned long)&viz_events"))
        except gdb.error:
            return
        if count == self.seen:
            return
        ring = bytes(gdb.selected_inferior().read_memory(self.base, EVENT.size * min(count, CAP)))
        for i in range(max(self.seen, count - CAP), count):
            kind, _thread, block_id, addr, size, _caller = EVENT.unpack_from(ring, (i % CAP) * EVENT.size)
            if kind == ALLOC:
                self.blocks[addr] = Block(block_id, addr, size, line)
            elif kind == FREE and addr in self.blocks:
                self.blocks[addr].free_line = line
        self.seen = count
        self.starts = sorted(self.blocks)

    def find(self, addr):
        i = bisect.bisect_right(self.starts, addr) - 1
        if i < 0:
            return None
        block = self.blocks[self.starts[i]]
        offset = addr - block.addr
        return (block, offset) if offset < max(block.size, 1) else None

    def visible(self):
        """Live blocks first, then the most recently created freed ones, in id order."""
        blocks = sorted(self.blocks.values(), key=lambda b: (b.free_line is not None, -b.id))
        return sorted(blocks[:MAX_BLOCKS], key=lambda b: b.id)
