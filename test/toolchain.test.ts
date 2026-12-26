import { describe, expect, it } from 'vitest';
import { checkToolchain, installCommand } from '../src/toolchain';
import type { RunResult } from '../src/process';

const ok = (stdout: string): RunResult => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false });
const missing: RunResult = { code: null, signal: null, stdout: '', stderr: 'ENOENT', timedOut: false };
const fake = (table: Record<string, RunResult>) => async (cmd: string) => table[cmd] ?? missing;
const gdbOk = ok('ok\n');

describe('checkToolchain', () => {
  it('reports an old gcc', async () => {
    expect(await checkToolchain('c', fake({ gcc: ok('11\n'), gdb: gdbOk }))).toEqual(['old-gcc']);
  });
  it('reports missing tools', async () => {
    expect(await checkToolchain('cpp', fake({ gcc: ok('14\n') }))).toEqual(['missing-g++', 'missing-gdb']);
  });
  it('reports gdb without python', async () => {
    const noPy: RunResult = { code: 1, signal: null, stdout: '', stderr: 'Python scripting is not supported', timedOut: false };
    expect(await checkToolchain('c', fake({ gcc: ok('14\n'), gdb: noPy }))).toEqual(['gdb-no-python']);
  });
  it('accepts a complete toolchain', async () => {
    expect(await checkToolchain('c', fake({ gcc: ok('14.2.0\n'), gdb: gdbOk }))).toEqual([]);
  });
});

describe('installCommand', () => {
  it('uses apt on Debian', () => {
    expect(installCommand(['missing-gdb'], 'ID=debian\n')).toBe('sudo apt install -y gdb');
  });
  it('uses dnf on Fedora', () => {
    expect(installCommand(['missing-gcc', 'missing-gdb'], 'ID=fedora\n')).toBe('sudo dnf install -y gcc gdb');
  });
  it('returns null for an unknown distro', () => {
    expect(installCommand(['missing-gdb'], 'ID=something\n')).toBeNull();
  });
});
