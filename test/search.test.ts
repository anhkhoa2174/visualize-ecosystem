import { dirname } from 'node:path';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../src/build';
import { searchSchedules, type SearchResult } from '../src/search';
import { libviz, writeSource } from './helpers';

async function search(code: string, o: Partial<Parameters<typeof searchSchedules>[0]> = {}, name = 'a.c'): Promise<SearchResult> {
  const { source, root } = writeSource(code, name);
  const built = await buildProgram({ source, outDir: join(root, 'out'), extraFlags: [], sanitize: false });
  if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
  return searchSchedules({ binary: built.binary, libviz: await libviz(), workDir: join(dirname(dirname(source)), 'search'),
    source, args: [], stdin: '', ...o });
}

const HEAD = '#include <pthread.h>\n#include <unistd.h>\n';
const worker = (name: string, a: string, b: string) =>
  `void *${name}(void *p){ pthread_mutex_lock(&${a}); pthread_mutex_lock(&${b}); pthread_mutex_unlock(&${b}); pthread_mutex_unlock(&${a}); return p; }\n`;
const ring = (pairs: [string, string][]) => HEAD +
  'pthread_mutex_t m1 = PTHREAD_MUTEX_INITIALIZER, m2 = PTHREAD_MUTEX_INITIALIZER, m3 = PTHREAD_MUTEX_INITIALIZER;\n' +
  pairs.map(([a, b], i) => worker('w' + i, a, b)).join('') +
  `int main(void){ pthread_t t[${pairs.length}]; void *(*f[])(void *) = {${pairs.map((_, i) => 'w' + i).join(', ')}};\n` +
  `  for (int i = 0; i < ${pairs.length}; i++) pthread_create(&t[i], 0, f[i], 0);\n` +
  `  for (int i = 0; i < ${pairs.length}; i++) pthread_join(t[i], 0);\n  return 0; }\n`;
const ABBA = ring([['m1', 'm2'], ['m2', 'm1']]);
const ORDERED = ring([['m1', 'm2'], ['m1', 'm2']]);

describe('searching thread schedules', () => {
  it('finds the AB-BA deadlock 20 out of 20 times', async () => {
    for (let i = 0; i < 20; i++) expect((await search(ABBA)).outcome).toBe('deadlock');
  });

  it('searches programs whose threads are started by std::thread', async () => {
    const r = await search('#include <mutex>\n#include <thread>\nstd::mutex a, b;\nint main(){\n'
      + '  std::thread x([] { std::lock_guard<std::mutex> g(a); std::lock_guard<std::mutex> h(b); });\n'
      + '  std::thread y([] { std::lock_guard<std::mutex> g(b); std::lock_guard<std::mutex> h(a); });\n'
      + '  x.join(); y.join();\n  return 0;\n}\n', {}, 'a.cpp');
    expect(r.outcome).toBe('deadlock');
  });

  it('finds a three-thread cycle', async () => {
    const r = await search(ring([['m1', 'm2'], ['m2', 'm3'], ['m3', 'm1']]));
    expect(r.outcome).toBe('deadlock');
    expect(r.schedule.length).toBeGreaterThan(0);
  });

  it('reports none and how many were tried for a correct program', async () => {
    const r = await search(ORDERED);
    expect(r).toMatchObject({ outcome: 'none', unfinished: 0, unsupported: false, schedule: [] });
    expect(r.tried).toBe(50);
  });

  it('counts a schedule that never ends as unfinished and stays within 10 seconds', async () => {
    const started = Date.now();
    const r = await search(HEAD + 'void *w(void *p){ for (;;) ; return p; }\nint main(void){ pthread_t t; pthread_create(&t,0,w,0); pthread_join(t,0); return 0; }\n');
    expect(r.outcome).toBe('none');
    expect(r.unfinished).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(12000);
  });

  it('skips the search for single-threaded programs', async () => {
    expect(await search('int main(void){ return 0; }\n')).toMatchObject({ outcome: 'single-thread', tried: 0 });
  });

  it('can be cancelled', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 300);
    const started = Date.now();
    const r = await search(HEAD + 'void *w(void *p){ sleep(1); for (;;) ; return p; }\nint main(void){ pthread_t t; pthread_create(&t,0,w,0); pthread_join(t,0); return 0; }\n', { signal: abort.signal });
    expect(r.outcome).toBe('none');
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
