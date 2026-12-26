import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildLibviz, buildProgram } from '../src/build';
import { record, type RecordOptions } from '../src/record';
import type { Step, Trace } from '../src/trace/types';

const cache = mkdtempSync(join(tmpdir(), 'viz-cache-'));
export const libviz = () => buildLibviz({ nativeDir: resolve('native/libviz'), cacheDir: cache });

export function writeSource(code: string, name = 'a.c', dirName = 'src') {
  const root = mkdtempSync(join(tmpdir(), 'viz-t-'));
  const dir = join(root, dirName);
  mkdirSync(dir);
  const source = join(dir, name);
  writeFileSync(source, code);
  return { source, root };
}

export async function recordCode(code: string, o: Partial<RecordOptions> = {}, name = 'a.c', dirName = 'src') {
  const { source, root } = writeSource(code, name, dirName);
  const built = await buildProgram({ source, outDir: join(root, 'out'), extraFlags: [], sanitize: false });
  if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
  const trace: Trace = await record({ source, binary: built.binary, libviz: await libviz(), recorderDir: resolve('recorder'),
    workDir: join(root, 'work'), args: [], stdin: '', maxSteps: 1000, timeoutMs: 60000, ...o });
  return { trace, source, binary: built.binary };
}

/** 1-based line number of the first line containing `marker`. */
export const lineOf = (code: string, marker: string) => code.split('\n').findIndex(l => l.includes(marker)) + 1;
export const stepsAt = (t: Trace, line: number): Step[] => t.steps.filter(s => s.line === line && s.lineStart);
