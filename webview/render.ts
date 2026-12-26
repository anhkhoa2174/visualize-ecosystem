import { ui } from '../src/i18n/vi';
import type { Cell, ViewModel } from './model';

const COLLAPSED = 20;
const expanded = new Set<string>();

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

function drawArrows(root: HTMLElement, memory: HTMLElement, vm: ViewModel) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const marker = (id: string) => `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker>`;
  svg.innerHTML = `<defs>${marker('head')}${marker('head-bad')}</defs>`;
  memory.append(svg);
  const origin = memory.getBoundingClientRect();
  const find = (id: string) => [...root.querySelectorAll<HTMLElement>('[data-id]')].find(n => n.dataset.id === id);
  for (const arrow of vm.arrows) {
    const from = find(arrow.from), to = find(arrow.to);
    if (!from || !to) continue;
    const a = (from.querySelector('.value') ?? from).getBoundingClientRect(), b = to.getBoundingClientRect();
    const right = b.left > a.right;
    const x1 = a.right - origin.left, y1 = a.top + a.height / 2 - origin.top;
    const x2 = (right ? b.left : b.right) - origin.left, y2 = b.top + Math.min(b.height / 2, 14) - origin.top;
    const bend = right ? Math.max((x2 - x1) / 2, 20) : 40;
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', `arrow ${arrow.status}`);
    path.setAttribute('d', `M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 + (right ? -bend : bend)} ${y2}, ${x2} ${y2}`);
    path.setAttribute('marker-end', `url(#${arrow.status === 'freed' || arrow.status === 'dead-frame' ? 'head-bad' : 'head'})`);
    svg.append(path);
  }
}

function frameNode(title: string, cells: Cell[], again: () => void): HTMLElement {
  const box = el('div', 'card frame');
  box.append(el('h4', '', title), ...(cells.length ? cells.map(c => cellNode(c, again)) : [el('p', 'empty', ui.emptyFrame)]));
  return box;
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

export function render(root: HTMLElement, vm: ViewModel): void {
  const again = () => render(root, vm);
  root.replaceChildren();

  if (vm.line) {
    const bar = el('div', 'linebar');
    bar.append(el('span', 'label', ui.nextLine(vm.line)), el('code', '', vm.lineText));
    root.append(bar);
  }
  if (vm.ending) root.append(el('p', 'ending', vm.ending));
  // only a current error goes above the picture; everything else must not push it down
  const above = vm.findings.filter(f => f.current && f.severity === 'error');
  root.append(...above.map(findingNode));

  const memory = el('div', 'memory');
  const stack = el('section', 'stack');
  stack.append(el('h3', '', ui.stack), ...vm.frames.map(f => frameNode(f.title, f.cells, again)));
  const heap = el('section', 'heap');
  heap.append(el('h3', '', ui.heap));
  if (!vm.blocks.length) heap.append(el('p', 'empty', ui.emptyHeap));
  for (const block of vm.blocks) {
    const box = el('div', `card block${block.freed ? ' freed' : ''}${block.changed ? ' changed' : ''}`);
    box.dataset.id = block.id;
    const head = el('h4', '', block.title);
    head.append(el('span', 'chip', block.size));
    if (block.freed) head.append(el('span', 'chip danger', ui.freed));
    box.append(head, cellNode(block.cell, again));
    heap.append(box);
  }
  memory.append(stack, heap);
  root.append(memory);

  const others = vm.findings.filter(f => !above.includes(f));
  const findings = el('section', 'findings');
  if (!vm.findings.length) findings.append(el('p', 'empty', ui.noFinding));
  if (others.length) findings.append(el('h3', '', ui.inThisRun), ...others.map(findingNode));
  root.append(findings);

  if (vm.output) {
    const out = el('section', 'output');
    out.append(el('h3', '', ui.output), el('pre', '', vm.output));
    if (vm.blocks.some(b => b.freed)) out.append(el('small', '', ui.changedOutput));
    root.append(out);
  }
  drawArrows(root, memory, vm);
}
