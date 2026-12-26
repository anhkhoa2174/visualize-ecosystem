import { describe, expect, it } from 'vitest';
import { run } from '../src/process';
import { lineOf, recordCode, stepsAt } from './helpers';

const noLeftover = async (binary: string) => expect((await run('pgrep', ['-f', binary])).stdout).toBe('');

describe('record', () => {
  it('records every line of a loop', async () => {
    const code = 'int main(void){\n  int s = 0;\n  for (int i = 0; i < 3; i++) {\n    s += i; /*BODY*/\n  }\n  return s - 3;\n}\n';
    const { trace } = await recordCode(code);
    expect(stepsAt(trace, lineOf(code, 'BODY'))).toHaveLength(3);
    expect(trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
  });

  it('records nested calls', async () => {
    const code = 'int fact(int n){\n  if (n <= 1) return 1;\n  return n * fact(n - 1);\n}\nint main(void){\n  return fact(3) - 6;\n}\n';
    const { trace } = await recordCode(code);
    const deepest = trace.steps.reduce((a, b) => (b.frames.length > a.frames.length ? b : a));
    expect(deepest.frames.map(f => f.func)).toEqual(['fact', 'fact', 'fact', 'main']);
    expect(new Set(trace.steps.map(s => s.frames.at(-1)!.id)).size).toBe(1);
    expect(new Set(deepest.frames.map(f => f.id)).size).toBe(4);
  });

  it('attaches output to the step that printed it', async () => {
    const code = '#include <stdio.h>\nint main(void){\n  printf("xin chào\\n"); /*P*/\n  return 0; /*R*/\n}\n';
    const { trace } = await recordCode(code);
    const after = trace.steps[trace.steps.findIndex(s => s.line === lineOf(code, '/*P*/')) + 1];
    expect(after.stdout).toBe('xin chào\n');
  });

  it('feeds stdin and reaches EOF', async () => {
    const code = '#include <stdio.h>\nint main(void){\n  int x = 0;\n  int a = scanf("%d", &x);\n  int b = scanf("%d", &x);\n  printf("%d %d %d", a, b, x);\n  return 0;\n}\n';
    const { trace } = await recordCode(code, { stdin: '5\n' });
    expect(trace.steps.map(s => s.stdout).join('') + (trace.end.stdout ?? '')).toBe('1 -1 5');
    expect(trace.end.reason).toBe('exit');
  });

  it('stops at the step limit', async () => {
    const { trace, binary } = await recordCode('int main(void){\n  volatile int i = 0, j = 0;\n  while (1) {\n    i++;\n    j++;\n  }\n}\n', { maxSteps: 50 });
    expect(trace.steps).toHaveLength(50);
    expect(trace.end.reason).toBe('step-limit');
    await noLeftover(binary);
  });

  it('keeps steps after a crash', async () => {
    const code = 'int main(void){\n  int *p = 0;\n  *p = 1; /*BOOM*/\n  return 0;\n}\n';
    const { trace } = await recordCode(code);
    expect(trace.steps.length).toBeGreaterThan(0);
    expect(trace.end).toMatchObject({ reason: 'signal', signal: 'SIGSEGV', line: lineOf(code, 'BOOM') });
  });

  it('times out in a blocking call', async () => {
    const { trace, binary } = await recordCode('#include <unistd.h>\nint main(void){\n  int x = 1;\n  sleep(1000);\n  return x;\n}\n', { timeoutMs: 3000 });
    expect(trace.end.reason).toBe('timeout');
    expect(trace.steps.length).toBeGreaterThan(0);
    await noLeftover(binary);
  });

  it('can be stopped', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 4000);
    const { trace, binary } = await recordCode('int main(void){\n  volatile int x = 1;\n  while (x) {}\n  return 0;\n}\n',
      { signal: stop.signal, maxSteps: 1000000 });
    expect(trace.end.reason).toBe('stopped');
    await noLeftover(binary);
  });

  it('works in a path with spaces and Vietnamese letters', async () => {
    const { trace } = await recordCode('int main(void){\n  return 0;\n}\n', {}, 'con trỏ.c', "Bài tập 1's");
    expect(trace.end.reason).toBe('exit');
    expect(trace.steps.length).toBeGreaterThan(0);
  });

  it('passes arguments unchanged', async () => {
    const code = '#include <stdio.h>\nint main(int c, char **v){\n  for (int i = 1; i < c; i++) printf("[%s]", v[i]);\n  return 0;\n}\n';
    const { trace } = await recordCode(code, { args: ["a b'c", '$HOME'] });
    expect(trace.steps.map(s => s.stdout).join('')).toBe("[a b'c][$HOME]");
  });
});
