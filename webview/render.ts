import { story, threadText, ui } from '../src/i18n/vi';
import type { Cell, ViewModel } from './model';
import type { ThreadView } from './threads';

const COLLAPSED = 20;
const expanded = new Set<string>();
const opened = new Map<number, boolean>(); // thread stacks the user opened or closed

/** Program data only ever goes in through textContent. */
function el(tag: string, className = '', text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Explanations mark names with backticks. */
function prose(tag: string, className: string, text: string): HTMLElement {
  const node = el(tag, className);
  node.append(...text.split('`').map((part, i) => (i % 2 ? el('code', '', part) : document.createTextNode(part))));
  return node;
}

function cellNode(cell: Cell, again: () => void): HTMLElement {
  const node = el('div', `cell${cell.changed ? ' changed' : ''}${cell.status ? ` ${cell.status}` : ''}`);
  node.dataset.id = cell.id;
  if (cell.name) node.append(el('span', 'name', cell.name));
  if (cell.type) node.title = cell.type;
  if (!cell.children) {
    node.append(el('span', 'value', cell.text));
    return node;
  }
  const open = expanded.has(cell.id);
  const shown = cell.total !== undefined && !open ? cell.children.slice(0, COLLAPSED) : cell.children;
  const body = el('div', cell.total !== undefined ? 'items' : 'fields');
  body.append(...shown.map(c => cellNode(c, again)));
  node.append(body);
  if (cell.total !== undefined && cell.total > shown.length) {
    const more = el('button', 'more', ui.showMore(shown.length, cell.total));
    more.addEventListener('click', () => { expanded.add(cell.id); again(); });
    node.append(more);
  }
  return node;
}

const lastPaths = new Map<string, string>();

function drawArrows(root: HTMLElement, memory: HTMLElement, vm: ViewModel, animate: boolean) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const marker = (id: string) => `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker>`;
  svg.innerHTML = `<defs>${marker('head')}${marker('head-bad')}</defs>`;
  memory.append(svg);
  const origin = memory.getBoundingClientRect();
  const find = (id: string) => [...root.querySelectorAll<HTMLElement>('[data-id]')].find(n => n.dataset.id === id);
  const seen = new Set<string>();
  for (const arrow of vm.arrows) {
    const from = find(arrow.from), to = find(arrow.to);
    if (!from || !to || from.closest('details:not([open])') || to.closest('details:not([open])')) continue;
    const a = (from.querySelector('.value') ?? from).getBoundingClientRect(), b = to.getBoundingClientRect();
    const right = b.left > a.right;
    const x1 = a.right - origin.left, y1 = a.top + a.height / 2 - origin.top;
    const x2 = (right ? b.left : b.right) - origin.left, y2 = b.top + Math.min(b.height / 2, 14) - origin.top;
    const bend = right ? Math.max((x2 - x1) / 2, 20) : 40;
    const d = `M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 + (right ? -bend : bend)} ${y2}, ${x2} ${y2}`;
    const bad = arrow.status === 'freed' || arrow.status === 'dead-frame';
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', `arrow ${arrow.status}`);
    path.setAttribute('d', d);
    path.setAttribute('marker-end', `url(#${bad ? 'head-bad' : 'head'})`);
    svg.append(path);
    if (bad) {
      const cross = document.createElementNS(NS, 'text');
      cross.setAttribute('class', 'cross');
      cross.setAttribute('x', String((x1 + x2) / 2));
      cross.setAttribute('y', String((y1 + y2) / 2));
      cross.textContent = '✕';
      svg.append(cross);
    }
    const previous = lastPaths.get(arrow.from);
    if (animate && previous !== d) {
      if (previous) path.animate?.([{ d: `path("${previous}")` }, { d: `path("${d}")` }], { duration: 450, easing: 'ease-in-out' });
      else path.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 450 });
    }
    lastPaths.set(arrow.from, d);
    seen.add(arrow.from);
  }
  for (const key of [...lastPaths.keys()]) if (!seen.has(key)) lastPaths.delete(key);
}

function storyNode(vm: ViewModel): HTMLElement {
  const box = el('div', 'story');
  if (vm.story.line === null) {
    box.append(el('p', 'empty', story.nothingYet));
    return box;
  }
  const head = el('div', 'ran');
  const who = vm.story.thread;
  head.append(el('span', 'label', who === undefined ? story.ran(vm.story.line) : threadText.ran(who, vm.story.line)), el('code', '', vm.ranText));
  const list = el('ul', '');
  const events = vm.story.events.length ? vm.story.events : [story.nothingVisible];
  list.append(...events.map(text => prose('li', '', text)));
  box.append(head, list);
  return box;
}

function frameNode(title: string, cells: Cell[], again: () => void): HTMLElement {
  const box = el('div', 'card frame');
  box.append(el('h4', '', title), ...(cells.length ? cells.map(c => cellNode(c, again)) : [el('p', 'empty', ui.emptyFrame)]));
  return box;
}

