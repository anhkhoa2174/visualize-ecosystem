import type { LockState, Step, ThreadState } from '../trace/types';
import type { AnalysisInput, Detector, Finding } from './types';

const lockName = (locks: LockState[], id?: string) => locks.find(l => l.id === id)?.name ?? 'mutex';

/** The thread this one cannot go on without, or null. */
function blocker(t: ThreadState, threads: ThreadState[], locks: LockState[]): number | null {
  if (t.state === 'mutex') return locks.find(l => l.id === t.waitsOn)?.owner ?? null;
  if (t.state === 'join' && threads.some(x => x.id === t.joins && x.state !== 'done')) return t.joins!;
  return null;
}

/** The first wait cycle, starting from its lowest thread id. */
export function waitCycle(threads: ThreadState[], locks: LockState[]): ThreadState[] | null {
  for (const start of threads) {
    const path: ThreadState[] = [];
    let at: ThreadState | undefined = start;
    while (at && !path.includes(at)) {
      path.push(at);
      const next: number | null = blocker(at, threads, locks);
      at = threads.find(t => t.id === next);
    }
    if (!at) continue;
    const cycle = path.slice(path.indexOf(at));
    const low = cycle.indexOf(cycle.reduce((a, b) => (b.id < a.id ? b : a)));
    return [...cycle.slice(low), ...cycle.slice(0, low)];
  }
  return null;
}

const lineIn = (t: ThreadState, step: Step) => t.frames[0]?.line ?? step.line;

export const deadlock: Detector = {
  id: 'deadlock',
  run({ trace }: AnalysisInput): Finding[] {
    const step = trace.steps.at(-1);
    if (!step?.threads || !step.locks || (trace.end.reason !== 'deadlock' && trace.end.reason !== 'stuck')) return [];
    const cycle = waitCycle(step.threads, step.locks);
    if (!cycle) return [];
    const base = { severity: 'error' as const, step: trace.steps.length - 1, blockIds: [], variables: [] };
    const first = cycle.find(t => t.id === step.thread) ?? cycle[0];
    const line = lineIn(first, step);
    if (cycle.length === 1)
      return [{ ...base, id: 'self-deadlock', line, params: { thread: first.id, lock: lockName(step.locks, first.waitsOn), line } }];
    const chain = cycle.map(t => `${t.id}:${t.state === 'join' ? 'join' : lockName(step.locks!, t.waitsOn)}`).join('>');
    return [{ ...base, id: 'deadlock', line, params: { cycle: chain } }];
  },
};

export const exitHoldingLock: Detector = {
  id: 'exit-holding-lock',
  run({ trace }: AnalysisInput): Finding[] {
    const last = trace.steps.at(-1);
    if (!last?.threads || !last.locks) return [];
    const blocked = trace.end.reason === 'deadlock' || trace.end.reason === 'stuck';
    return last.threads.flatMap(gone => gone.state !== 'done' ? [] : gone.holds.map(held => {
      const waiter = blocked ? last.threads!.find(t => t.state === 'mutex' && t.waitsOn === held) : undefined;
      const exit = trace.steps.map((s, i) => ({ s, i })).filter(x => x.s.thread === gone.id).at(-1);
      const params: Record<string, string | number> = { thread: gone.id, lock: lockName(last.locks!, held) };
      if (waiter) params.waiter = waiter.id;
      return { id: 'exit-holding-lock' as const, severity: waiter ? 'error' as const : 'note' as const,
        line: exit?.s.line ?? last.line, step: waiter ? trace.steps.length - 1 : exit?.i ?? null, blockIds: [],
        variables: [String(params.lock)], params };
    }));
  },
};
