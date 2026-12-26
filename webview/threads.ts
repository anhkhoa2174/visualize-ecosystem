/** Everything the view shows only when a program has more than one thread. */
import { threadText as words } from '../src/i18n/vi';
import type { SearchResult } from '../src/search';
import { waitCycle } from '../src/detectors/locks';
import type { EndReason, Frame, Step, ThreadState } from '../src/trace/types';
import type { FrameView } from './model';

export interface ThreadView { id: number; running: boolean; state: ThreadState['state']; status: string; holds: string[]; waits: string | null; inCycle: boolean; func: string | null; frames: FrameView[] }

/** Frames of every thread, so that switching threads does not look like leaving a function. */
export const allFrames = (step: Step): Frame[] =>
  [...step.frames, ...(step.threads ?? []).filter(t => t.id !== step.thread).flatMap(t => t.frames)];

const lockName = (step: Step, id?: string) => step.locks?.find(l => l.id === id)?.name ?? 'mutex';

export function threadViews(step: Step, framesById: Map<string, FrameView>): ThreadView[] {
  const cycle = waitCycle(step.threads ?? [], step.locks ?? []) ?? [];
  return (step.threads ?? []).map(t => ({
    id: t.id, state: t.state, running: t.id === step.thread && t.state === 'running',
    status: t.state === 'join' ? words.joining(t.joins!) : words.state[t.state],
    holds: t.holds.map(h => lockName(step, h)),
    waits: t.state === 'mutex' ? lockName(step, t.waitsOn) : null,
    inCycle: cycle.some(c => c.id === t.id),
    func: t.frames.length ? `${t.frames.at(-1)!.func}()` : null,  // the function the thread was started with
    frames: t.frames.flatMap(f => framesById.get(f.id) ?? []),
  }));
}

/** Thread 1, chờ, m2, giữ bởi, Thread 2, …, back to Thread 1. */
export function cycleChain(step: Step | undefined): string[] | null {
  if (!step) return null;
  const cycle = waitCycle(step.threads ?? [], step.locks ?? []);
  if (!cycle) return null;
  const chain = [words.name(cycle[0].id)];
  cycle.forEach((t, i) => {
    const next = words.name(cycle[(i + 1) % cycle.length].id);
    if (t.state === 'join') chain.push(words.waitsForEnd, next);
    else chain.push(words.waitsFor, lockName(step, t.waitsOn), words.heldBy, next);
  });
  return chain;
}

/** The search saw a deadlock or a hang, but the recording stops before it. */
export const searchMissed = (search: SearchResult | undefined, end: EndReason) =>
  (search?.outcome === 'deadlock' || search?.outcome === 'stuck') && end !== 'deadlock' && end !== 'stuck';

export function searchNote(search: SearchResult | undefined, end: EndReason): string | null {
  if (!search || search.outcome === 'single-thread') return null;
  if (search.outcome !== 'none' && searchMissed(search, end)) return words.missed(search.outcome);
  if (search.outcome === 'deadlock') return search.tried > 1 ? words.foundAfter(search.tried) : null;
  const notes = [search.outcome === 'none' ? words.noneFound(search.tried) : words.stuckOrder];
  if (search.unfinished) notes.push(words.unfinished(search.unfinished));
  if (search.unsupported) notes.push(words.unsupported);
  return notes.join(' ') || null;
}
