// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ui } from '../../src/i18n/vi';
import type { Step, Trace, Variable } from '../../src/trace/types';
import { buildViewModel } from '../../webview/model';
import { render } from '../../webview/render';

function draw(vars: Variable[], heap: Step['heap'] = []) {
  const trace: Trace = { header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 10 }, end: { kind: 'end', reason: 'exit' },
    steps: [{ kind: 'step', index: 0, thread: 0, line: 1, func: 'main', lineStart: true, heap, stdout: '', frames: [{ id: 'f', func: 'main', line: 1, vars }] }] };
  const root = document.createElement('div');
  render(root, buildViewModel(trace, [], 0));
  return root;
}
const v = (name: string, value: Variable['value'], state: Variable['state'] = 'ok'): Variable => ({ name, type: 't', addr: null, state, value });

describe('render', () => {
  it('escapes program data', () => {
    const root = draw([v('s', { kind: 'scalar', text: '<img src=x onerror=alert(1)>' })]);
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
  });
  it('labels every state in words', () => {
    const p = (status: any) => ({ kind: 'pointer' as const, addr: '0x1', status });
    const text = draw([v('a', p('freed')), v('b', p('dead-frame')), v('c', null, 'uninitialized'), v('d', null, 'unreadable'), v('e', p('unknown')), v('f', p('null'))],
      [{ id: 1, addr: '0x1', size: 4, state: 'freed', allocLine: 1, freeLine: 2, value: null }]).textContent!;
    for (const label of [ui.freed, ui.deadFrame, ui.uninitialized, ui.unreadable, ui.unknown, '∅', '??']) expect(text).toContain(label);
  });
  it('draws only 20 cells of a huge array until asked', () => {
    const items = Array.from({ length: 100 }, () => ({ kind: 'scalar' as const, text: '0' }));
    const root = draw([v('big', { kind: 'array', items, total: 1000000 })]);
    expect(root.querySelectorAll('.cell .cell')).toHaveLength(20);
    const more = root.querySelector<HTMLButtonElement>('button.more')!;
    expect(more.textContent).toContain('1000000');
    more.click();
    expect(root.querySelectorAll('.cell .cell')).toHaveLength(100);
  });
  it('shows names in explanations as code, not as backticks', () => {
    const root = document.createElement('div');
    const trace: Trace = { header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 10 }, end: { kind: 'end', reason: 'exit' }, steps: [] };
    render(root, buildViewModel(trace, [{ id: 'dangling', severity: 'note', line: 1, step: null, blockIds: [], variables: ['p'], params: { name: 'p', freeLine: 1 } }], 0));
    expect(root.textContent).not.toContain('`');
    expect([...root.querySelectorAll('article code')].map(c => c.textContent)).toContain('p = NULL');
  });
  it('shows the address a pointer holds and stamps freed memory', () => {
    const root = draw([v('p', { kind: 'pointer', addr: '0x5555555592a0', status: 'freed', blockId: 1 })],
      [{ id: 1, addr: '0x5555555592a0', size: 4, state: 'freed', allocLine: 1, freeLine: 2, value: null }]);
    expect(root.querySelector('.stack .value')!.textContent).toContain('0x…92a0');
    expect(root.querySelector('.block h4')!.textContent).toContain('0x…92a0');
    expect(root.querySelector('.block .stamp')!.textContent).toBe(ui.freedStamp);
  });
  it('says no error was recognised without claiming the program is correct', () => {
    expect(draw([]).textContent).toContain(ui.noFinding);
  });
});
