// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SearchResult } from '../../src/search';
import type { LockState, Step, ThreadState, Trace } from '../../src/trace/types';
import { buildViewModel } from '../../webview/model';
import { render } from '../../webview/render';

const frame = (id: number, func: string, line: number, name = 'x', text = '1') =>
  ({ id: `${func}@${id}`, func, line, vars: [{ name, type: 'int', addr: null, state: 'ok' as const, value: { kind: 'scalar' as const, text } }] });
const thread = (id: number, state: ThreadState['state'], extra: Partial<ThreadState> = {}): ThreadState =>
  ({ id, state, holds: [], frames: state === 'done' ? [] : [frame(id, ['main', 'a', 'b'][id], 10 + id)], ...extra });
const step = (current: number, threads: ThreadState[], locks: LockState[] = []): Step => ({ kind: 'step', index: 0, thread: current,
  line: 10 + current, func: 'f', lineStart: true, heap: [], stdout: '', threads, locks, frames: threads.find(t => t.id === current)!.frames });
const trace = (steps: Step[], reason: Trace['end']['reason'] = 'exit'): Trace =>
  ({ header: { kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 10 }, steps, end: { kind: 'end', reason } });
function draw(t: Trace, at = t.steps.length - 1, search?: SearchResult) {
  const root = document.createElement('div');
  render(root, buildViewModel(t, [], at, [], search));
  return root;
}
const texts = (root: HTMLElement, selector: string) => [...root.querySelectorAll(selector)].map(n => n.textContent);

const locks = (a: number | null, b: number | null) => [{ id: 'L1', name: 'm1', owner: a }, { id: 'L2', name: 'm2', owner: b }];
const stuck = [thread(0, 'join', { joins: 1 }), thread(1, 'mutex', { waitsOn: 'L2', holds: ['L1'] }), thread(2, 'mutex', { waitsOn: 'L1', holds: ['L2'] })];
const found: SearchResult = { outcome: 'none', schedule: [], tried: 50, unfinished: 2, unsupported: true };

describe('threads panel', () => {
  it('says each state in words, with the mutexes held and awaited', () => {
    const [main, one] = texts(draw(trace([step(2, stuck, locks(1, 2))], 'deadlock')), '.thread-card');
    expect(main).toContain('chờ Thread 1 kết thúc');
    expect(one).toContain('đang chờ mutex');
    expect(one).toContain('giữ m1');
    expect(one).toContain('chờ m2');
  });
  it('draws the wait cycle in order', () => {
    const root = draw(trace([step(2, stuck, locks(1, 2))], 'deadlock'));
    expect(texts(root, '.cycle .node')).toEqual(['Thread 1', 'm2', 'Thread 2', 'm1', 'Thread 1']);
    expect(texts(root, '.cycle .link')).toEqual(['chờ', 'giữ bởi', 'chờ', 'giữ bởi']);
  });
  it('draws a self-deadlock as a cycle of one thread', () => {
    const t = [thread(0, 'mutex', { waitsOn: 'L1', holds: ['L1'] })];
    expect(texts(draw(trace([step(0, t, locks(0, null))], 'deadlock')), '.cycle .node')).toEqual(['Thread 0', 'm1', 'Thread 0']);
  });
  it('keeps mutex names as text', () => {
    const t = [thread(0, 'mutex', { waitsOn: 'L1', holds: ['L1'] })];
    const root = draw(trace([step(0, t, [{ id: 'L1', name: '<img src=x>', owner: 0 }])], 'deadlock'));
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('<img src=x>');
  });
  it('splits the stack by thread and opens the running one', () => {
    const root = draw(trace([step(1, [thread(0, 'ready'), thread(1, 'running')])]));
    const groups = [...root.querySelectorAll<HTMLDetailsElement>('.stack details')];
    expect(groups.map(g => g.open)).toEqual([false, true]);
    expect(groups[1].querySelector('summary')!.textContent).toBe('Thread 1 · đang chạy');
    expect(root.querySelector('.linebar')).toBeNull();  // the run has ended
  });
  it('opens the stack of a thread stuck on a mutex', () => {
    const t = [thread(0, 'mutex', { waitsOn: 'L1' }), thread(1, 'done', { holds: ['L1'] })];
    const root = draw(trace([step(0, t, locks(1, null))], 'stuck'));
    expect(root.querySelector<HTMLDetailsElement>('.stack details')!.open).toBe(true);
  });
  it('names the thread that runs next', () => {
    const two = [thread(0, 'ready'), thread(1, 'running')];
    const root = draw(trace([step(1, two), step(1, two)]), 0);
    expect(root.querySelector('.linebar')!.textContent).toContain('Thread 1 sắp chạy dòng 11');
  });
  it('is absent for a single thread', () => {
    const single: Step = { kind: 'step', index: 0, thread: 0, line: 1, func: 'main', lineStart: true, heap: [], stdout: '', frames: [frame(0, 'main', 1)] };
    const root = draw(trace([single]));
    expect(root.querySelector('.threads, .stack details')).toBeNull();
  });
  it('says what not finding a deadlock is worth', () => {
    const text = draw(trace([step(0, [thread(0, 'running')])]), 0, found).textContent!;
    expect(text).toContain('Đã thử 50 thứ tự chạy, không thấy deadlock. Điều này không chứng minh chương trình không thể deadlock.');
    expect(text).toContain('2 lần không kết thúc');
    expect(text).toContain('chưa theo dõi đầy đủ');
  });
  it('says a found deadlock needed a particular order', () => {
    const text = draw(trace([step(2, stuck, locks(1, 2))], 'deadlock'), 0, { ...found, outcome: 'deadlock', tried: 3, unfinished: 0, unsupported: false }).textContent!;
    expect(text).toContain('chỉ xảy ra với một số thứ tự chạy');
  });
});

