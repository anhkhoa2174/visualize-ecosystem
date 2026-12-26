import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { withPreload } from './preload';
import { run } from './process';

export interface SearchResult {
  outcome: 'deadlock' | 'stuck' | 'none' | 'single-thread';
  schedule: number[];   // replays the run that was found; empty: the default order
  tried: number; unfinished: number; unsupported: boolean;
}
export interface SearchOptions {
  binary: string; libviz: string; workDir: string; source: string;
  args: string[]; stdin: string; signal?: AbortSignal; maxSchedules?: number; budgetMs?: number;
}

const RUN_TIMEOUT_MS = 2000;

/** Runs the program under different thread orders until one of them deadlocks. */
export async function searchSchedules(o: SearchOptions): Promise<SearchResult> {
  const result: SearchResult = { outcome: 'none', schedule: [], tried: 0, unfinished: 0, unsupported: false };
  const symbols = await run('nm', ['-D', o.binary], { signal: o.signal });
  // std::thread reaches pthread_create from inside libstdc++
  if (!/ U (pthread_create|_ZNSt6thread15_M_start_thread)/.test(symbols.stdout)) return { ...result, outcome: 'single-thread' };

  mkdirSync(o.workDir, { recursive: true });
  const resultFile = join(o.workDir, 'schedule.json');
  const deadline = Date.now() + (o.budgetMs ?? 10000);
  const max = o.maxSchedules ?? 50;

  let finished: number[] | null = null;  // an order that ran to its end, if the default one does not
  let defaultEnded = true;
  await withPreload(o.libviz, async libviz => {
    for (let i = 0; i < max && !o.signal?.aborted; i++) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      rmSync(resultFile, { force: true });
      const env: NodeJS.ProcessEnv = { ...process.env, LD_PRELOAD: libviz, VIZ_RESULT: resultFile, VIZ_WATCHDOG: '1' };
      delete env.VIZ_SCHEDULE;
      delete env.VIZ_SEED;
      if (i > 0) env.VIZ_SEED = String(i - 1);  // the default order, then rotation, then fixed random orders
      const r = await run(o.binary, o.args, { cwd: dirname(resolve(o.source)), stdin: o.stdin, env,
        timeoutMs: Math.min(RUN_TIMEOUT_MS, left), signal: o.signal });
      if (o.signal?.aborted) break;
      result.tried++;
      let found: { outcome: string; schedule: number[]; unsupported: boolean } | null = null;
      try { found = JSON.parse(readFileSync(resultFile, 'utf8')); } catch { /* killed or crashed */ }
      if (r.timedOut || found?.outcome === 'no-progress') { result.unfinished++; if (i === 0) defaultEnded = false; }
      else if (found?.outcome === 'done') finished ??= found.schedule;
      if (!found) continue;
      result.unsupported ||= found.unsupported;
      if (found.outcome === 'deadlock' || (found.outcome === 'stuck' && result.outcome === 'none')) {
        result.outcome = found.outcome;
        result.schedule = found.schedule;
        if (found.outcome === 'deadlock') break;
      }
    }
  });
  if (result.outcome === 'none' && !defaultEnded && finished) result.schedule = finished;
  return result;
}
