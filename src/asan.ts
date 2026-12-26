import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { run } from './process';

export type AsanKind = 'use-after-free' | 'heap-overflow' | 'stack-overflow-write' | 'global-overflow' | 'stack-use-after-return' | 'double-free' | 'other';
/** offsetText is "after:<bytes>:<size>" or "before:<bytes>:<size>"; the wording lives in i18n. */
export interface AsanReport { name: string; kind: AsanKind; access: 'read' | 'write' | null; line: number; occurrence: number | null; allocLine: number | null; freeLine: number | null; variable: string | null; offsetText: string | null }
export interface LeakReport { leaks: { bytes: number; count: number; allocLine: number }[] }
export interface MemoryCheck { error: AsanReport | null; leaks: LeakReport | null; completed: boolean }

const KINDS: [RegExp, AsanKind][] = [
  [/^heap-use-after-free/, 'use-after-free'],
  [/^heap-buffer-overflow/, 'heap-overflow'],
  [/^stack-buffer-(over|under)flow|^dynamic-stack-buffer/, 'stack-overflow-write'],
  [/^global-buffer-overflow/, 'global-overflow'],
  [/^stack-use-after-return/, 'stack-use-after-return'],
  [/^attempting double-free/, 'double-free'],
];

export function parseAsan(stderr: string, source: string): { error: AsanReport | null; leaks: LeakReport | null } {
  const name = basename(source);
  const frameLine = (text: string): number | null => {
    const m = /^\s+#\d+ 0x[0-9a-f]+ in .*? (\/.*?):(\d+)(?::\d+)?$/.exec(text);
    return m && basename(m[1]) === name ? Number(m[2]) : null;
  };

  let error: AsanReport | null = null;
  const start = /ERROR: AddressSanitizer: (.*)/.exec(stderr);
  if (start) {
    error = { name: start[1].replace(/ (on|in|at) .*|[:(].*/, '').trim(), kind: KINDS.find(([re]) => re.test(start[1]))?.[1] ?? 'other', access: null, line: 0, occurrence: null,
      allocLine: null, freeLine: null, variable: null, offsetText: null };
    let section: 'access' | 'freed' | 'allocated' | 'other' = 'access';
    for (const text of stderr.slice(start.index).split('\n')) {
      if (/^freed by thread/.test(text)) section = 'freed';
      else if (/^(previously )?allocated by thread/.test(text)) section = 'allocated';
      else if (/^(SUMMARY|Shadow bytes|Thread T)/.test(text)) section = 'other';
      const access = /^(READ|WRITE) of size/.exec(text);
      if (access) error.access = access[1] === 'READ' ? 'read' : 'write';
      const line = frameLine(text);
      if (line !== null) {
        if (section === 'access' && !error.line) error.line = line;
        if (section === 'freed' && error.freeLine === null) error.freeLine = line;
        if (section === 'allocated' && error.allocLine === null) error.allocLine = line;
      }
      const region = /is located (\d+) bytes (after|before|to the right of|to the left of) (\d+)-byte region/.exec(text);
      if (region) error.offsetText = `${/after|right/.test(region[2]) ? 'after' : 'before'}:${region[1]}:${region[3]}`;
      const local = /'([^']+)'.*<== Memory access at offset \d+ .*this variable/.exec(text);
      const global = /(?:after|before|right of|left of) global variable '([^']+)'/.exec(text);
      if (local || global) error.variable = (local ?? global)![1];
    }
    if (!error.line) error.kind = 'other';
  }

  const leaks: LeakReport['leaks'] = [];
  const blocks = stderr.split(/^(?=(?:Direct|Indirect) leak of )/m);
  for (const block of blocks) {
    const head = /^(?:Direct|Indirect) leak of (\d+) byte\(s\) in (\d+) object/.exec(block);
    if (!head) continue;
    const allocLine = block.split('\n').map(frameLine).find(l => l !== null);
    if (allocLine) leaks.push({ bytes: Number(head[1]), count: Number(head[2]), allocLine });
  }
  return { error, leaks: leaks.length ? { leaks } : null };
}

export interface CheckOptions {
  source: string; binary: string; recorderDir: string; workDir: string;
  args: string[]; stdin: string; timeoutMs: number; signal?: AbortSignal;
}

export async function checkMemory(o: CheckOptions): Promise<MemoryCheck> {
  mkdirSync(o.workDir, { recursive: true });
  const source = resolve(o.source);
  const cwd = dirname(source);
  const options = (leaks: 0 | 1) => `detect_leaks=${leaks}:detect_stack_use_after_return=1`;
  const r = await run(o.binary, o.args, { cwd, stdin: o.stdin, timeoutMs: o.timeoutMs, signal: o.signal,
    env: { ...process.env, ASAN_OPTIONS: options(1) } });
  if (r.timedOut || o.signal?.aborted) return { error: null, leaks: null, completed: false };

  const found = parseAsan(r.stderr, source);
  if (found.error?.line) {
    const stdinFile = join(o.workDir, 'asan-stdin');
    const resultFile = join(o.workDir, 'asan-hits.json');
    const configFile = join(o.workDir, 'asan-config.json');
    rmSync(resultFile, { force: true });
    writeFileSync(stdinFile, o.stdin);
    writeFileSync(configFile, JSON.stringify({ source, line: found.error.line, args: o.args, stdinFile,
      outFile: join(o.workDir, 'asan-out'), resultFile }));
    await run('gdb', ['-nx', '-q', '-batch', '-x', join(o.recorderDir, 'asan_hits.py'), o.binary], {
      cwd, timeoutMs: o.timeoutMs, signal: o.signal,
      env: { ...process.env, VIZ_CONFIG: configFile, SHELL: '/bin/sh', ASAN_OPTIONS: options(0) },
    });
    try {
      const { hits } = JSON.parse(readFileSync(resultFile, 'utf8'));
      if (hits > 0) found.error.occurrence = hits;
    } catch { /* occurrence stays unknown */ }
  }
  return { ...found, completed: true };
}
