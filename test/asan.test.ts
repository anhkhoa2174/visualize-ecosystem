import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkMemory } from '../src/asan';
import { buildProgram } from '../src/build';
import { resolve } from 'node:path';
import { lineOf, writeSource } from './helpers';

async function check(code: string, o: { timeoutMs?: number } = {}) {
  const { source, root } = writeSource(code);
  const built = await buildProgram({ source, outDir: join(root, 'out'), extraFlags: [], sanitize: true });
  if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
  return checkMemory({ source, binary: built.binary, recorderDir: resolve('recorder'), workDir: join(root, 'work'),
    args: [], stdin: '', timeoutMs: o.timeoutMs ?? 30000 });
}

describe('checkMemory', () => {
  it('finds which loop iteration overflowed', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *a = malloc(5 * sizeof(int));\n  for (int i = 0; i <= 5; i++) {\n    a[i] = i; /*W*/\n  }\n  free(a);\n  return 0;\n}\n';
    const r = await check(c);
    expect(r.error).toMatchObject({ kind: 'heap-overflow', access: 'write', line: lineOf(c, '/*W*/'), occurrence: 6,
      allocLine: 3, offsetText: 'after:0:20' });
  });

  it('reports alloc, free and use lines of a use-after-free', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4); /*A*/\n  free(p); /*F*/\n  return *p; /*U*/\n}\n';
    const r = await check(c);
    expect(r.error).toMatchObject({ kind: 'use-after-free', access: 'read', line: lineOf(c, '/*U*/'),
      allocLine: lineOf(c, '/*A*/'), freeLine: lineOf(c, '/*F*/'), occurrence: 1 });
  });

  it('names the variable of a stack overflow', async () => {
    const c = 'int main(void){\n  int a[5];\n  volatile int i = 5;\n  a[i] = 1; /*W*/\n  return 0;\n}\n';
    const r = await check(c);
    expect(r.error).toMatchObject({ kind: 'stack-overflow-write', variable: 'a', line: lineOf(c, '/*W*/') });
  });

  it('reports a double free', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  free(p); /*F1*/\n  free(p); /*F2*/\n  return 0;\n}\n';
    const r = await check(c);
    expect(r.error).toMatchObject({ kind: 'double-free', line: lineOf(c, '/*F2*/'), freeLine: lineOf(c, '/*F1*/') });
  });

  it("reports a leak at main's end", async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4); /*A*/\n  *p = 1;\n  return 0;\n}\n';
    const r = await check(c);
    expect(r.leaks?.leaks).toEqual([{ bytes: 4, count: 1, allocLine: lineOf(c, '/*A*/') }]);
    expect(r.error).toBeNull();
  });

  it('reports no leak when a global still points to the block', async () => {
    const r = await check('#include <stdlib.h>\nint *keep;\nint main(void){\n  keep = malloc(4);\n  return 0;\n}\n');
    expect(r).toEqual({ error: null, leaks: null, completed: true });
  });

  it('returns nothing for a correct program', async () => {
    const r = await check('#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  free(p);\n  return 0;\n}\n');
    expect(r).toEqual({ error: null, leaks: null, completed: true });
  });

  it('does not claim leaks after a timeout', async () => {
    const r = await check('#include <stdlib.h>\nint main(void){\n  volatile int x = 1;\n  void *p = malloc(4);\n  p = 0;\n  while (x) {}\n  return p != 0;\n}\n', { timeoutMs: 3000 });
    expect(r).toEqual({ error: null, leaks: null, completed: false });
  });
});
