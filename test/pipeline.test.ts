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
  it('pipeline replays the found schedule', async () => {
    const code = '#include <pthread.h>\npthread_mutex_t m1 = PTHREAD_MUTEX_INITIALIZER, m2 = PTHREAD_MUTEX_INITIALIZER;\n'
      + 'void *a(void *p){ pthread_mutex_lock(&m1); pthread_mutex_lock(&m2); pthread_mutex_unlock(&m2); pthread_mutex_unlock(&m1); return p; }\n'
      + 'void *b(void *p){ pthread_mutex_lock(&m2); pthread_mutex_lock(&m1); pthread_mutex_unlock(&m1); pthread_mutex_unlock(&m2); return p; }\n'
      + 'int main(void){ pthread_t x, y;\n  pthread_create(&x,0,a,0);\n  pthread_create(&y,0,b,0);\n  pthread_join(x,0);\n  pthread_join(y,0);\n  return 0; }\n';
    const r = await go(code);
    expect(r.ok && [r.trace.end.reason, r.search?.outcome, r.memoryChecked]).toEqual(['deadlock', 'deadlock', false]);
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
