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
  svg.innerHTML = '<defs><marker id="head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker></defs>';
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
    path.setAttribute('marker-end', 'url(#head)');
    svg.append(path);
  }
}

export function render(root: HTMLElement, vm: ViewModel): void {
  const again = () => render(root, vm);
  root.replaceChildren();

  const memory = el('div', 'memory');
  const stack = el('section', 'stack');
  stack.append(el('h3', '', ui.stack));
  for (const frame of vm.frames) {
    const box = el('div', 'frame');
    box.append(el('h4', '', frame.title), ...frame.cells.map(c => cellNode(c, again)));
    stack.append(box);
  }
  const heap = el('section', 'heap');
  heap.append(el('h3', '', ui.heap));
  for (const block of vm.blocks) {
    const box = el('div', `block${block.freed ? ' freed' : ''}${block.changed ? ' changed' : ''}`);
    box.dataset.id = block.id;
    box.append(el('h4', '', block.title), cellNode(block.cell, again));
    heap.append(box);
  }
  memory.append(stack, heap);
  root.append(memory);
  if (vm.ending) root.append(el('p', 'ending', vm.ending));

  const findings = el('section', 'findings');
  if (!vm.findings.length) findings.append(el('p', 'empty', ui.noFinding));
  for (const f of vm.findings) {
    const box = el('article', `finding ${f.severity}${f.current ? ' current' : ''}`);
    box.append(prose('strong', '', `${f.severity === 'error' ? '⚠' : 'ℹ'} ${f.what}`), prose('p', '', f.cause), prose('p', 'fix', `${ui.fix}: ${f.fix}`));
    if (f.step === null) box.append(el('small', '', ui.lineOnly));
    else if (!f.current) {
      const jump = el('button', 'jump', ui.jump);
      jump.dataset.step = String(f.step);
      box.append(jump);
    }
    findings.append(box);
  }
  root.append(findings);

  if (vm.output) {
    const out = el('section', 'output');
    out.append(el('h3', '', ui.output), el('pre', '', vm.output));
    if (vm.blocks.some(b => b.freed)) out.append(el('small', '', ui.changedOutput));
    root.append(out);
  }
  drawArrows(root, memory, vm);
}