function threadsNode(vm: ViewModel): HTMLElement {
  const box = el('section', 'threads');
  const cards = el('div', 'thread-cards');
  cards.append(...vm.threads.map(t => {
    const card = el('div', `thread-card ${t.state}${t.running ? ' running' : ''}${t.inCycle ? ' cycled' : ''}`);
    card.append(el('b', '', threadText.name(t.id)));
    if (t.func) card.append(el('code', 'func', t.func));
    card.append(el('span', 'status', t.status));
    if (t.holds.length) card.append(el('span', 'holds', threadText.holds(t.holds.join(', '))));
    if (t.waits) card.append(el('span', 'waits', threadText.waits(t.waits)));
    return card;
  }));
  box.append(el('h3', '', threadText.title), cards);
  if (vm.cycle) {
    const chain = el('div', 'cycle');
    chain.append(el('h4', '', threadText.cycle), ...vm.cycle.map((part, i) => el('span', i % 2 ? 'link' : 'node', part)));
    box.append(chain);
  }
  return box;
}

function threadStack(t: ThreadView, again: () => void): HTMLElement {
  const group = document.createElement('details');
  group.open = opened.get(t.id) ?? (t.running || t.inCycle || t.state === 'mutex');
  const summary = document.createElement('summary');
  summary.textContent = `${threadText.name(t.id)} · ${t.status}`;
  summary.addEventListener('click', e => { e.preventDefault(); opened.set(t.id, !group.open); again(); });
  group.append(summary, ...t.frames.map(f => frameNode(f.title, f.cells, again)));
  return group;
}

function findingNode(f: ViewModel['findings'][number]): HTMLElement {
  const box = el('article', `finding ${f.severity}${f.current ? ' current' : ''}`);
  const details = document.createElement('details');
  details.open = f.current && f.severity === 'error';
  const summary = document.createElement('summary');
  summary.append(el('span', 'badge', f.severity === 'error' ? '⚠' : 'ℹ'), prose('span', 'what', f.what), el('span', 'where', `:${f.line}`));
  details.append(summary, prose('p', '', f.cause), prose('p', 'fix', `${ui.fix}: ${f.fix}`));
  if (f.step === null) details.append(el('small', '', ui.lineOnly));
  box.append(details);
  if (f.step !== null && !f.current) {
    const jump = el('button', 'jump', ui.jump);
    jump.dataset.step = String(f.step);
    box.append(jump);
  }
  return box;
}

export function render(root: HTMLElement, vm: ViewModel, animate = false): void {
  const again = () => render(root, vm);
  root.replaceChildren();
  root.classList.toggle('animate', animate);
  root.append(storyNode(vm));

  if (vm.line && !vm.ending) {
    const bar = el('div', 'linebar');
    const next = vm.threads.length ? threadText.nextLine(vm.thread, vm.line) : ui.nextLine(vm.line);
    bar.append(el('span', 'label', next), el('code', '', vm.lineText));
    root.append(bar);
  }
  if (vm.searchMissed) root.append(el('p', 'search-note missed', vm.searchNote!));
  if (vm.ending) root.append(el('p', 'ending', vm.ending));
  // only a current error goes above the picture; everything else must not push it down
  const above = vm.findings.filter(f => f.current && f.severity === 'error');
  root.append(...above.map(findingNode));

  if (vm.threads.length) root.append(threadsNode(vm));

  const memory = el('div', 'memory');
  const stack = el('section', 'stack');
  const globals = vm.frames.filter(f => f.id === 'globals');
  stack.append(el('h3', '', ui.stack), ...(vm.threads.length
    ? [...vm.threads.filter(t => t.frames.length).map(t => threadStack(t, again)), ...globals.map(f => frameNode(f.title, f.cells, again))]
    : vm.frames.map(f => frameNode(f.title, f.cells, again))));
  const heap = el('section', 'heap');
  heap.append(el('h3', '', ui.heap));
  if (!vm.blocks.length) heap.append(el('p', 'empty', ui.emptyHeap));
  for (const block of vm.blocks) {
    const box = el('div', `card block${block.freed ? ' freed' : ''}${block.changed ? ' changed' : ''}${block.fresh ? ' fresh' : ''}`);
    box.dataset.id = block.id;
    const head = el('h4', '', block.title);
    head.append(el('span', 'address', block.address), el('span', 'chip', block.size));
    box.append(head, cellNode(block.cell, again));
    if (block.freed) box.append(el('div', 'stamp', ui.freedStamp));
    heap.append(box);
  }
  memory.append(stack, heap);
  root.append(memory);

  const others = vm.findings.filter(f => !above.includes(f));
  const findings = el('section', 'findings');
  if (!vm.findings.length && !vm.searchMissed) findings.append(el('p', 'empty', ui.noFinding));
  if (vm.searchNote && !vm.searchMissed) findings.append(el('p', 'search-note', vm.searchNote));
  if (others.length) findings.append(el('h3', '', ui.inThisRun), ...others.map(findingNode));
  root.append(findings);

  if (vm.output) {
    const out = el('section', 'output');
    out.append(el('h3', '', ui.output), el('pre', '', vm.output));
    if (vm.blocks.some(b => b.freed)) out.append(el('small', '', ui.changedOutput));
    root.append(out);
  }
  drawArrows(root, memory, vm, animate);
}
