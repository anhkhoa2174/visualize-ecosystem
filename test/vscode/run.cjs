const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { runTests } = require('@vscode/test-electron');

const workspace = mkdtempSync(join(tmpdir(), 'viz-vscode-'));
writeFileSync(join(workspace, 'a.c'), '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  *p = 1;\n  free(p);\n  return 0;\n}\n');
writeFileSync(join(workspace, 'loop.c'), 'int main(void){\n  volatile int x = 1;\n  while (x) {}\n  return 0;\n}\n');

writeFileSync(join(workspace, 'broken.c'), 'int main(void){ return nope; }\n');

runTests({
  extensionDevelopmentPath: resolve(__dirname, '../..'),
  extensionTestsPath: resolve(__dirname, 'suite.cjs'),
  launchArgs: [workspace, '--disable-workspace-trust', '--disable-extensions'],
}).catch(e => { console.error(e.message); process.exit(1); });
