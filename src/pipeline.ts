import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMemory, type MemoryCheck } from './asan';
import { buildLibviz, buildProgram, type CompilerDiagnostic } from './build';
import { analyze, type Finding } from './detectors';
import { record } from './record';
import type { Trace } from './trace/types';

export interface VisualizeOptions { source: string; args: string[]; stdin: string; maxSteps: number; timeoutMs: number; extraFlags: string[]; recordOnly: boolean; signal?: AbortSignal; onTrace?: (trace: Trace) => void }
export type VisualizeResult = { ok: false; diagnostics: CompilerDiagnostic[] } | { ok: true; trace: Trace; findings: Finding[]; memoryChecked: boolean }

export async function visualize(o: VisualizeOptions, dirs: { extensionDir: string; cacheDir: string }): Promise<VisualizeResult> {
  const work = mkdtempSync(join(tmpdir(), 'cppviz-'));
  const recorderDir = join(dirs.extensionDir, 'recorder');
  try {
    const sourceLines = readFileSync(o.source, 'utf8').split('\n');
    const built = await buildProgram({ source: o.source, outDir: join(work, 'build'), extraFlags: o.extraFlags, sanitize: false });
    if (!built.ok) return { ok: false, diagnostics: built.diagnostics };
    const libviz = await buildLibviz({ nativeDir: join(dirs.extensionDir, 'native', 'libviz'), cacheDir: dirs.cacheDir });
    const run = { source: o.source, args: o.args, stdin: o.stdin, timeoutMs: o.timeoutMs, signal: o.signal, recorderDir };
    const trace = await record({ ...run, binary: built.binary, libviz, workDir: join(work, 'record'), maxSteps: o.maxSteps });

    o.onTrace?.(trace);

    let memory: MemoryCheck | null = null;
    const hung = trace.end.reason === 'timeout' || trace.end.reason === 'stopped';
    if (!o.recordOnly && !hung && !o.signal?.aborted) {
      try {
        const asan = await buildProgram({ source: o.source, outDir: join(work, 'asan'), extraFlags: o.extraFlags, sanitize: true });
        // a program that ran into the step limit is probably looping: do not wait a whole timeout for it
        const timeoutMs = trace.end.reason === 'step-limit' ? Math.min(o.timeoutMs, 10000) : o.timeoutMs;
        if (asan.ok) memory = await checkMemory({ ...run, timeoutMs, binary: asan.binary, workDir: join(work, 'check') });
      } catch { /* the trace is still worth showing */ }
    }
    const findings = analyze({ trace, memory, diagnostics: built.diagnostics, sourceLines });
    return { ok: true, trace, findings, memoryChecked: memory?.completed ?? false };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
