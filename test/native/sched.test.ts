import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLibviz } from '../../src/build';
import { run } from '../../src/process';

const dir = mkdtempSync(join(tmpdir(), 'viz-sched-'));
let so: string;
const built = new Map<string, string>();
beforeAll(async () => { so = await buildLibviz({ nativeDir: resolve('native/libviz'), cacheDir: dir }); });

async function go(name: string, env: Record<string, string> = {}) {
  if (!built.has(name)) {
    const out = join(dir, name);
    const r = await run('gcc', ['-g', '-O0', '-pthread', resolve(`test/native/sched/${name}.c`), '-o', out]);
    if (r.code !== 0) throw new Error(r.stderr);
    built.set(name, out);
  }
  const resultFile = join(dir, `${name}.json`);
  const r = await run(built.get(name)!, [], { timeoutMs: 10000, env: { ...process.env, LD_PRELOAD: so, VIZ_RESULT: resultFile, ...env } });
  expect(r.timedOut).toBe(false);
  return { exit: r.code, ...JSON.parse(readFileSync(resultFile, 'utf8')) };
}
const ABBA = { VIZ_SCHEDULE: '0,1,2,1,2' };  // pthread_create is a decision point too

describe('libviz scheduler', () => {
  it('finds AB-BA with a given schedule', async () => {
    const r = await go('abba', ABBA);
    expect(r.outcome).toBe('deadlock');
    const owners = Object.fromEntries(r.waits.filter((w: any) => w.kind === 'mutex').map((w: any) => [w.thread, w.owner]));
    expect(owners).toEqual({ 1: 2, 2: 1 });
  });
  it('gives the same result 20 times', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) seen.add(JSON.stringify(await go('abba', ABBA), ['outcome', 'schedule', 'waits', 'thread', 'owner']));
    expect(seen.size).toBe(1);
  });
  it('finishes AB-BA with the default schedule', async () => {
    expect(await go('abba')).toMatchObject({ outcome: 'done', exit: 0, threads: 3 });
  });
  it('replays the choices a seed made', async () => {
    const seeded = await go('abba', { VIZ_SEED: '7' });
    const replayed = await go('abba', { VIZ_SCHEDULE: seeded.schedule.join(',') });
    expect([replayed.outcome, replayed.schedule]).toEqual([seeded.outcome, seeded.schedule]);
  });
  it('reports self-deadlock on relock', async () => {
    const r = await go('self');
    expect(r.outcome).toBe('deadlock');
    expect(r.waits.find((w: any) => w.kind === 'mutex')).toMatchObject({ thread: 1, owner: 1 });
  });
  it('does not report recursive or errorcheck relock', async () => {
    expect(await go('recursive')).toMatchObject({ outcome: 'done', exit: 0 });
  });
  it('reports stuck when the lock owner has exited', async () => {
    expect((await go('owner_exit')).outcome).toBe('stuck');
  });
  it('lets producer and consumer finish with a condition variable', async () => {
    for (const env of [{}, { VIZ_SEED: '3' }, { VIZ_SEED: '0' }] as Record<string, string>[]) expect(await go('prodcons', env)).toMatchObject({ outcome: 'done', exit: 0 });
  });
  it('ends normally with join, detach, pthread_exit and an early return from main', async () => {
    expect(await go('lifecycle')).toMatchObject({ outcome: 'done', exit: 0 });
  });
  it('finishes semaphore and rwlock programs and says they are unsupported', async () => {
    expect(await go('sem')).toMatchObject({ outcome: 'done', exit: 0, unsupported: true });
  });
  it('gives no-progress for a spin on a flag', async () => {
    expect((await go('spin', { VIZ_WATCHDOG: '1' })).outcome).toBe('no-progress');
  });
  it('says a single-threaded program has one thread', async () => {
    expect(await go('single')).toMatchObject({ outcome: 'done', threads: 1 });
  });
});
