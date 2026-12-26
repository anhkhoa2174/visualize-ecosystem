import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../src/build';

function source(name: string, code: string, dir = 'src') {
  const root = mkdtempSync(join(tmpdir(), 'viz-'));
  const srcDir = join(root, dir);
  mkdirSync(srcDir);
  const file = join(srcDir, name);
  writeFileSync(file, code);
  return { file, srcDir, out: join(root, 'out') };
}
const build = (s: { file: string; out: string }) => buildProgram({ source: s.file, outDir: s.out, extraFlags: [], sanitize: false });

describe('buildProgram', () => {
  it('builds from a path with spaces and Vietnamese letters', async () => {
    const s = source('con trỏ.c', 'int main(void){return 0;}\n', 'Bài tập 1');
    expect((await build(s)).ok).toBe(true);
  });
  it('reports errors with position', async () => {
    const r = await build(source('a.c', 'int main(void){\n  int x = 1\n  return x;\n}\n'));
    expect(r.ok).toBe(false);
    expect(r.diagnostics.find(d => d.severity === 'error')?.line).toBe(3);   // GCC points at the token after the missing ';'
  });
  it('keeps warning flags', async () => {
    const r = await build(source('a.c', 'int *f(void){ int x = 1; return &x; }\nint main(void){ return f() != 0; }\n'));
    expect(r.diagnostics.map(d => d.flag)).toContain('-Wreturn-local-addr');
  });
  it('writes nothing next to the source', async () => {
    const s = source('a.cpp', 'int main(){return 0;}\n');
    expect((await build(s)).ok).toBe(true);
    expect(readdirSync(s.srcDir)).toEqual(['a.cpp']);
  });
});
