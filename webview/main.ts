import { ui } from '../src/i18n/vi';
import type { FromWebview, MemoryState, ToWebview } from '../src/messages';
import type { Finding } from '../src/detectors/types';
import type { Trace } from '../src/trace/types';
import type { SearchResult } from '../src/search';
import { buildViewModel, nextStepAtLine, splitArgs } from './model';
import { render } from './render';
import { timelineMarks } from './narrate';

declare function acquireVsCodeApi(): { postMessage(message: FromWebview): void };
const vscode = acquireVsCodeApi();

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = byId('view'), status = byId('status'), slider = byId<HTMLInputElement>('slider');
const args = byId<HTMLInputElement>('args'), stdin = byId<HTMLTextAreaElement>('stdin'), position = byId('position');

let trace: Trace | null = null;
let findings: Finding[] = [];
let step = 0;
let source: string[] = [];
let search: SearchResult | undefined;

const banner = byId('banner'), enable = byId('enable'), note = byId('note');
function memoryState(state: MemoryState) {
  banner.hidden = state === 'checked';
  banner.className = state;
  note.textContent = state === 'checking' ? ui.checking : state === 'off' ? ui.checkOff : state === 'incomplete' ? ui.checkIncomplete : state === 'blocked' ? ui.checkBlocked : '';
  enable.hidden = state !== 'off';
}

function drawTimeline() {
  const line = byId('timeline');
  line.replaceChildren();
  if (!trace || trace.steps.length < 2) return;
  const place = (index: number) => `${(index / (trace!.steps.length - 1)) * 100}%`;
  const here = document.createElement('i');
  here.style.left = place(step);
  line.append(here);
  const used = new Map<number, number>(); // several marks on one step sit side by side
  for (const mark of timelineMarks(trace, findings)) {
    const beside = used.get(mark.step) ?? 0;
    used.set(mark.step, beside + 1);
    const button = document.createElement('button');
    button.className = `mark ${mark.kind}`;
    button.textContent = mark.kind === 'alloc' ? '+' : mark.kind === 'free' ? '−' : '!';
    button.title = mark.label;
    button.setAttribute('aria-label', mark.label);
    button.style.left = `calc(${place(mark.step)} + ${beside * 19}px)`;
    button.addEventListener('click', () => show(mark.step));
    line.append(button);
  }
}

function show(next: number) {
  if (!trace) return;
  const vm = buildViewModel(trace, findings, next, source, search);
  const moved = vm.step !== step;
  step = vm.step;
  render(view, vm, moved);
  drawTimeline();
  slider.max = String(Math.max(vm.total - 1, 0));
  slider.value = String(step);
  position.textContent = vm.total ? `${step + 1} / ${vm.total}` : ui.noSteps;
  if (vm.line) vscode.postMessage({ type: 'step', line: vm.line });
}

byId('first').addEventListener('click', () => show(0));
byId('last').addEventListener('click', () => show((trace?.steps.length ?? 1) - 1));
enable.addEventListener('click', () => vscode.postMessage({ type: 'enableCheck' }));
byId('back').addEventListener('click', () => show(step - 1));
byId('next').addEventListener('click', () => show(step + 1));
slider.addEventListener('input', () => show(Number(slider.value)));
byId('rerun').addEventListener('click', () => vscode.postMessage({ type: 'rerun', args: splitArgs(args.value), argsText: args.value, stdin: stdin.value }));
byId('stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
view.addEventListener('click', e => {
  const target = (e.target as HTMLElement).closest<HTMLElement>('.jump');
  if (target) show(Number(target.dataset.step));
});
window.addEventListener('keydown', e => {
  if ((e.target as HTMLElement).matches('input[type=text], textarea')) return;
  const target = { ArrowLeft: step - 1, ArrowRight: step + 1, Home: 0, End: (trace?.steps.length ?? 1) - 1 }[e.key];
  if (target !== undefined) { e.preventDefault(); show(target); }
});
window.addEventListener('resize', () => show(step));

window.addEventListener('message', (e: MessageEvent<ToWebview>) => {
  const m = e.data;
  switch (m.type) {
    case 'init': args.value = m.argsText; stdin.value = m.stdin; break;
    case 'progress': status.textContent = m.text; break;
    case 'stale': status.textContent = ui.stale; document.body.classList.add('stale'); break;
    case 'goToLine': {
      const found = trace && nextStepAtLine(trace, step, m.line);
      if (found !== null) show(found);
      break;
    }
    case 'load':
      trace = m.trace;
      source = m.source;
      search = m.search;
      findings = m.findings;
      status.textContent = '';
      memoryState(m.memory);
      document.body.classList.remove('stale');
      show(0);
      break;
    case 'findings':
      findings = m.findings;
      memoryState(m.memory);
      show(step);
      break;
    case 'clear':
      trace = null;
      findings = [];
      view.replaceChildren();
      byId('timeline').replaceChildren();
      position.textContent = '';
      banner.hidden = true;
      break;
  }
});
vscode.postMessage({ type: 'ready' });
