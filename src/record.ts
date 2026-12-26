import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { languageOf } from './build';
import { withPreload } from './preload';
import { run } from './process';
import { parseTrace } from './trace/parse';
import type { Trace } from './trace/types';

export interface RecordOptions {
  source: string; binary: string; libviz: string; recorderDir: string; workDir: string;
  args: string[]; stdin: string; maxSteps: number; timeoutMs: number; signal?: AbortSignal;
  schedule?: number[];
}

export async function record(o: RecordOptions): Promise<Trace> {
  mkdirSync(o.workDir, { recursive: true });
  const stdinFile = join(o.workDir, 'stdin');
  const stdoutFile = join(o.workDir, 'stdout');
  const traceFile = join(o.workDir, 'trace.jsonl');
  const scheduleFile = join(o.workDir, 'schedule');  // too long for an environment variable
  const configFile = join(o.workDir, 'config.json');
  rmSync(traceFile, { force: true });
  rmSync(stdoutFile, { force: true });
  writeFileSync(stdinFile, o.stdin);
  writeFileSync(scheduleFile, (o.schedule ?? []).join(','));
  const source = resolve(o.source);
  const r = await withPreload(o.libviz, libviz => {
    writeFileSync(configFile, JSON.stringify({ source, language: languageOf(source), libviz, args: o.args,
      stdinFile, stdoutFile, traceFile, maxSteps: o.maxSteps,
      scheduleFile: o.schedule?.length ? scheduleFile : null, nativeDir: resolve(o.recorderDir, '..', 'native', 'libviz') }));
    return run('gdb', ['-nx', '-q', '-batch', '-x', join(o.recorderDir, 'record.py'), o.binary], {
      cwd: dirname(source), timeoutMs: o.timeoutMs, signal: o.signal,
      env: { ...process.env, VIZ_CONFIG: configFile, SHELL: '/bin/sh' },
    });
  });

  let text = '';
  try { text = readFileSync(traceFile, 'utf8'); } catch { /* reported below */ }
  if (!text) throw new Error(`GDB did not produce a trace: ${(r.stderr || r.stdout).slice(-2000)}`);
  const trace = parseTrace(text);
  if (r.timedOut) trace.end = { kind: 'end', reason: 'timeout' };
  else if (o.signal?.aborted) trace.end = { kind: 'end', reason: 'stopped' };
  return trace;
}
