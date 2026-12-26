/** Turns the difference between two steps into sentences: what did the last line actually do? */
import type { Finding } from '../src/detectors/types';
import { story } from '../src/i18n/vi';
import type { Step, Trace, Value, Variable } from '../src/trace/types';

export const shortAddr = (addr: string) => (addr.length > 8 ? `0x…${addr.slice(-4)}` : addr);

const MAX_EVENTS = 6;
type Named = { key: string; name: string; variable: Variable };
const variables = (step: Step): Named[] =>
  step.frames.flatMap(f => f.vars.map(variable => ({ key: `${f.id}/${variable.name}`, name: variable.name, variable })));
const show = (value: Value | null): string | null =>
  value?.kind === 'scalar' || value?.kind === 'raw' ? value.text : null;
const address = (v: Variable) => (v.state === 'ok' && v.value?.kind === 'pointer' ? v.value.addr : null);

export interface Story { line: number | null; events: string[] }

export function narrate(trace: Trace, index: number): Story {
  const now = trace.steps[index], before = trace.steps[index - 1];
  if (!now || !before) return { line: null, events: [] };
  const events: string[] = [];
  const oldFrames = new Set(before.frames.map(f => f.id)), newFrames = new Set(now.frames.map(f => f.id));

  for (const f of before.frames) if (!newFrames.has(f.id)) events.push(story.left(f.func));
  const entered = now.frames.filter(f => !oldFrames.has(f.id));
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
    } else if (previous.state === 'ok' && JSON.stringify(previous.value) !== JSON.stringify(variable.value)) {
      events.push(story.updated(name));
    }
  }

  for (const b of now.heap) {
    const previous = oldBlocks.get(b.id);
    if (b.state !== 'live' || !b.value) continue;
    const text = show(b.value);
    if (text !== null && text !== '?' && (!previous?.value || show(previous.value) !== text)) events.push(story.stored(text, shortAddr(b.addr)));
    else if (text === null && previous?.value && JSON.stringify(previous.value) !== JSON.stringify(b.value)) events.push(story.updatedBlock(shortAddr(b.addr)));
  }

  if (now.stdout) events.push(story.printed(now.stdout.trimEnd().slice(0, 80)));
  return { line: before.line, events: events.slice(0, MAX_EVENTS) };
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
