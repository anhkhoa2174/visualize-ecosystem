import { describe, expect, it } from 'vitest';
import type { HeapBlock, Step, Trace, Value, Variable } from '../../src/trace/types';
import { narrate, shortAddr, timelineMarks } from '../../webview/narrate';

const ptr = (addr: string, blockId?: number): Value => ({ kind: 'pointer', addr, status: addr === '0x0' ? 'null' : 'valid', blockId, offset: 0 });
const num = (text: string): Value => ({ kind: 'scalar', text });
const v = (name: string, value: Value | null): Variable => ({ name, type: 't', addr: null, state: value ? 'ok' : 'uninitialized', value });
const block = (value: string | null, freed = false): HeapBlock => ({ id: 1, addr: '0x5555555592a0', size: 4, type: 'int',
  state: freed ? 'freed' : 'live', allocLine: 1, value: freed || value === null ? null : num(value) });
const frame = (func: string, vars: Variable[]) => ({ id: `${func}@1`, func, line: 1, vars });
const step = (line: number, vars: Variable[], heap: HeapBlock[] = [], extra: Partial<Step> = {}): Step =>
  ({ kind: 'step', index: 0, thread: 0, line, func: 'main', lineStart: true, heap, stdout: '', frames: [frame('main', vars)], ...extra });
const trace = (steps: Step[]): Trace => ({ header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 9 }, steps, end: { kind: 'end', reason: 'exit' } });
const told = (before: Step, after: Step) => narrate(trace([before, after]), 1).events;
const at = '0x5555555592a0';

describe('narrate', () => {
  it('has nothing to tell before the first line runs', () => {
    expect(narrate(trace([step(1, [])]), 0)).toEqual({ line: null, events: [] });
  });
  it('names the line that just ran', () => {
    expect(narrate(trace([step(3, []), step(4, [])]), 1).line).toBe(3);
  });
  it('tells an allocation and who received it', () => {
    expect(told(step(1, [v('p', null)]), step(2, [v('p', ptr(at, 1))], [block(null)])))
      .toEqual(['Cấp phát 4 byte trên heap, ở địa chỉ `0x…92a0`.', '`p` nhận địa chỉ `0x…92a0`, tức là trỏ tới vùng đó.']);
  });
  it('tells a copied pointer', () => {
    expect(told(step(1, [v('p', ptr(at, 1)), v('q', null)], [block('42')]), step(2, [v('p', ptr(at, 1)), v('q', ptr(at, 1))], [block('42')])))
      .toEqual(['`q` chép địa chỉ `0x…92a0` từ `p`: cả hai cùng trỏ một chỗ.']);
  });
  it('tells a free and who is left dangling', () => {
    const vars = [v('p', ptr(at, 1)), v('q', ptr(at, 1))];
    expect(told(step(1, vars, [block('42')]), step(2, vars, [block(null, true)])))
      .toEqual(['Giải phóng 4 byte ở `0x…92a0`. `p`, `q` vẫn giữ địa chỉ này nhưng không còn được dùng nữa.']);
  });
  it('tells writes to variables and heap cells', () => {
    expect(told(step(1, [v('x', num('1'))], [block(null)]), step(2, [v('x', num('2'))], [block('42')])))
      .toEqual(['`x`: `1` → `2`.', 'Ghi `42` vào vùng nhớ ở `0x…92a0`.']);
  });
  it('tells a pointer set to NULL', () => {
    expect(told(step(1, [v('p', ptr(at, 1))]), step(2, [v('p', ptr('0x0'))]))).toEqual(['`p` được đặt thành NULL: không trỏ đi đâu.']);
  });
  it('tells entering and leaving a function', () => {
    const inside = step(2, [], [], { func: 'sq', frames: [frame('sq', [v('n', num('3'))]), frame('main', [])] });
    expect(told(step(1, []), inside)).toEqual(['Vào hàm `sq` với `n` = `3`.']);
    expect(told(inside, step(3, []))).toEqual(['Thoát hàm `sq`.']);
  });
  it('tells what was printed', () => {
    expect(told(step(1, []), step(2, [], [], { stdout: '42\n' }))).toEqual(['In ra màn hình: `42`.']);
  });
});

describe('timeline and addresses', () => {
  it('marks allocations, frees and errors', () => {
    const t = trace([step(1, []), step(2, [], [block(null)]), step(3, [], [block(null, true)])]);
    const found = [{ id: 'use-after-free' as const, severity: 'error' as const, line: 3, step: 2, blockIds: [], variables: [], params: {} }];
    expect(timelineMarks(t, found).map(m => [m.step, m.kind])).toEqual([[1, 'alloc'], [2, 'free'], [2, 'error']]);
  });
  it('shortens addresses', () => expect(shortAddr(at)).toBe('0x…92a0'));
});