describe('story with threads', () => {
  const story = (before: Step, after: Step) => texts(draw(trace([before, after]), 1), '.story li').join(' | ');

  it('tells a thread switch without pretending functions were left or entered', () => {
    const two = (current: number) => [thread(0, 'join', { joins: 1 }), thread(1, current === 1 ? 'running' : 'ready'), thread(2, current === 2 ? 'running' : 'ready')];
    const text = story(step(1, two(1)), step(2, two(2)));
    expect(text).toContain('Đến lượt Thread 2');
    expect(text).not.toMatch(/Thoát hàm|Vào hàm/);
  });
  it('tells who locked, unlocked and has to wait', () => {
    const before = step(1, [thread(1, 'running', { holds: ['L1'] }), thread(2, 'ready')], locks(1, null));
    const after = step(2, [thread(1, 'mutex', { waitsOn: 'L2' }), thread(2, 'running', { holds: ['L2'] })], locks(null, 2));
    const text = story(before, after);
    expect(text).toContain('Thread 1 mở khóa m1');
    expect(text).toContain('Thread 2 khóa m2');
    expect(text).toContain('Thread 1 phải chờ m2 (Thread 2 đang giữ)');
  });
  it('tells that a thread was created and that one ended', () => {
    expect(story(step(0, [thread(0, 'running')]), step(0, [thread(0, 'running'), thread(1, 'ready')]))).toContain('Tạo Thread 1');
    expect(story(step(1, [thread(0, 'ready'), thread(1, 'running')]), step(0, [thread(0, 'running'), thread(1, 'done')]))).toContain('Thread 1 kết thúc');
  });
  it('says which thread ran the line', () => {
    const two = [thread(0, 'ready'), thread(1, 'running')];
    expect(draw(trace([step(1, two), step(1, two)]), 1).querySelector('.story .label')!.textContent).toBe('Thread 1, dòng 11 vừa chạy');
  });
});

describe('synchronisation objects', () => {
  const sync = (name: string, kind: 'mutex' | 'cond' | 'thread', owner: number | null) =>
    ({ name, type: 't', addr: null, state: 'ok' as const, value: { kind: 'sync' as const, sync: kind, owner } });
  const one = (vars: ReturnType<typeof sync>[]) => draw(trace([{ kind: 'step', index: 0, thread: 0, line: 1, func: 'main', lineStart: true,
    heap: [], stdout: '', frames: [{ id: 'f', func: 'main', line: 1, vars }] }]));

  it('are single cells in words', () => {
    const root = one([sync('a', 'mutex', 1), sync('b', 'mutex', null), sync('c', 'cond', null), sync('t', 'thread', 2)]);
    expect(texts(root, '.cell .value')).toEqual(['🔒 Thread 1 giữ', '🔓 chưa khóa', 'condition variable', 'Thread 2']);
  });
  it('names the function each thread runs', () => {
    expect(texts(draw(trace([step(1, [thread(0, 'ready'), thread(1, 'running')])])), '.thread-card .func')).toEqual(['main()', 'a()']);
  });
});
