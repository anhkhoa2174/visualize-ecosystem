import type { Finding } from './detectors/types';
import type { Trace } from './trace/types';

export type ToWebview =
  | { type: 'init'; argsText: string; stdin: string }
  | { type: 'load'; trace: Trace; findings: Finding[]; memoryChecked: boolean }
  | { type: 'goToLine'; line: number }
  | { type: 'stale' }
  | { type: 'progress'; text: string };
export type FromWebview =
  | { type: 'ready' }
  | { type: 'step'; line: number }
  | { type: 'rerun'; args: string[]; argsText: string; stdin: string }
  | { type: 'stop' };
