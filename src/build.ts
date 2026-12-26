import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { run } from './process';

export interface CompilerDiagnostic { file: string; line: number; column: number; severity: 'error' | 'warning'; message: string; flag?: string }
export interface BuildResult { ok: boolean; binary: string; diagnostics: CompilerDiagnostic[] }

export const languageOf = (source: string): 'c' | 'cpp' => extname(source) === '.c' ? 'c' : 'cpp';
const DEBUG_FLAGS = ['-g3', '-O0', '-fno-omit-frame-pointer', '-pthread', '-ftrivial-auto-var-init=pattern', '-mno-red-zone', '-Wall'];

/** GCC prints one pretty-printed JSON array per compiler run, mixed with plain linker messages. */
function parseDiagnostics(stderr: string): CompilerDiagnostic[] {
  const out: CompilerDiagnostic[] = [];
  const plain: string[] = [];
  const lines = stderr.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('[')) { plain.push(lines[i]); continue; }
    let list: any[] | undefined;
    for (let j = i; j < lines.length && !list; j++) {
      if (!lines[j].trimEnd().endsWith(']')) continue;
      try { list = JSON.parse(lines.slice(i, j + 1).join('\n')); i = j; } catch { /* inner bracket, keep reading */ }
    }
    for (const d of list ?? []) {
      const caret = d.locations?.[0]?.caret;
      if (!caret) continue;
      out.push({ file: caret.file, line: caret.line, column: caret.column ?? caret['display-column'] ?? 1,
        severity: d.kind === 'warning' ? 'warning' : 'error', message: d.message, flag: d.option });
    }
  }
  for (const line of plain) {
    const m = /^(?:.*ld: )?(.+?):(\d+): ?(?:\([^)]*\): )?(undefined reference.*)$/.exec(line);
    if (m) out.push({ file: m[1], line: Number(m[2]), column: 1, severity: 'error', message: m[3] });
  }
  return out;
}

export async function buildProgram(o: { source: string; outDir: string; extraFlags: string[]; sanitize: boolean }): Promise<BuildResult> {
  mkdirSync(o.outDir, { recursive: true });
  const source = resolve(o.source);
  const binary = join(o.outDir, o.sanitize ? 'program-asan' : 'program');
  const args = [...DEBUG_FLAGS, '-fdiagnostics-format=json', ...(o.sanitize ? ['-fsanitize=address'] : []),
    source, '-o', binary, ...o.extraFlags, '-lm'];
  const r = await run(languageOf(source) === 'c' ? 'gcc' : 'g++', args, { cwd: o.outDir, timeoutMs: 60000 });
  const diagnostics = parseDiagnostics(r.stderr);
  if (r.code !== 0 && !diagnostics.some(d => d.severity === 'error')) {
    diagnostics.push({ file: source, line: 1, column: 1, severity: 'error', message: r.stderr.trim().slice(0, 2000) });
  }
  return { ok: r.code === 0, binary, diagnostics };
}

export async function buildLibviz(o: { nativeDir: string; cacheDir: string }): Promise<string> {
  const sources = readdirSync(o.nativeDir).filter(f => /\.[ch]$/.test(f)).sort();
  const version = await run('gcc', ['-dumpfullversion']);
  const hash = createHash('sha256').update(version.stdout).update('-fexceptions');
  for (const f of sources) hash.update(f).update(readFileSync(join(o.nativeDir, f)));
  const so = join(o.cacheDir, `libviz-${hash.digest('hex').slice(0, 12)}.so`);
  if (existsSync(so)) return so;
  mkdirSync(o.cacheDir, { recursive: true });
  const tmp = `${so}.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
  const r = await run('gcc', ['-std=gnu11', '-O2', '-g', '-shared', '-fPIC', '-pthread',
    ...sources.filter(f => f.endsWith('.c')).map(f => join(o.nativeDir, f)), '-fexceptions', '-o', tmp, '-ldl'], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error(`Cannot build libviz: ${r.stderr}`);
  renameSync(tmp, so);
  return so;
}
