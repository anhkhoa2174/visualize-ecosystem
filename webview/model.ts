import type { Finding } from '../src/detectors/types';
import { endText, explain, threadText, ui } from '../src/i18n/vi';
import type { PointerStatus, Step, Trace, Value, Variable } from '../src/trace/types';
import { narrate, shortAddr, type Story } from './narrate';
import type { SearchResult } from '../src/search';
import { allFrames, cycleChain, searchMissed, searchNote, threadViews, type ThreadView } from './threads';

export interface Cell { id: string; name: string; type: string; text: string; ref?: string; status?: PointerStatus | 'uninitialized' | 'unreadable'; changed: boolean; children?: Cell[]; total?: number }
export interface FrameView { id: string; title: string; cells: Cell[] }
export interface BlockView { id: string; title: string; size: string; address: string; fresh: boolean; freed: boolean; changed: boolean; cell: Cell }
export interface FindingView { id: string; severity: 'error' | 'note'; current: boolean; step: number | null; line: number; what: string; cause: string; fix: string }
export interface ViewModel { step: number; total: number; line: number; frames: FrameView[]; blocks: BlockView[]; arrows: { from: string; to: string; status: PointerStatus }[]; findings: FindingView[]; output: string; ending: string | null; lineText: string; story: Story; ranText: string; thread: number; threads: ThreadView[]; cycle: string[] | null; searchNote: string | null; searchMissed: boolean }

interface Pointer { from: string; value: Extract<Value, { kind: 'pointer' }> }
interface Collected { addresses: Map<string, string>; pointers: Pointer[] }

export function syncText(value: Extract<Value, { kind: 'sync' }>): string {
  if (value.sync === 'cond') return threadText.cond;
  if (value.sync === 'thread') return threadText.name(value.owner!);
  return value.owner === null ? threadText.free : threadText.lockedBy(value.owner);
}

function valueCell(id: string, name: string, type: string, value: Value | null, state: Variable['state'], found: Collected): Cell {
  const cell: Cell = { id, name, type, text: '', changed: false };
  if (state !== 'ok' || !value) {
    cell.status = state === 'ok' ? 'unreadable' : state;
    cell.text = state === 'uninitialized' ? ui.uninitialized : ui.unreadable;
    return cell;
  }
  switch (value.kind) {
    case 'scalar':
    case 'raw':
      cell.text = value.text;
      break;
    case 'pointer': {
      cell.status = value.status;
      cell.ref = value.addr;
      const quoted = value.text === undefined ? '' : ` "${value.text}"`;
      const at = shortAddr(value.addr);
      cell.text = value.status === 'null' ? '∅ NULL'
        : value.status === 'freed' ? `${at} · ${ui.freed}`
        : value.status === 'dead-frame' ? `${at} · ${ui.deadFrame}`
        : value.status === 'unknown' ? (quoted ? quoted.trim() : `${at} (${ui.unknown})`)
        : `${at}${value.offset ? ` (+${value.offset} ${ui.bytes})` : ''}${quoted}`;
      if (value.status !== 'null') found.pointers.push({ from: id, value });
      break;
    }
    case 'sync':
      cell.text = syncText(value);
      break;
    case 'struct':
      cell.children = value.fields.map((f, i) => valueCell(`${id}/${i}`, f.name, f.type, f.value, f.state, found));
      break;
    case 'array':
      cell.children = value.items.map((item, i) => valueCell(`${id}/${i}`, `[${i}]`, '', item, 'ok', found));
      cell.total = value.total;
      break;
  }
  return cell;
}

