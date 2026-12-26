import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { visualize } from '../src/pipeline';
import { writeSource } from './helpers';

const cacheDir = mkdtempSync(join(tmpdir(), 'viz-cache-'));
const go = (code: string, extra: object = {}, extensionDir = resolve('.')) =>
  visualize({ source: writeSource(code).source, args: [], stdin: '', maxSteps: 200, timeoutMs: 30000, extraFlags: [], recordOnly: false, ...extra },
    { extensionDir, cacheDir });
const leaky = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  *p = 1;\n  return 0;\n}\n';

describe('visualize', () => {
  it('returns diagnostics for a compile error', async () => {
    const r = await go('int main(void){ return x; }\n');
    expect(r.ok).toBe(false);
  });
  it('records and checks a program', async () => {
    const r = await go(leaky);
    expect(r.ok && r.memoryChecked && r.findings.map(f => f.id)).toEqual(['leak']);
  });
  it('runs only once with recordOnly', async () => {
    const r = await go(leaky, { recordOnly: true });
    expect(r.ok && [r.memoryChecked, r.findings.length]).toEqual([false, 0]);
  });
  it('still returns a trace when the memory check cannot run', async () => {
    const r = await go(leaky, { extraFlags: ['-static-libasan', '-static'] });
    expect(r.ok && [r.memoryChecked, r.trace.steps.length > 0]).toEqual([false, true]);
  });
});
