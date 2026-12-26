import { dereferences, visiblePointers } from './common';
import type { AnalysisInput, Detector, Finding } from './types';

const RETURN_WARNING = '-Wreturn-local-addr';

/** Functions gcc warned about. It makes them return NULL, so the symptom is a null dereference. */
function nulledFunctions({ diagnostics, trace }: AnalysisInput) {
  return diagnostics.filter(d => d.flag === RETURN_WARNING).flatMap(d => {
    const func = trace.steps.find(s => s.line === d.line)?.func;
    return func ? [{ func, line: d.line }] : [];
  });
}

/** null-deref and return-local share the crash evidence, so one detector decides between them. */
export const crash: Detector = {
  id: 'crash',
  run(input) {
    const { trace, sourceLines } = input;
    const last = trace.steps.length - 1;
    const { end } = trace;
    if (end.reason !== 'signal' || end.signal !== 'SIGSEGV' || !end.line || last < 0) return [];
    const text = sourceLines[end.line - 1] ?? '';
    const nulls = visiblePointers(trace.steps[last]).filter(p => p.value.status === 'null' && dereferences(text, p.name));
    const name = nulls.length === 1 ? nulls[0].name : null;
    const source = nulledFunctions(input).find(f =>
      name ? sourceLines.some(l => new RegExp(`\\b${name}\\s*=\\s*${f.func}\\s*\\(`).test(l)) : text.includes(`*${f.func}(`));
    const base = { severity: 'error' as const, line: end.line, step: last, blockIds: [], variables: name ? [name] : [] };
    if (source) return [{ ...base, id: 'return-local', params: { returnLine: source.line, line: source.line } }];
    return name ? [{ ...base, id: 'null-deref', params: { name, line: end.line } }] : [];
  },
};

export const deadFrame: Detector = {
  id: 'dead-frame',
  run({ trace, sourceLines }) {
    const seen = new Set<string>();
    const out: Finding[] = [];
    trace.steps.forEach((step, index) => {
      const text = sourceLines[step.line - 1] ?? '';
      for (const p of visiblePointers(step)) {
        if (p.value.status !== 'dead-frame' || !dereferences(text, p.name) || seen.has(`${step.line}/${p.name}`)) continue;
        seen.add(`${step.line}/${p.name}`);
        out.push({ id: 'return-local', severity: 'error', line: step.line, step: index, blockIds: [], variables: [p.name],
          params: { line: step.line } });
      }
    });
    return out;
  },
};
