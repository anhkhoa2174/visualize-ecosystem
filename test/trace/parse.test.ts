import { describe, expect, it } from 'vitest';
import { parseTrace } from '../../src/trace/parse';

const header = JSON.stringify({ kind: 'header', version: 1, source: 'a.c', language: 'c', args: [], maxSteps: 10 });
const step = JSON.stringify({ kind: 'step', index: 0, thread: 0, line: 3, func: 'main', lineStart: true, frames: [], heap: [], stdout: '' });
const end = JSON.stringify({ kind: 'end', reason: 'exit', exitCode: 0 });

describe('parseTrace', () => {
  it('parses header, steps and end', () => {
    const t = parseTrace([header, step, end, ''].join('\n'));
    expect(t.header.source).toBe('a.c');
    expect(t.steps).toHaveLength(1);
    expect(t.end.reason).toBe('exit');
  });
  it('treats a missing end line as a recorder failure', () => {
    expect(parseTrace(`${header}\n${step}\n`).end).toEqual({ kind: 'end', reason: 'recorder-error' });
  });
  it('ignores a truncated last line', () => {
    const t = parseTrace(`${header}\n${step}\n{"kind":"st`);
    expect(t.steps).toHaveLength(1);
    expect(t.end.reason).toBe('recorder-error');
  });
  it('rejects an unknown version', () => {
    expect(() => parseTrace(header.replace('"version":1', '"version":2'))).toThrow('version 2');
  });
});
