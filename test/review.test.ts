import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { visualize, type VisualizeResult } from '../src/pipeline';
import { run } from '../src/process';
import type { Step, Trace, Variable } from '../src/trace/types';
import { buildViewModel } from '../webview/model';
import { lineOf, writeSource } from './helpers';

type Ok = Extract<VisualizeResult, { ok: true }>;
const cacheDir = mkdtempSync(join(tmpdir(), 'viz-cache-'));
async function go(code: string, o: { name?: string; cache?: string; timeoutMs?: number; recordOnly?: boolean; onTrace?: (t: Trace) => void } = {}): Promise<Ok> {
  const r = await visualize({ source: writeSource(code, o.name ?? 'a.c').source, args: [], stdin: '', maxSteps: 1000,
    timeoutMs: o.timeoutMs ?? 60000, extraFlags: [], recordOnly: o.recordOnly ?? false, onTrace: o.onTrace },
    { extensionDir: resolve('.'), cacheDir: o.cache ?? cacheDir });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r;
}
const errors = (r: Ok) => r.findings.filter(f => f.severity === 'error');
const at = (r: Ok, code: string, marker: string): Step => r.trace.steps.find(s => s.line === lineOf(code, marker) && s.lineStart)!;
const inFrame = (s: Step, func: string, name: string): Variable => s.frames.find(f => f.func === func)!.vars.find(v => v.name === name)!;
const output = (r: Ok) => r.trace.steps.map(s => s.stdout).join('') + (r.trace.end.stdout ?? '');

describe('no false errors or invented values', () => {
  it('C1: hides undeclared variables of caller frames', async () => {
    const c = 'int work(void){\n  return 1; /*IN*/\n}\nint main(void){\n  int a = work(); /*CALL*/\n  int y = a + 1;\n  int *p = &y;\n  return *p - 2;\n}\n';
    const s = at(await go(c, { recordOnly: true }), c, '/*IN*/');
    expect(['a', 'y', 'p'].map(n => inFrame(s, 'main', n).state)).toEqual(['uninitialized', 'uninitialized', 'uninitialized']);
  });

  it('C2: a pointer to a local of a function called twice is not dead', async () => {
    const c = 'int *cur;\nvoid work(void){\n  int x = 1;\n  cur = &x;\n  *cur += 1;\n}\nint main(void){\n  work();\n  work();\n  return 0;\n}\n';
    expect(errors(await go(c))).toEqual([]);
  });

  it('C2: reassigning the same address to another local is not dead', async () => {
    const c = 'int *cur;\nvoid one(void){\n  int x = 1;\n  cur = &x;\n  *cur += 1;\n}\nvoid two(void){\n  int y = 1;\n  cur = &y;\n  *cur += 1;\n}\nint main(void){\n  one();\n  two();\n  return 0;\n}\n';
    expect(errors(await go(c))).toEqual([]);
  });

  it('C3: a compound literal in a leaf main is alive', async () => {
    const c = 'int main(void){\n  int *p = (int[]){1,2,3};\n  int s = *p;\n  s += p[1];\n  return s - 3;\n}\n';
    expect(errors(await go(c))).toEqual([]);
  });

  it('C4: a same-named dead pointer in a caller does not blame the callee', async () => {
    const c = 'int *bad(void){\n  int x = 1;\n  int *p = &x;\n  return p;\n}\nint use(int *r){\n  return *r; /*OK*/\n}\nint main(void){\n  int *r = bad();\n  int v = 5;\n  return use(&v) - 5 + (r == 0);\n}\n';
    expect(errors(await go(c))).toEqual([]);
  });

  it('I1: explains a null pointer passed to a function', async () => {
    const c = '#include <stdlib.h>\nstruct n { int val; };\nint get(struct n *head){\n  return head->val; /*BOOM*/\n}\nint main(void){\n  struct n *head = NULL;\n  return get(head);\n}\n';
    expect(errors(await go(c)).map(f => [f.id, f.line])).toContainEqual(['null-deref', lineOf(c, '/*BOOM*/')]);
  });
});

