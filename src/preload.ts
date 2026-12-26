import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** LD_PRELOAD splits on spaces and colons: such a path is copied somewhere plain while `use` runs. */
export async function withPreload<T>(libviz: string, use: (path: string) => Promise<T>): Promise<T> {
  if (!/[\s:]/.test(libviz)) return use(libviz);
  const dir = mkdtempSync('/tmp/cppviz-lib-');
  try {
    const copy = join(dir, 'libviz.so');
    copyFileSync(libviz, copy);
    return await use(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
