import { spawn } from 'node:child_process';

export interface RunResult { code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }
export interface RunOptions { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number; signal?: AbortSignal }

const MAX_OUTPUT = 4 * 1024 * 1024;

/** Runs a program in its own process group, so timeouts and cancellation take its children with it. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, detached: true });
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const kill = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs) : undefined;
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });
    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code, signal, stdout, stderr, timedOut });
    };
    child.stdout.on('data', d => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    child.stdin.on('error', () => { /* program exited without reading */ });
    child.stdin.end(opts.stdin ?? '');
    child.on('error', e => { stderr += e.message; finish(null, null); });
    child.on('close', (code, signal) => finish(code, signal));
  });
}