describe('recording', () => {
  it('I2: continues into a catch block', async () => {
    const c = '#include <cstdio>\n#include <stdexcept>\nint main(){\n  try {\n    throw std::runtime_error("x");\n  } catch (...) {\n    std::puts("caught"); /*C*/\n  }\n  std::puts("after");\n}\n';
    const r = await go(c, { name: 'a.cpp', recordOnly: true });
    expect(output(r)).toBe('caught\nafter\n');
    expect(at(r, c, '/*C*/')).toBeDefined();
  });

  it('I3: new still throws or returns null when it fails', async () => {
    const c = '#include <cstdio>\n#include <new>\nint main(){\n  long n = 1L << 60;\n  try { char *a = new char[n]; a[0] = 0; }\n  catch (const std::bad_alloc &) { std::puts("bad_alloc"); }\n  char *b = new (std::nothrow) char[n];\n  if (!b) std::puts("null");\n}\n';
    const r = await go(c, { name: 'a.cpp', recordOnly: true });
    expect(output(r)).toBe('bad_alloc\nnull\n');
    expect(r.trace.end.reason).toBe('exit');
  });

  it('I4: a handled SIGINT is not a crash', async () => {
    const c = '#include <signal.h>\n#include <stdio.h>\nvoid h(int s){ (void)s; }\nint main(void){\n  signal(SIGINT, h);\n  raise(SIGINT);\n  puts("on");\n  return 0;\n}\n';
    const r = await go(c, { recordOnly: true });
    expect([r.trace.end.reason, output(r)]).toEqual(['exit', 'on\n']);
  });

  it('I4: an unhandled SIGTERM is reported as a signal', async () => {
    const r = await go('#include <signal.h>\nint main(void){\n  raise(SIGTERM);\n  return 0;\n}\n', { recordOnly: true });
    expect(r.trace.end).toMatchObject({ reason: 'signal', signal: 'SIGTERM' });
  });

  it('I6: bounds a 2D array and deep recursion', async () => {
    const grid = await go('int main(void){\n  int g[100][100];\n  for (int i = 0; i < 100; i++) {\n    g[i][0] = i;\n  }\n  return 0;\n}\n', { recordOnly: true });
    expect(JSON.stringify(grid.trace).length).toBeLessThan(35e6);
    expect(JSON.stringify(grid.trace.steps[0]).length).toBeLessThan(100_000);
    const deep = await go('int f(int n){\n  int a = n;\n  return f(a + 1);\n}\nint main(void){\n  return f(0);\n}\n', { recordOnly: true });
    expect(Math.max(...deep.trace.steps.map(s => s.frames.length))).toBeLessThanOrEqual(21);
    expect(deep.trace.steps.at(-1)!.frames.at(-1)!.func).toBe('main');
  });

  it('I7: keeps the heap when the cache path contains a space', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  free(p); /*F*/\n  return 0;\n}\n';
    const r = await go(c, { cache: mkdtempSync(join(tmpdir(), 'Code - Insiders ')), recordOnly: true });
    expect(at(r, c, '/*F*/').heap).toHaveLength(1);
  });

  it('I8: leaves no forked children behind', async () => {
    await go('#include <unistd.h>\nint main(void){\n  if (fork() == 0) {\n    execlp("sleep", "sleep", "4243", (char *)0);\n  }\n  return 0;\n}\n', { recordOnly: true, timeoutMs: 8000 });
    expect((await run('pgrep', ['-f', '^sleep 4243'])).stdout).toBe('');
  });

  it('I15: hands over the trace before the memory check', async () => {
    let early: Trace | undefined;
    const r = await go('int main(void){\n  return 0;\n}\n', { onTrace: t => { early = t; } });
    expect(early).toBe(r.trace);
  });

  it('I16: keeps the end of long output and says when it cut', async () => {
    const c = '#include <stdio.h>\nint main(void){\n  for (int i = 0; i < 20000; i++) printf("0123456789");\n  puts("done");\n  return 0;\n}\n';
    const r = await go(c, { recordOnly: true });
    expect(output(r).endsWith('done\n')).toBe(true);
    const huge = await go('#include <stdio.h>\n#include <string.h>\nchar b[3000000];\nint main(void){\n  memset(b, 120, sizeof b - 1);\n  puts(b);\n  return 0;\n}\n', { recordOnly: true });
    expect(huge.trace.end.truncated).toBe(true);
  });
});

