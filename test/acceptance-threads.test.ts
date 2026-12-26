import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLibviz } from '../src/build';
import { visualize, type VisualizeResult } from '../src/pipeline';

const cacheDir = mkdtempSync(join(tmpdir(), 'viz-cache-'));
const dir = resolve('samples/threads');
const go = async (file: string) => {
  const r = await visualize({ source: join(dir, file), args: [], stdin: '', maxSteps: 1000, timeoutMs: 60000, extraFlags: [], recordOnly: false },
    { extensionDir: resolve('.'), cacheDir });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r as Extract<VisualizeResult, { ok: true }>;
};
const errors = (r: Extract<VisualizeResult, { ok: true }>) => r.findings.filter(f => f.severity === 'error').map(f => f.id);
const EXPECTED: Record<string, string> = { abba: 'deadlock', three_way: 'deadlock', self_lock: 'self-deadlock', exit_holding: 'exit-holding-lock' };

beforeAll(async () => { await buildLibviz({ nativeDir: resolve('native/libviz'), cacheDir }); });

describe('thread samples', () => {
  const files = readdirSync(dir).filter(f => /_(bad|fixed)\./.test(f));
  it('has a bad and a fixed file for every case', () => {
    expect(files).toHaveLength(10);
  });
  it.each(files.filter(f => f.includes('_bad.')))('%s reports exactly its error', async file => {
    expect(errors(await go(file))).toEqual([EXPECTED[file.split('_bad.')[0]]]);
  });
  it.each(files.filter(f => f.includes('_fixed.')))('%s reports no error and ends', async file => {
    const r = await go(file);
    expect(errors(r)).toEqual([]);
    expect(r.trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
    expect(r.memoryChecked).toBe(true);
  });
  it('finds the deadlock in abba_bad.c 20 out of 20 times', async () => {
    for (let i = 0; i < 20; i++) expect((await go('abba_bad.c')).trace.end.reason).toBe('deadlock');
  }, 120000);
});
