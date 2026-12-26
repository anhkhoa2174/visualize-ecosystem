import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLibviz } from '../src/build';
import { visualize, type VisualizeResult } from '../src/pipeline';
import { buildViewModel } from '../webview/model';

const cacheDir = mkdtempSync(join(tmpdir(), 'viz-cache-'));
const dir = resolve('samples/memory');
const go = async (file: string, recordOnly = false) => {
  const r = await visualize({ source: join(dir, file), args: [], stdin: '', maxSteps: 1000, timeoutMs: 60000, extraFlags: [], recordOnly },
    { extensionDir: resolve('.'), cacheDir });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r as Extract<VisualizeResult, { ok: true }>;
};
const errors = (r: Extract<VisualizeResult, { ok: true }>) => r.findings.filter(f => f.severity === 'error');
const markedLine = (file: string) => readFileSync(join(dir, file), 'utf8').split('\n').findIndex(l => l.includes('LỖI')) + 1;

const EXPECTED: Record<string, string> = {
  null: 'null-deref', use_after_free: 'use-after-free', out_of_bounds: 'out-of-bounds',
  double_free: 'double-free', leak: 'leak', return_local: 'return-local',
};

beforeAll(async () => { await buildLibviz({ nativeDir: resolve('native/libviz'), cacheDir }); });

describe('samples', () => {
  const files = readdirSync(dir).filter(f => /_(bad|fixed)\./.test(f));
  it.each(files.filter(f => f.includes('_bad.')))('%s reports exactly its error', async file => {
    const r = await go(file);
    expect(errors(r).map(f => [f.id, f.line])).toEqual([[EXPECTED[file.split('_bad.')[0]], markedLine(file)]]);
    expect(r.memoryChecked).toBe(true);
  });
  it.each(files.filter(f => f.includes('_fixed.')))('%s reports no error', async file => {
    const r = await go(file);
    expect(errors(r)).toEqual([]);
    expect(r.trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
  });
  it('gives the same result twice', async () => {
    const [a, b] = [await go('use_after_free_bad.c'), await go('use_after_free_bad.c')];
    expect(a.trace.steps.map(s => s.line)).toEqual(b.trace.steps.map(s => s.line));
    expect(a.findings).toEqual(b.findings);
  });
  it('shows 200 steps within 10 seconds', async () => {
    const started = Date.now();
    const r = await go('steps200.c', true);
    buildViewModel(r.trace, r.findings, 0);
    expect(r.trace.steps.length).toBeGreaterThanOrEqual(200);
    console.log(`200 steps: ${r.trace.steps.length} steps in ${Date.now() - started} ms`);
    expect(Date.now() - started).toBeLessThan(10000);
  });
});
