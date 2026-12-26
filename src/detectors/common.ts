import type { Step, Trace, Value, Variable } from '../trace/types';

export type PointerVar = { name: string; frame: string; value: Extract<Value, { kind: 'pointer' }> };

export function pointers(step: Step): PointerVar[] {
  return step.frames.flatMap(f => f.vars.flatMap((v: Variable) =>
    v.state === 'ok' && v.value?.kind === 'pointer' ? [{ name: v.name, frame: f.id, value: v.value }] : []));
}

/** What the current line can name: the innermost frame, plus globals it does not shadow. */
export function visiblePointers(step: Step): PointerVar[] {
  const inner = step.frames[0];
  if (!inner) return [];
  const local = new Set(inner.vars.map(v => v.name));
  return pointers(step).filter(p => p.frame === inner.id || (p.frame === 'globals' && !local.has(p.name)));
}

export const stripped = (line: string) => line.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'/g, '""').replace(/\/\/.*|\/\*.*?\*\//g, '');

/** True if the line reads or writes through `name`. A declaration like `int *name` does not count. */
export function dereferences(line: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[=(,;{}+\\-/&|!<>?:\\[]|\\breturn)\\s*\\*\\s*${n}\\b|\\b${n}\\s*(->|\\[)`).test(stripped(line));
}

/** The n-th time (1-based) execution reached the start of `line`. */
export function stepForOccurrence(trace: Trace, line: number, occurrence: number | null): number | null {
  if (occurrence === null) return null;
  let seen = 0;
  for (let i = 0; i < trace.steps.length; i++) {
    const s = trace.steps[i];
    if (s.lineStart && s.line === line && ++seen === occurrence) return i;
  }
  return null;
}