describe('findings and picture', () => {
  it('I5: shows only the line when the loop line has several entry points', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *a = malloc(3 * sizeof *a);\n  a[0] = a[1] = a[2] = 1;\n  int i = 0;\n  while (a[i] != 0) /*W*/\n    i++;\n  free(a);\n  return 0;\n}\n';
    const found = errors(await go(c)).find(f => f.id === 'out-of-bounds')!;
    expect([found.line, found.step]).toEqual([lineOf(c, '/*W*/'), null]);
  });

  it('I9: adds up leaks from the same line', async () => {
    const c = '#include <stdlib.h>\nstruct n { struct n *next; long v; };\nint main(void){\n  struct n *head = 0;\n  for (int i = 0; i < 3; i++) {\n    struct n *m = malloc(sizeof *m);\n    m->next = head;\n    head = m;\n  }\n  head = 0;\n  return 0;\n}\n';
    expect(errors(await go(c)).filter(f => f.id === 'leak').map(f => f.params.bytes)).toEqual([48]);
  });

  it('I10: reports errors it has no special text for', async () => {
    const mismatch = await go('int main(){\n  int *a = new int[4];\n  delete a;\n  return 0;\n}\n', { name: 'a.cpp' });
    expect(errors(mismatch).map(f => [f.id, f.line])).toContainEqual(['memory-error', 3]);
    const badFree = await go('#include <stdlib.h>\nint main(void){\n  int a[4];\n  free(a);\n  return 0;\n}\n');
    expect(errors(badFree).map(f => [f.id, f.line])).toContainEqual(['memory-error', 4]);
  });

  it('I11: builds C programs that use math.h', async () => {
    const r = await go('#include <math.h>\nint main(void){\n  volatile double x = 4;\n  return (int)sqrt(x) - 2;\n}\n', { recordOnly: true });
    expect(r.trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
  });

  it('I12, I13: points into an array and marks a moved pointer', async () => {
    const c = 'int main(void){\n  int a[4] = {1,2,3,4};\n  int *m = &a[2];\n  m++; /*MOVE*/\n  return *m - 4; /*END*/\n}\n';
    const r = await go(c, { recordOnly: true });
    const end = r.trace.steps.findIndex(s => s.line === lineOf(c, '/*END*/'));
    const vm = buildViewModel(r.trace, [], end);
    const m = vm.frames[0].cells.find(x => x.name === 'm')!;
    expect(vm.arrows).toContainEqual({ from: m.id, to: vm.frames[0].cells.find(x => x.name === 'a')!.id, status: 'valid' });
    expect(m.text).toContain('+12');
    expect(m.changed).toBe(true);
  });

  it('shows one element when the block size does not divide', async () => {
    const c = '#include <stdlib.h>\nstruct s { int n; int d[]; };\nint main(void){\n  struct s *p = malloc(sizeof *p + 3 * sizeof(int));\n  p->n = 3;\n  free(p); /*F*/\n  return 0;\n}\n';
    expect((at(await go(c, { recordOnly: true }), c, '/*F*/').heap[0].value as any).kind).toBe('struct');
  });

  it('hides compiler-made variables', async () => {
    const c = '#include <vector>\nint main(){\n  std::vector<int> v{1,2};\n  int s = 0;\n  for (int x : v) {\n    s += x; /*B*/\n  }\n  return s - 3;\n}\n';
    const names = at(await go(c, { name: 'a.cpp', recordOnly: true }), c, '/*B*/').frames[0].vars.map(x => x.name);
    expect(names.filter(n => n.startsWith('__'))).toEqual([]);
  });
});
