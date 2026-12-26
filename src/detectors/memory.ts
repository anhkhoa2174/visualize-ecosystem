import { pointers, stepForOccurrence } from './common';
import type { AnalysisInput, Detector, Finding, FindingId } from './types';

const THREADS = /\bpthread_create\b|\bstd::(j?thread|async)\b/;
const IDS: Partial<Record<string, FindingId>> = {
  'use-after-free': 'use-after-free', 'heap-overflow': 'out-of-bounds', 'stack-overflow-write': 'out-of-bounds',
  'global-overflow': 'out-of-bounds', 'stack-use-after-return': 'return-local',
};

/** Locates an ASan report in the trace. Anything not certain is left empty. */
function locate({ trace, sourceLines }: AnalysisInput, line: number, occurrence: number | null, allocLine: number | null) {
  const threaded = sourceLines.some(l => THREADS.test(l));
  const step = threaded ? null : stepForOccurrence(trace, line, occurrence);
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
    const id = error && IDS[error.kind];
    if (!error || !id) return [];
    const at = locate(input, error.line, error.occurrence, error.allocLine);
    const params: Record<string, string | number> = { line: error.line };
    if (error.allocLine) params.allocLine = error.allocLine;
    if (error.freeLine) params.freeLine = error.freeLine;
    if (error.offsetText) params.offset = error.offsetText;
    if (error.variable) params.variable = error.variable;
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
    return (memory?.leaks?.leaks ?? []).map((l): Finding => {
      const blocks = last === null ? [] : trace.steps[last].heap.filter(b => b.state === 'live' && b.allocLine === l.allocLine);
      return { id: 'leak', severity: 'error', line: l.allocLine, step: last, variables: [],
        blockIds: blocks.length === 1 ? [blocks[0].id] : [], params: { bytes: l.bytes, allocLine: l.allocLine } };
    });
  },
};
