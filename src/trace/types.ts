export interface Trace { header: Header; steps: Step[]; end: End }
export interface Header { kind: 'header'; version: 1; source: string; language: 'c' | 'cpp'; args: string[]; maxSteps: number }
export interface Step {
  kind: 'step'; index: number; thread: number; line: number; func: string;
  lineStart: boolean;          // pc ở đầu dòng; dùng để đếm số lần chạy dòng
  frames: Frame[];             // [0] là frame trong cùng
  heap: HeapBlock[]; stdout: string;   // stdout: phần mới kể từ bước trước
  threads?: ThreadState[]; locks?: LockState[];   // chỉ khi có nhiều thread, hoặc lúc bị kẹt
}
export interface LockState { id: string; name: string; owner: number | null }
export interface ThreadState {
  id: number; state: 'running' | 'ready' | 'mutex' | 'cond' | 'join' | 'other' | 'done';
  waitsOn?: string; joins?: number; holds: string[]; frames: Frame[];
}
export interface Frame { id: string; func: string; line: number; vars: Variable[] }
export interface Variable { name: string; type: string; addr: string | null; state: 'ok' | 'uninitialized' | 'unreadable'; value: Value | null }
export type PointerStatus = 'null' | 'valid' | 'freed' | 'dead-frame' | 'unknown';
export type Value =
  | { kind: 'scalar'; text: string }
  | { kind: 'pointer'; addr: string; status: PointerStatus; blockId?: number; base?: string; offset?: number; text?: string }
  | { kind: 'struct'; fields: Variable[] }
  | { kind: 'array'; items: Value[]; total: number }
  | { kind: 'sync'; sync: 'mutex' | 'cond' | 'thread'; owner: number | null }   // thay cho ruột của mutex, pthread_t…
  | { kind: 'raw'; text: string };
export interface HeapBlock { id: number; addr: string; size: number; state: 'live' | 'freed'; allocLine: number; freeLine?: number; type?: string; value: Value | null }
export type EndReason = 'exit' | 'signal' | 'double-free' | 'step-limit' | 'timeout' | 'stopped' | 'deadlock' | 'stuck' | 'recorder-error';
export interface End { kind: 'end'; reason: EndReason; exitCode?: number; signal?: string; line?: number; stdout?: string; truncated?: boolean }
