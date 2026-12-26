import type { End, Header, Step, Trace } from './types';

/** Reads a JSONL trace. A cut-off tail is normal: the recorder can be killed mid-write. */
export function parseTrace(jsonl: string): Trace {
  let header: Header | undefined;
  let end: End | undefined;
  const steps: Step[] = [];
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let record: any;
    try { record = JSON.parse(line); } catch { break; }
    if (record.kind === 'header') {
      if (record.version !== 1) throw new Error(`Unsupported trace version ${record.version}`);
      header = record;
    } else if (record.kind === 'step') steps.push(record);
    else if (record.kind === 'end') end = record;
  }
  if (!header) throw new Error('Trace has no header');
  return { header, steps, end: end ?? { kind: 'end', reason: 'recorder-error' } };
}
