import * as vscode from 'vscode';
import { ui } from './i18n/vi';
import { VizPanel } from './panel';

export function activate(ctx: vscode.ExtensionContext) {
  const diagnostics = vscode.languages.createDiagnosticCollection('cppviz');
  ctx.subscriptions.push(diagnostics,
    vscode.commands.registerCommand('cppviz.visualizeFile', () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc || !['c', 'cpp'].includes(doc.languageId)) return;
      if (doc.isUntitled) { void vscode.window.showWarningMessage(ui.saveFirst); return; }
      VizPanel.show(ctx, doc, diagnostics);
    }),
    { dispose: () => VizPanel.current?.dispose() },
  );
  return { panel: () => VizPanel.current };
}

export function deactivate() {}