function build(step: Step) {
  const found: Collected = { addresses: new Map(), pointers: [] };
  const every: FrameView[] = allFrames(step).map(f => ({
    id: f.id,
    title: f.func === '(global)' ? ui.global : `${f.func}()`,
    cells: f.vars.map(v => {
      const cell = valueCell(`${f.id}/${v.name}`, v.name, v.type, v.value, v.state, found);
      if (v.addr) found.addresses.set(v.addr, cell.id);
      return cell;
    }),
  }));
  const blocks: BlockView[] = step.heap.map(b => {
    const id = `b${b.id}`;
    const freed = b.state === 'freed';
    const shown: Value = freed || !b.value ? { kind: 'scalar', text: freed ? '??' : ui.notTyped } : b.value;
    const cell = valueCell(`${id}/v`, '', b.type ?? '', shown, 'ok', found);
    return { id, freed, changed: false, fresh: false, cell, title: b.type ?? ui.untyped, size: `${b.size} ${ui.bytes}`, address: shortAddr(b.addr) };
  });
  const arrows = found.pointers.flatMap(p => {
    const to = p.value.blockId !== undefined ? `b${p.value.blockId}` : found.addresses.get(p.value.base ?? p.value.addr);
    return to ? [{ from: p.from, to, status: p.value.status }] : [];
  });
  // the running thread's frames and the globals come first; other threads' frames follow
  return { frames: every.slice(0, step.frames.length), every, blocks, arrows };
}

const flatten = (cells: Cell[]): Cell[] => cells.flatMap(c => [c, ...flatten(c.children ?? [])]);
const signature = (c: Cell) => `${c.status}|${c.text}|${c.ref}`;

export function buildViewModel(trace: Trace, findings: Finding[], step: number, source: string[] = [], search?: SearchResult): ViewModel {
  const total = trace.steps.length;
  const index = Math.max(0, Math.min(step, total - 1));
  const current = trace.steps[index];
  const last = index === total - 1 || !current;
  const now = current ? build(current) : { frames: [], every: [], blocks: [], arrows: [] };

  if (index > 0) {
    const before = build(trace.steps[index - 1]);
    const all = (s: ReturnType<typeof build>) => flatten([...s.every.flatMap(f => f.cells), ...s.blocks.map(b => b.cell)]);
    const old = new Map(all(before).map(c => [c.id, signature(c)]));
    for (const cell of all(now)) cell.changed = old.get(cell.id) !== signature(cell);
    const oldBlocks = new Map(before.blocks.map(b => [b.id, b.freed]));
    for (const b of now.blocks) { b.changed = oldBlocks.get(b.id) !== b.freed; b.fresh = !oldBlocks.has(b.id); }
  }

  let output = trace.steps.slice(0, index + 1).map(s => s.stdout).join('');
  if (last) output += (trace.end.stdout ?? '') + (trace.end.truncated ? `\n… ${ui.truncated}` : '');

  return {
    step: index, total, line: current?.line ?? 0, frames: now.frames, blocks: now.blocks, arrows: now.arrows, output,
    thread: current?.thread ?? 0,
    threads: current?.threads ? threadViews(current, new Map(now.every.map(f => [f.id, f]))) : [],
    cycle: current?.threads ? cycleChain(current) : null,
    searchNote: searchNote(search, trace.end.reason), searchMissed: searchMissed(search, trace.end.reason),
    lineText: (source[(current?.line ?? 0) - 1] ?? '').trim(),
    story: narrate(trace, index),
    ranText: (source[(trace.steps[index - 1]?.line ?? 0) - 1] ?? '').trim(),
    ending: last ? endText(trace.end.reason, { ...trace.end, threads: trace.steps.at(-1)?.threads, locks: trace.steps.at(-1)?.locks, self: cycleChain(trace.steps.at(-1))?.length === 5 }) : null,
    // a note describes a moment; showing it earlier would talk about something not yet on screen
    findings: findings.map((f, i) => ({ f, i }))
      .filter(({ f }) => f.severity === 'error' || f.step === null || f.step <= index)
      .map(({ f, i }) => ({
        id: `f${i}`, severity: f.severity, step: f.step, line: f.line, ...explain(f),
        current: f.step === null ? f.line === current?.line : f.step === index,
      })),
  };
}

/** Index of the next step that starts `line`, looking after `from`. */
export function nextStepAtLine(trace: Trace, from: number, line: number): number | null {
  for (let i = from + 1; i < trace.steps.length; i++) if (trace.steps[i].line === line && trace.steps[i].lineStart) return i;
  return null;
}

/** Splits a command-line string: quotes and backslash, no variable expansion. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let word = '', has = false, quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (c === '\\' && i + 1 < text.length) { word += text[++i]; has = true; }
    else if (/\s/.test(c)) { if (has) out.push(word); word = ''; has = false; }
    else { word += c; has = true; }
  }
  if (has) out.push(word);
  return out;
}
