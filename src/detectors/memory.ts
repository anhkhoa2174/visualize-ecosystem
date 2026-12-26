import { pointers, stepForOccurrence, stripped } from './common';
import type { AnalysisInput, Detector, Finding, FindingId } from './types';

// GDB counts entries into a loop line, the trace counts every return to its condition: they disagree
const LOOP = /\b(for|while)\b/;
const THREADS = /\bpthread_create\b|\bstd::(j?thread|async)\b/;
/** Plain crashes: the recorder sees those itself. */
const CRASHES = /^(SEGV|FPE|ILL|BUS|ABRT|stack-overflow)/;
const IDS: Partial<Record<string, FindingId>> = {
  'use-after-free': 'use-after-free', 'heap-overflow': 'out-of-bounds', 'stack-overflow-write': 'out-of-bounds',
  'global-overflow': 'out-of-bounds', 'stack-use-after-return': 'return-local',
};

/** Locates an ASan report in the trace. Anything not certain is left empty. */
function locate({ trace, sourceLines }: AnalysisInput, line: number, occurrence: number | null, allocLine: number | null) {
  const threaded = sourceLines.some(l => THREADS.test(l));
  const uncertain = threaded || LOOP.test(stripped(sourceLines[line - 1] ?? ''));
  const step = uncertain ? null : stepForOccurrence(trace, line, occurrence);
  let blockIds: number[] = [], variables: string[] = [];
  if (step !== null && allocLine !== null) {
    const blocks = trace.steps[step].heap.filter(b => b.allocLine === allocLine);
    if (blocks.length === 1) {
      blockIds = [blocks[0].id];
      const names = pointers(trace.steps[step]).filter(p => p.value.blockId === blocks[0].id).map(p => p.name);
      if (names.length === 1) variables = names;
    }
  }
  return { step, blockIds, variables };
}

export const asanMemory: Detector = {
  id: 'asan-memory',
  run(input) {
    const error = input.memory?.error;
    if (!error || !error.line || error.kind === 'double-free' || CRASHES.test(error.name)) return [];
    const id: FindingId = IDS[error.kind] ?? 'memory-error';
    const at = locate(input, error.line, error.occurrence, error.allocLine);
    const params: Record<string, string | number> = { line: error.line };
    if (error.allocLine) params.allocLine = error.allocLine;
    if (error.freeLine) params.freeLine = error.freeLine;
    if (error.offsetText) params.offset = error.offsetText;
    if (error.variable) params.variable = error.variable;
    if (id === 'memory-error') params.error = error.name;
    return [{ id, severity: 'error', line: error.line, ...at, params }];
  },
};

export const doubleFree: Detector = {
  id: 'double-free',
  run(input) {
    const { trace, memory } = input;
    const asan = memory?.error?.kind === 'double-free' ? memory.error : null;
    const recorded = trace.end.reason === 'double-free';
    if (!recorded && !asan) return [];
    const line = (recorded ? trace.end.line : asan?.line) ?? asan?.line ?? 0;
    const step = recorded && trace.steps.length ? trace.steps.length - 1 : null;
    const freed = step === null ? [] : trace.steps[step].heap.filter(b => b.state === 'freed');
    const block = freed.length === 1 ? freed[0] : undefined;
    const params: Record<string, string | number> = { line };
    const freeLine = asan?.freeLine ?? block?.freeLine;
    if (freeLine) params.freeLine = freeLine;
    return [{ id: 'double-free', severity: 'error', line, step, blockIds: block ? [block.id] : [], variables: [], params }];
  },
};

export const leak: Detector = {
  id: 'leak',
  run({ trace, memory }) {
    const last = trace.end.reason === 'exit' && trace.steps.length ? trace.steps.length - 1 : null;
    // direct and indirect leaks (a list's nodes) come from one line: report their sum
    const perLine = new Map<number, number>();
    for (const l of memory?.leaks?.leaks ?? []) perLine.set(l.allocLine, (perLine.get(l.allocLine) ?? 0) + l.bytes);
    return [...perLine].map(([allocLine, bytes]): Finding => {
      const l = { allocLine, bytes };
      const blocks = last === null ? [] : trace.steps[last].heap.filter(b => b.state === 'live' && b.allocLine === l.allocLine);
      return { id: 'leak', severity: 'error', line: l.allocLine, step: last, variables: [],
        blockIds: blocks.length === 1 ? [blocks[0].id] : [], params: { bytes: l.bytes, allocLine: l.allocLine } };
    });
  },
};
