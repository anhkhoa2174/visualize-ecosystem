import { describe, expect, it } from 'vitest';
import { analyze, stepForOccurrence, type AnalysisInput } from '../src/detectors';
import { explain } from '../src/i18n/vi';
import type { HeapBlock, Step, Trace, Variable } from '../src/trace/types';

const ptr = (name: string, status: any, blockId?: number): Variable =>
  ({ name, type: 'int *', addr: '0x1', state: 'ok', value: { kind: 'pointer', addr: '0x2', status, blockId, offset: 0 } });
const step = (line: number, vars: Variable[] = [], heap: HeapBlock[] = [], func = 'main'): Step =>
  ({ kind: 'step', index: 0, thread: 0, line, func, lineStart: true, heap, stdout: '', frames: [{ id: 'f', func, line, vars }] });
const block = (id: number, allocLine: number, freeLine?: number): HeapBlock =>
  ({ id, addr: `0x${id}`, size: 4, state: freeLine ? 'freed' : 'live', allocLine, freeLine, value: null });
const input = (source: string, steps: Step[], end: Partial<Trace['end']> = {}, extra: Partial<AnalysisInput> = {}): AnalysisInput => ({
  sourceLines: source.split('\n'), memory: null, diagnostics: [],
  trace: { header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 100 }, steps,
    end: { kind: 'end', reason: 'exit', ...end } as Trace['end'] },
  ...extra,
});
const ids = (i: AnalysisInput) => analyze(i).map(f => `${f.severity}:${f.id}`);
const asan = (e: object) => ({ completed: true, leaks: null,
  error: { kind: 'use-after-free', access: 'read', line: 2, occurrence: 1, allocLine: 1, freeLine: 3, variable: null, offsetText: null, ...e } as any });
const segv = { reason: 'signal' as const, signal: 'SIGSEGV' };

describe('null-deref', () => {
  it('detects a crash through a null pointer', () => {
    expect(ids(input('int *p = 0;\n*p = 1;', [step(2, [ptr('p', 'null')])], { ...segv, line: 2 }))).toEqual(['error:null-deref']);
  });
  it('says nothing for an unexplained crash', () => {
    expect(ids(input('x\nstrlen(p);', [step(2, [ptr('p', 'null')])], { ...segv, line: 2 }))).toEqual([]);
  });
  it('says nothing when the null pointer is only compared', () => {
    expect(ids(input('x\nif (p) *q = 1;', [step(2, [ptr('p', 'null')])], { ...segv, line: 2 }))).toEqual([]);
  });
});

describe('dangling', () => {
  it('is only a note for free then return', () => {
    const i = input('free(p);\nreturn 0;', [step(1, [ptr('p', 'valid', 1)], [block(1, 1)]), step(2, [ptr('p', 'freed', 1)], [block(1, 1, 1)])]);
    expect(analyze(i)).toMatchObject([{ id: 'dangling', severity: 'note', step: 1, variables: ['p'], params: { freeLine: 1 } }]);
  });
  it('is reported once per variable', () => {
    const s = step(2, [ptr('p', 'freed', 1)], [block(1, 1, 1)]);
    expect(analyze(input('a\nb', [s, s, s]))).toHaveLength(1);
  });
  it('is silent while the block is alive', () => {
    expect(ids(input('a', [step(1, [ptr('p', 'valid', 1)], [block(1, 1)])]))).toEqual([]);
  });
});

describe('address sanitizer findings', () => {
  const steps = [step(2, [ptr('q', 'freed', 1)], [block(1, 1, 3)])];
  it('attaches use-after-free to the step, block and only pointer', () => {
    const found = analyze(input('a\nreturn *q;', steps, {}, { memory: asan({}) })).find(f => f.id === 'use-after-free');
    expect(found).toMatchObject({ severity: 'error', line: 2, step: 0, blockIds: [1], variables: ['q'] });
  });
  it('leaves blockIds empty when two blocks come from the same line', () => {
    const two = [step(2, [], [block(1, 1), block(2, 1)])];
    expect(analyze(input('a\nb', two, {}, { memory: asan({}) }))[0].blockIds).toEqual([]);
  });
  it('gives no step for a threaded program', () => {
    const found = analyze(input('pthread_create(&t,0,f,0);\nreturn *q;', steps, {}, { memory: asan({}) }));
    expect(found.find(f => f.id === 'use-after-free')!.step).toBeNull();
  });
  it('reports overflow as out-of-bounds', () => {
    expect(ids(input('a\nb', [step(2)], {}, { memory: asan({ kind: 'heap-overflow', offsetText: 'after:0:20' }) }))).toEqual(['error:out-of-bounds']);
  });
  it('is silent when there is no report', () => {
    expect(ids(input('a', [step(1)], {}, { memory: { error: null, leaks: null, completed: true } }))).toEqual([]);
  });
});

describe('double-free and leak', () => {
  it('reports one double free even when both sources saw it', () => {
    const i = input('a\nfree(p);', [step(2, [ptr('p', 'freed', 1)], [block(1, 1, 1)])], { reason: 'double-free', line: 2 },
      { memory: asan({ kind: 'double-free', freeLine: 1 }) });
    expect(analyze(i).filter(f => f.id === 'double-free')).toMatchObject([{ line: 2, params: { freeLine: 1 } }]);
  });
  it('reports leaks with their allocation line', () => {
    const i = input('p = malloc(4);\nreturn 0;', [step(2, [], [block(1, 1)])], {},
      { memory: { error: null, completed: true, leaks: { leaks: [{ bytes: 4, count: 1, allocLine: 1 }] } } });
    expect(analyze(i)).toMatchObject([{ id: 'leak', line: 1, step: 0, blockIds: [1], params: { bytes: 4 } }]);
  });
});

describe('return-local', () => {
  const warning = { file: 'a.c', line: 1, column: 1, severity: 'warning' as const, message: '', flag: '-Wreturn-local-addr' };
  it('replaces null-deref when gcc nulled the returned address', () => {
    const i = input('return &x;\nint *p = bad();\n*p = 1;', [step(1, [], [], 'bad'), step(3, [ptr('p', 'null')])],
      { ...segv, line: 3 }, { diagnostics: [warning] });
    expect(analyze(i)).toMatchObject([{ id: 'return-local', step: 1, params: { returnLine: 1 } }]);
  });
  it('detects use of a pointer into a finished frame', () => {
    expect(ids(input('a\nprintf("%d", *d);', [step(2, [ptr('d', 'dead-frame')])]))).toEqual(['error:return-local']);
  });
  it('is silent when the dead pointer is only declared or copied', () => {
    expect(ids(input('a\nint *d = bad();\nint *e = d;', [step(2, [ptr('d', 'dead-frame')]), step(3, [ptr('d', 'dead-frame')])]))).toEqual([]);
  });
});

describe('stepForOccurrence and explain', () => {
  const trace = input('a\nb', [step(2), step(1), step(2)]).trace;
  it('counts executions of a line', () => {
    expect([stepForOccurrence(trace, 2, 2), stepForOccurrence(trace, 2, 3), stepForOccurrence(trace, 2, null)]).toEqual([2, null, null]);
  });
  it('fills every placeholder', () => {
    const base = { severity: 'error' as const, line: 3, step: null, blockIds: [], variables: [] };
    for (const id of ['null-deref', 'dangling', 'use-after-free', 'out-of-bounds', 'double-free', 'leak', 'return-local'] as const) {
      const text = Object.values(explain({ ...base, id, params: {} })).join(' ');
      expect(text).not.toMatch(/\{|undefined|null(?!\))/);
    }
  });
});
