import type { MemoryCheck } from '../asan';
import type { CompilerDiagnostic } from '../build';
import type { Trace } from '../trace/types';

export type FindingId = 'null-deref' | 'dangling' | 'use-after-free' | 'out-of-bounds' | 'double-free' | 'leak' | 'return-local' | 'memory-error' | 'deadlock' | 'self-deadlock' | 'exit-holding-lock';
export interface Finding { id: FindingId; severity: 'error' | 'note'; line: number; step: number | null; blockIds: number[]; variables: string[]; params: Record<string, string | number> }
export interface AnalysisInput { trace: Trace; memory: MemoryCheck | null; diagnostics: CompilerDiagnostic[]; sourceLines: string[] }
export interface Detector { id: string; run(input: AnalysisInput): Finding[] }
