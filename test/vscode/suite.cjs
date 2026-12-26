const assert = require('node:assert');
const { execSync } = require('node:child_process');
const { join } = require('node:path');
const vscode = require('vscode');

async function until(what, check, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const count = (panel, entry) => panel.log.filter(e => e === entry).length;
const gdbRunning = () => { try { return execSync('pgrep -f "[r]ecord[.]py .*cppviz-"').toString().trim() !== ''; } catch { return false; } };

exports.run = async function () {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const doc = await vscode.workspace.openTextDocument(join(root, 'a.c'));
  await vscode.window.showTextDocument(doc);
  const api = await vscode.extensions.getExtension('local.cpp-memory-visualizer').activate();

  await vscode.commands.executeCommand('cppviz.visualizeFile');
  const panel = api.panel();
  await until(`first render (log: ${panel.log})`, () => panel.log.includes('in:step'));
  assert.ok(panel.log.includes('in:ready') && panel.log.includes('out:load'));
  console.log('ok - renders a trace');

  const edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, new vscode.Position(0, 0), '#include <stdio.h>\n');
  edit.insert(doc.uri, new vscode.Position(4, 0), '  printf("moi");\n');
  await vscode.workspace.applyEdit(edit);
  await until('stale', () => panel.log.includes('out:stale'));
  console.log('ok - marks the view stale after an edit');

  assert.ok(doc.isDirty);
  await panel.run();
  assert.ok(!doc.isDirty);
  const printed = panel.lastTrace.steps.map(s => s.stdout).join('') + (panel.lastTrace.end.stdout ?? '');
  assert.strictEqual(printed, 'moi');
  console.log('ok - builds the latest content');

  const broken = await vscode.workspace.openTextDocument(join(root, 'broken.c'));
  await vscode.window.showTextDocument(broken, vscode.ViewColumn.One);
  await vscode.commands.executeCommand('cppviz.visualizeFile');
  await until('the old view to be cleared', () => panel.log.filter(e => e === 'out:clear').length >= 2);
  assert.ok(vscode.languages.getDiagnostics(broken.uri).length > 0);
  console.log('ok - clears the view and lists errors for a file that does not compile');

  const loop = await vscode.workspace.openTextDocument(join(root, 'loop.c'));
  await vscode.window.showTextDocument(loop, vscode.ViewColumn.One);
  await vscode.commands.executeCommand('cppviz.visualizeFile');
  await until('gdb to start', gdbRunning);
  api.panel().dispose();
  await until('gdb to exit', () => !gdbRunning(), 10000);
  console.log('ok - closing the panel ends gdb');
};
