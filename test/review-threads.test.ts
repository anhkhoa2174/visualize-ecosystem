import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLibviz } from '../src/build';
import { explain, endText } from '../src/i18n/vi';
import { visualize, type VisualizeResult } from '../src/pipeline';
import { buildViewModel } from '../webview/model';

const cacheDir = mkdtempSync(join(tmpdir(), 'viz-cache-'));
type Ok = Extract<VisualizeResult, { ok: true }>;
const go = async (file: string, extra: object = {}): Promise<Ok> => {
  const source = resolve('test/fixtures/threads', file);
  const r = await visualize({ source, args: [], stdin: '', maxSteps: 1000, timeoutMs: 30000, extraFlags: [], recordOnly: false, ...extra },
    { extensionDir: resolve('.'), cacheDir });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r;
};
const outcome = (r: Ok) => ({ end: r.trace.end.reason, code: r.trace.end.exitCode, errors: r.findings.filter(f => f.severity === 'error').map(f => f.id) });
const clean = { end: 'exit', code: 0, errors: [] };
const output = (r: Ok) => r.trace.steps.map(s => s.stdout).join('') + (r.trace.end.stdout ?? '');
const note = (r: Ok) => buildViewModel(r.trace, r.findings, r.trace.steps.length - 1, [], r.search).searchNote ?? '';

beforeAll(async () => { await buildLibviz({ nativeDir: resolve('native/libviz'), cacheDir }); });

describe('correct programs that used to hang or be called broken', () => {
  it.each([
    'rounds.c',       // C1: pthread_t reused after join
    'many.c',
    'sem3.c',         // C2: starved threads
    'semfull.c',
    'poll3.c',
    'timed.c',
    'polllock.c',
    'pipe.c',         // C3: the thread with the turn blocks in the kernel
    'epoll.c',
    'barrier.c',
    'once_sleep.c',
    'sigwait.c',
    'single.cpp',
    'promise.cpp',
    'cpppool.cpp',
    'cancel.c',       // I1
    'cancel2.c',
    'crossunlock.c',  // I2
    'exits.c',        // I6
    'sleep2.c',       // I7
  ])('%s runs to the end without an error', async file => {
    const started = Date.now();
    const r = await go(file);
    expect(outcome(r)).toEqual(clean);
    expect(r.search?.unfinished).toBe(0);
    expect(Date.now() - started).toBeLessThan(25000);
  });

  it('keeps the output of a program whose threads come in rounds', async () => {
    expect(output(await go('rounds.c'))).toContain('end');
  });
});

describe('what was found but not shown', () => {
  it('I3: says a deadlock lies beyond the recorded steps', async () => {
    const r = await go('late.c', { maxSteps: 200 });
    expect(r.trace.end.reason).toBe('step-limit');
    expect(note(r)).toContain('Đã tìm thấy deadlock');
  });
  it('I4: a semaphore deadlock is shown as stuck, not as a timeout', async () => {
    const r = await go('semdead.c');
    expect(r.trace.end.reason).toBe('stuck');
    expect(note(r)).toContain('thứ tự chạy');
  });
  it('I4: a lost wakeup says it depends on the order', async () => {
    const r = await go('lost.c');
    if (r.trace.end.reason === 'stuck' && r.search!.tried > 1) expect(note(r)).toContain('thứ tự chạy');
    expect(['stuck', 'exit']).toContain(r.trace.end.reason);
  });
  it('I8: names mutexes inside heap objects after the pointers to them', async () => {
    const r = await go('names.c');
    expect(r.trace.end.reason).toBe('deadlock');
    expect(r.trace.steps.at(-1)!.locks!.map(l => l.name).sort()).toEqual(['A->lk', 'B->lk']);
  });
  it('M3: the end sentence of a self-deadlock does not speak of several threads', async () => {
    const r = await go('late.c', { maxSteps: 5000 });
    const vm = buildViewModel(r.trace, r.findings, r.trace.steps.length - 1);
    expect(vm.ending).toContain('chính mutex nó giữ');
  });
});

describe('I5: the recorder itself', () => {
  it('replays a schedule too long for one environment string', async () => {
    const source = resolve('test/fixtures/threads/many.c');
    const { buildProgram } = await import('../src/build');
    const { record } = await import('../src/record');
    const { libviz } = await import('./helpers');
    const dir = mkdtempSync(join(tmpdir(), 'viz-long-'));
    const built = await buildProgram({ source, outDir: join(dir, 'out'), extraFlags: [], sanitize: false });
    if (!built.ok) throw new Error('build');
    const trace = await record({ source, binary: built.binary, libviz: await libviz(), recorderDir: resolve('recorder'), workDir: join(dir, 'w'),
      args: [], stdin: '', maxSteps: 5, timeoutMs: 30000, schedule: new Array(90000).fill(0) });
    expect(trace.steps.length).toBeGreaterThan(0);
  });
  it('says the recorder failed, not that the user pressed stop', async () => {
    const { parseTrace } = await import('../src/trace/parse');
    const header = JSON.stringify({ kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 1 });
    expect(parseTrace(header).end.reason).toBe('recorder-error');
    expect(endText('recorder-error', {})).toContain('Công cụ ghi gặp lỗi');
  });
});
