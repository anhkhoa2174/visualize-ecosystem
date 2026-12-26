import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

export interface RunResult { code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }
export interface RunOptions { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number; signal?: AbortSignal }

const MAX_OUTPUT = 4 * 1024 * 1024;

/** Forked children leave the process group, but they inherit the environment. */
function sweep(marker: string) {
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry);
    if (!pid || pid === process.pid) continue;
    try {
      if (readFileSync(`/proc/${pid}/environ`, 'utf8').includes(marker)) process.kill(pid, 'SIGKILL');
    } catch { /* not ours, or already gone */ }
  }
}

/** Runs a program in its own process group, so timeouts and cancellation take its children with it. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise(resolve => {
    const marker = `VIZ_RUN=${randomUUID()}`;
    const env = { ...(opts.env ?? process.env), VIZ_RUN: marker.slice(8) };
    const child = spawn(cmd, args, { cwd: opts.cwd, env, detached: true });
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const kill = () => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      sweep(marker);
    };
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs) : undefined;
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });
    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sweep(marker);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code, signal, stdout, stderr, timedOut });
    };
    child.stdout.on('data', d => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    child.stdin.on('error', () => { /* program exited without reading */ });
    child.stdin.end(opts.stdin ?? '');
    child.on('error', e => { stderr += e.message; finish(null, null); });
    child.on('exit', () => setTimeout(() => sweep(marker), 200));
    child.on('close', (code, signal) => finish(code, signal));
  });
}
