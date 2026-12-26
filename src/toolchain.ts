import { run } from './process';

export type Problem = 'missing-gcc' | 'missing-g++' | 'missing-gdb' | 'old-gcc' | 'gdb-no-python' | 'unsupported-platform';
const MIN_GCC = 12;

export async function checkToolchain(language: 'c' | 'cpp', exec: typeof run = run): Promise<Problem[]> {
  if (process.platform !== 'linux' || process.arch !== 'x64') return ['unsupported-platform'];
  const problems: Problem[] = [];
  const compilers = language === 'cpp' ? ['gcc', 'g++'] as const : ['gcc'] as const;
  for (const compiler of compilers) {
    const r = await exec(compiler, ['-dumpversion'], { timeoutMs: 10000 });
    if (r.code !== 0) problems.push(`missing-${compiler}`);
    else if (parseInt(r.stdout, 10) < MIN_GCC && !problems.includes('old-gcc')) problems.push('old-gcc');
  }
  const gdb = await exec('gdb', ['-nx', '-q', '-batch', '-ex', "python print('ok')"], { timeoutMs: 20000 });
  if (gdb.code === null) problems.push('missing-gdb');
  else if (!gdb.stdout.includes('ok')) problems.push('gdb-no-python');
  return problems;
}

const MANAGERS: Record<string, string> = {
  debian: 'sudo apt install -y', ubuntu: 'sudo apt install -y', fedora: 'sudo dnf install -y', arch: 'sudo pacman -S --needed',
};

export function installCommand(problems: Problem[], osRelease: string): string | null {
  const id = /^ID=["']?([\w-]+)/m.exec(osRelease)?.[1] ?? '';
  const manager = MANAGERS[id];
  const packages = [...new Set(problems.flatMap(p => p.startsWith('missing-') ? [p.slice(8)] : []))];
  return manager && packages.length ? `${manager} ${packages.join(' ')}` : null;
}
