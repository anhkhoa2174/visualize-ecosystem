/** Turns the difference between two steps into sentences: what did the last line actually do? */
import type { Finding } from '../src/detectors/types';
import { story, threadText } from '../src/i18n/vi';
import { allFrames } from './threads';
import type { Step, Trace, Value, Variable } from '../src/trace/types';

export const shortAddr = (addr: string) => (addr.length > 8 ? `0x…${addr.slice(-4)}` : addr);

const MAX_EVENTS = 6;
type Named = { key: string; name: string; variable: Variable };
const variables = (step: Step): Named[] =>
  allFrames(step).flatMap(f => f.vars.map(variable => ({ key: `${f.id}/${variable.name}`, name: variable.name, variable })));
const show = (value: Value | null): string | null =>
  value?.kind === 'scalar' || value?.kind === 'raw' ? value.text
    : value?.kind === 'sync' && value.sync === 'thread' ? threadText.name(value.owner!) : null;
/** Mutexes changing hands is told by the lock events, not as a changed variable. */
const content = (value: unknown) => JSON.stringify(value, (_, v) => (v?.kind === 'sync' && v.sync !== 'thread' ? undefined : v));
const address = (v: Variable) => (v.state === 'ok' && v.value?.kind === 'pointer' ? v.value.addr : null);

export interface Story { line: number | null; thread?: number; events: string[] }

/** Threads created or ended, locks taken and released, and who has to wait. */
function threadEvents(before: Step, now: Step): string[] {
  if (!now.threads) return [];
  const events: string[] = [];
  const oldOwner = new Map((before.locks ?? []).map(l => [l.id, l.owner]));
  const old = new Map((before.threads ?? []).map(t => [t.id, t]));
  for (const t of now.threads) if (t.id > 0 && !old.has(t.id)) events.push(threadText.created(t.id));
  for (const l of now.locks ?? []) {
    const had = oldOwner.get(l.id) ?? null;
    if (had === l.owner) continue;
    if (had !== null) events.push(threadText.unlocked(had, l.name));
    if (l.owner !== null) events.push(threadText.locked(l.owner, l.name));
  }
  for (const t of now.threads) {
    const was = old.get(t.id);
    if (t.state === 'done' && was && was.state !== 'done') events.push(threadText.ended(t.id));
    else if (t.state === 'mutex' && (was?.state !== 'mutex' || was.waitsOn !== t.waitsOn)) {
      const lock = now.locks?.find(l => l.id === t.waitsOn);
      events.push(threadText.blockedOn(t.id, lock?.name ?? 'mutex', lock?.owner ?? null));
    } else if (t.state === 'cond' && was?.state !== 'cond') events.push(threadText.blockedCond(t.id));
    else if (t.state === 'join' && was?.state !== 'join') events.push(threadText.blockedJoin(t.id, t.joins!));
  }
  if (now.thread !== before.thread) events.push(threadText.turn(now.thread));
  return events;
}

export function narrate(trace: Trace, index: number): Story {
  const now = trace.steps[index], before = trace.steps[index - 1];
  if (!now || !before) return { line: null, events: [] };
  const events = threadEvents(before, now);
  const was = allFrames(before), is = allFrames(now);
  const oldFrames = new Set(was.map(f => f.id)), newFrames = new Set(is.map(f => f.id));

  for (const f of was) if (!newFrames.has(f.id)) events.push(story.left(f.func));
  const entered = is.filter(f => !oldFrames.has(f.id));
  for (const f of entered) {
    const args = f.vars.flatMap(v => (v.state === 'ok' && show(v.value) !== null ? [`\`${v.name}\` = \`${show(v.value)}\``] : []));
    events.push(story.entered(f.func, args.join(', ')));
  }

  const oldBlocks = new Map(before.heap.map(b => [b.id, b]));
  for (const b of now.heap) {
    const old = oldBlocks.get(b.id);
    if (!old && b.state === 'live') events.push(story.allocated(b.size, shortAddr(b.addr)));
    if (old?.state === 'live' && b.state === 'freed') {
      const holders = variables(now).filter(x => x.variable.value?.kind === 'pointer' && x.variable.value.blockId === b.id).map(x => `\`${x.name}\``);
      events.push(story.freed(b.size, shortAddr(b.addr), holders.join(', ')));
    }
  }

  const old = new Map(variables(before).map(x => [x.key, x.variable]));
  for (const { key, name, variable } of variables(now)) {
    const previous = old.get(key);
    // variables of a frame just entered are already described by "entered"
    if (!previous || variable.state !== 'ok') continue;
    const to = address(variable);
    if (to !== null) {
      if (previous.state === 'ok' && address(previous) === to) continue;
      const source = variables(before).find(x => x.key !== key && address(x.variable) === to);
      events.push(variable.value!.kind === 'pointer' && variable.value!.status === 'null' ? story.nulled(name)
        : source ? story.copied(name, shortAddr(to), source.name) : story.received(name, shortAddr(to)));
    } else if (show(variable.value) !== null) {
      if (previous.state !== 'ok') events.push(story.assigned(name, show(variable.value)!));
      else if (show(previous.value) !== show(variable.value)) events.push(story.changed(name, show(previous.value)!, show(variable.value)!));
    } else if (previous.state === 'ok' && content(previous.value) !== content(variable.value)) {
      events.push(story.updated(name));
    }
  }

  for (const b of now.heap) {
    const previous = oldBlocks.get(b.id);
    if (b.state !== 'live' || !b.value) continue;
    const text = show(b.value);
    if (text !== null && text !== '?' && (!previous?.value || show(previous.value) !== text)) events.push(story.stored(text, shortAddr(b.addr)));
    else if (text === null && previous?.value && content(previous.value) !== content(b.value)) events.push(story.updatedBlock(shortAddr(b.addr)));
  }

  if (now.stdout) events.push(story.printed(now.stdout.trimEnd().slice(0, 80)));
  return { line: before.line, ...(now.threads && { thread: before.thread }), events: events.slice(0, MAX_EVENTS) };
}

export interface Mark { step: number; kind: 'alloc' | 'free' | 'error'; label: string }

export function timelineMarks(trace: Trace, findings: Finding[]): Mark[] {
  const marks: Mark[] = [];
  trace.steps.forEach((s, i) => {
    const before = new Map((trace.steps[i - 1]?.heap ?? []).map(b => [b.id, b.state]));
    if (s.heap.some(b => !before.has(b.id))) marks.push({ step: i, kind: 'alloc', label: story.markAlloc(i + 1) });
    if (s.heap.some(b => b.state === 'freed' && before.get(b.id) === 'live')) marks.push({ step: i, kind: 'free', label: story.markFree(i + 1) });
  });
  for (const f of findings) if (f.severity === 'error' && f.step !== null) marks.push({ step: f.step, kind: 'error', label: story.markError(f.step + 1) });
  return marks.sort((a, b) => a.step - b.step);
}
