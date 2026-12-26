import { ui } from '../src/i18n/vi';
import type { FromWebview, MemoryState, ToWebview } from '../src/messages';
import type { Finding } from '../src/detectors/types';
import type { Trace } from '../src/trace/types';
import { buildViewModel, nextStepAtLine, splitArgs } from './model';
import { render } from './render';

declare function acquireVsCodeApi(): { postMessage(message: FromWebview): void };
const vscode = acquireVsCodeApi();

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = byId('view'), status = byId('status'), slider = byId<HTMLInputElement>('slider');
const args = byId<HTMLInputElement>('args'), stdin = byId<HTMLTextAreaElement>('stdin'), position = byId('position');

let trace: Trace | null = null;
let findings: Finding[] = [];
let step = 0;
let source: string[] = [];

const banner = byId('banner'), enable = byId('enable'), note = byId('note');
function memoryState(state: MemoryState) {
  banner.hidden = state === 'checked';
  banner.className = state;
  note.textContent = state === 'checking' ? ui.checking : state === 'off' ? ui.checkOff : state === 'incomplete' ? ui.checkIncomplete : '';
  enable.hidden = state !== 'off';
}

function show(next: number) {
  if (!trace) return;
  const vm = buildViewModel(trace, findings, next, source);
  step = vm.step;
  render(view, vm);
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
      position.textContent = '';
      banner.hidden = true;
      break;
  }
});
vscode.postMessage({ type: 'ready' });
