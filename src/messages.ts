import type { SearchResult } from './search';
import type { Finding } from './detectors/types';
import type { Trace } from './trace/types';

export type MemoryState = 'checked' | 'checking' | 'off' | 'incomplete' | 'blocked';

export type ToWebview =
  | { type: 'init'; argsText: string; stdin: string }
  | { type: 'load'; trace: Trace; source: string[]; findings: Finding[]; memory: MemoryState; search?: SearchResult }
  | { type: 'findings'; findings: Finding[]; memory: MemoryState }
  | { type: 'clear' }
  | { type: 'goToLine'; line: number }
  | { type: 'stale' }
  | { type: 'progress'; text: string };
export type FromWebview =
  | { type: 'ready' }
  | { type: 'step'; line: number }
  | { type: 'rerun'; args: string[]; argsText: string; stdin: string }
  | { type: 'stop' }
  | { type: 'enableCheck' };
