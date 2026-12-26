import { pointers } from './common';
import type { Detector, Finding } from './types';

export const dangling: Detector = {
  id: 'dangling',
  run({ trace }) {
    const seen = new Set<string>();
    const out: Finding[] = [];
    trace.steps.forEach((step, index) => {
      for (const p of pointers(step)) {
        const key = `${p.frame}/${p.name}`;
        if (p.value.status !== 'freed' || seen.has(key)) continue;
        seen.add(key);
        const freeLine = step.heap.find(b => b.id === p.value.blockId)?.freeLine ?? step.line;
        out.push({ id: 'dangling', severity: 'note', line: freeLine, step: index, variables: [p.name],
          blockIds: p.value.blockId === undefined ? [] : [p.value.blockId], params: { name: p.name, freeLine } });
      }
    });
    return out;
  },
};
