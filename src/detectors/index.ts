import { crash, deadFrame } from './crash';
import { dangling } from './dangling';
import { deadlock, exitHoldingLock } from './locks';
import { asanMemory, doubleFree, leak } from './memory';
import type { AnalysisInput, Detector, Finding } from './types';

export * from './types';
export { stepForOccurrence } from './common';

const DETECTORS: Detector[] = [deadlock, exitHoldingLock, crash, deadFrame, asanMemory, doubleFree, leak, dangling];

/** Errors first. Two detectors seeing the same problem on the same line report it once. */
export function analyze(input: AnalysisInput): Finding[] {
  const seen = new Set<string>();
  return DETECTORS.flatMap(d => d.run(input)).filter(f => {
    const key = `${f.id}:${f.line}:${f.id === 'dangling' || f.id === 'exit-holding-lock' ? f.variables[0] : ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
