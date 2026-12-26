import { describe, expect, it } from 'vitest';
import type { Finding } from '../../src/detectors/types';
import type { HeapBlock, Step, Trace, Variable } from '../../src/trace/types';
import { buildViewModel, nextStepAtLine, splitArgs } from '../../webview/model';

const num = (name: string, text: string, addr = '0x10'): Variable => ({ name, type: 'int', addr, state: 'ok', value: { kind: 'scalar', text } });
const ptr = (name: string, addr: string, blockId?: number): Variable =>
  ({ name, type: 'int *', addr: `0x${name}`, state: 'ok', value: { kind: 'pointer', addr, status: 'valid', blockId, offset: 0 } });
const block: HeapBlock = { id: 1, addr: '0x500', size: 4, state: 'live', allocLine: 1, value: { kind: 'scalar', text: '1' } };
const step = (line: number, vars: Variable[], stdout = '', heap: HeapBlock[] = []): Step =>
  ({ kind: 'step', index: 0, thread: 0, line, func: 'main', lineStart: true, heap, stdout, frames: [{ id: 'main@1', func: 'main', line, vars }] });
const trace = (steps: Step[], end: Partial<Trace['end']> = {}): Trace =>
  ({ header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 10 }, steps, end: { kind: 'end', reason: 'exit', exitCode: 0, ...end } as Trace['end'] });

describe('buildViewModel', () => {
  it('marks only changed values', () => {
    const vm = buildViewModel(trace([step(1, [num('a', '1'), num('b', '2')]), step(2, [num('a', '1'), num('b', '3')])]), [], 1);
    expect(vm.frames[0].cells.map(c => c.changed)).toEqual([false, true]);
  });
  it('draws two arrows to the same block', () => {
    const vm = buildViewModel(trace([step(1, [ptr('p', '0x500', 1), ptr('q', '0x500', 1)], '', [block])]), [], 0);
    expect(vm.arrows.map(a => a.to)).toEqual(['b1', 'b1']);
    expect(new Set(vm.arrows.map(a => a.from)).size).toBe(2);
  });
  it('draws an arrow to a stack variable', () => {
    const vm = buildViewModel(trace([step(1, [num('x', '5', '0x7ff0'), ptr('p', '0x7ff0')])]), [], 0);
    expect(vm.arrows).toEqual([{ from: vm.frames[0].cells[1].id, to: vm.frames[0].cells[0].id, status: 'valid' }]);
  });
  it('accumulates output and appends the final output at the last step', () => {
    const t = trace([step(1, []), step(2, [], 'a'), step(3, [], 'b')], { stdout: 'c' });
    expect([0, 1, 2].map(i => buildViewModel(t, [], i).output)).toEqual(['', 'a', 'abc']);
  });
  it('describes every end reason at the last step only', () => {
    for (const reason of ['exit', 'signal', 'double-free', 'step-limit', 'timeout', 'stopped'] as const) {
      const t = trace([step(1, []), step(2, [])], { reason });
      expect(buildViewModel(t, [], 0).ending).toBeNull();
      expect(buildViewModel(t, [], 1).ending).toBeTruthy();
    }
  });
  it('marks only findings of this step as current', () => {
    const f: Finding = { id: 'leak', severity: 'error', line: 9, step: 1, blockIds: [], variables: [], params: {} };
    const t = trace([step(1, []), step(2, [])]);
    expect(buildViewModel(t, [f], 0).findings[0].current).toBe(false);
    expect(buildViewModel(t, [f], 1).findings[0].current).toBe(true);
  });
  it('copes with a trace that has no steps', () => {
    expect(buildViewModel(trace([]), [], 0)).toMatchObject({ total: 0, frames: [], blocks: [] });
  });
});

describe('helpers', () => {
  it('finds the next execution of a line', () => {
    const t = trace([step(1, []), step(2, []), step(1, [])]);
    expect([nextStepAtLine(t, 0, 1), nextStepAtLine(t, 2, 2)]).toEqual([2, null]);
  });
  it('splits arguments with quotes', () => {
    expect(splitArgs(`a "b c" 'd''e' f\\ g ""`)).toEqual(['a', 'b c', 'de', 'f g', '']);
  });
});

describe('what the reader sees at a step', () => {
  const note: Finding = { id: 'dangling', severity: 'note', line: 8, step: 1, blockIds: [], variables: ['p'], params: { name: 'p' } };
  const t = trace([step(1, []), step(2, []), step(3, [])]);
  it('keeps a note back until its step is reached', () => {
    expect([0, 1, 2].map(i => buildViewModel(t, [note], i).findings.length)).toEqual([0, 1, 1]);
  });
  it('shows the source of the line about to run', () => {
    expect(buildViewModel(t, [], 1, ['a();', '  *p = 42;']).lineText).toBe('*p = 42;');
  });
  it('does not print the size of an untyped block twice', () => {
    const untyped = trace([step(1, [], '', [{ ...block, value: null }])]);
    const b = buildViewModel(untyped, [], 0).blocks[0];
    expect(`${b.title} ${b.size} ${b.cell.text}`.match(/4 byte/g)).toHaveLength(1);
  });
  it('says when the output was cut', () => {
    expect(buildViewModel(trace([step(1, [])], { truncated: true }), [], 0).output).toContain('output bị cắt');
  });
});
