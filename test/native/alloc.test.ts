import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLibviz } from '../../src/build';
import { run } from '../../src/process';

let so: string, probe: string;
const nativeDir = resolve('native/libviz');

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'viz-alloc-'));
  so = await buildLibviz({ nativeDir, cacheDir: dir });
  probe = join(dir, 'probe');
  const r = await run('gcc', ['-O0', '-fno-builtin', '-w', `-I${nativeDir}`, resolve('test/native/alloc_probe.c'), '-o', probe, '-ldl']);
  if (r.code !== 0) throw new Error(r.stderr);
});

describe('libviz allocation tracking', () => {
  let flags: number[], events: number[][];
  beforeAll(async () => {
    const r = await run(probe, [], { env: { ...process.env, LD_PRELOAD: so } });
    expect(r.code).toBe(0);
    const lines = r.stdout.split('\n');
    flags = lines.find(l => l.startsWith('R '))!.split(' ').slice(1).map(Number);
    events = lines.filter(l => l.startsWith('E ')).map(l => l.split(' ').slice(1).map(Number));
  });

  it('records no event for the first printf', () => expect(flags[0]).toBe(0));
  it('records an alloc and a free with the same block id', () => {
    expect(events[0].slice(0, 3)).toEqual([1, 1, 20]);
    expect(events[1].slice(0, 3)).toEqual([2, 1, 20]);
  });
  it('fills new memory with 0xFE, freed with 0xFD, and keeps calloc zeroed', () => {
    expect([flags[1], flags[2], flags[4]]).toEqual([0xfe, 0xfd, 0]);
  });
  it('does not reuse a freed address at once', () => expect(flags[3]).toBe(0));
  it('keeps contents across realloc as a new block', () => {
    expect(flags[5]).toBe(1);
    const tail = events.slice(-4).map(e => e.slice(0, 3));
    expect(tail).toEqual([[1, 4, 8], [1, 5, 4096], [2, 4, 8], [1, 6, 4]]);
  });
  it('aborts on double free', async () => {
    const r = await run(probe, ['double'], { env: { ...process.env, LD_PRELOAD: so } });
    expect(r.signal).toBe('SIGABRT');
  });
});
