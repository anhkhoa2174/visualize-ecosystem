import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { languageOf } from './build';
import { ui } from './i18n/vi';
import type { FromWebview, ToWebview } from './messages';
import { visualize } from './pipeline';
import { checkToolchain, installCommand } from './toolchain';
import type { Trace } from './trace/types';

const CONSENT = 'cppviz.consented';
const splitKey = (doc: vscode.TextDocument) => `cppviz.input:${doc.uri.toString()}`;

export class VizPanel {
  static current: VizPanel | undefined;
  /** Messages in both directions, for the smoke test. */
  readonly log: string[] = [];
  lastTrace: Trace | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground'),
  });
  private queue: ToWebview[] = [];
  private ready = false;
  private abort: AbortController | undefined;
  private input = { args: [] as string[], argsText: '', stdin: '' };
  private line = 0;
  private saving = false;
  private disposed = false;

  private constructor(private readonly ctx: vscode.ExtensionContext, private doc: vscode.TextDocument,
    private readonly diagnostics: vscode.DiagnosticCollection) {
    this.panel = vscode.window.createWebviewPanel('cppviz', 'Memory View',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'dist')] });
    this.panel.webview.html = this.html();
    this.restoreInput();
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => this.receive(m), null, this.subscriptions);
    this.panel.onDidDispose(() => this.dispose(), null, this.subscriptions);
    this.subscriptions.push(
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document === this.doc && e.contentChanges.length) this.post({ type: 'stale' });
      }),
      vscode.workspace.onDidSaveTextDocument(saved => {
        if (saved === this.doc && !this.saving && vscode.workspace.getConfiguration('cppviz').get('runOnSave')) void this.run();
      }),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor.document === this.doc && e.kind === vscode.TextEditorSelectionChangeKind.Mouse)
          this.post({ type: 'goToLine', line: e.selections[0].active.line + 1 });
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.highlight()),
    );
  }

  static show(ctx: vscode.ExtensionContext, doc: vscode.TextDocument, diagnostics: vscode.DiagnosticCollection): VizPanel {
    const existing = VizPanel.current;
    if (!existing) return (VizPanel.current = new VizPanel(ctx, doc, diagnostics));
    if (existing.doc !== doc) {
      existing.highlight(true);
      existing.doc = doc;
      existing.line = 0;
      existing.restoreInput();
    }
    existing.panel.reveal(undefined, true);
    if (existing.ready) void existing.run();
    return existing;
  }

  private restoreInput() {
    const saved = this.ctx.workspaceState.get<typeof this.input>(splitKey(this.doc));
    this.input = saved ?? { args: [], argsText: '', stdin: '' };
    this.post({ type: 'init', argsText: this.input.argsText, stdin: this.input.stdin });
  }

  private post(message: ToWebview) {
    if (this.disposed) return;
    if (!this.ready) { this.queue.push(message); return; }
    this.log.push(`out:${message.type}`);
    void this.panel.webview.postMessage(message);
  }

  private receive(message: FromWebview) {
    this.log.push(`in:${message.type}`);
    switch (message.type) {
      case 'ready':
        this.ready = true;
        this.queue.splice(0).forEach(m => this.post(m));
        void this.run();
        break;
      case 'step':
        this.line = message.line;
        this.highlight();
        break;
      case 'rerun':
        this.input = { args: message.args, argsText: message.argsText, stdin: message.stdin };
        void this.ctx.workspaceState.update(splitKey(this.doc), this.input);
        void this.run();
        break;
      case 'stop':
        this.abort?.abort();
        break;
    }
  }

  private highlight(clear = false) {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document !== this.doc) continue;
      const shown = !clear && this.line > 0 && this.line <= this.doc.lineCount;
      const range = shown ? this.doc.lineAt(this.line - 1).range : undefined;
      editor.setDecorations(this.decoration, range ? [range] : []);
      if (range) editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
  }

  private async toolsReady(): Promise<boolean> {
    const problems = await checkToolchain(languageOf(this.doc.fileName));
    if (!problems.length) return true;
    let release = '';
    try { release = readFileSync('/etc/os-release', 'utf8'); } catch { /* not Linux */ }
    const command = installCommand(problems, release);
    const message = ui.missingTools(problems.join(', ')) + (command ? ` ${command}` : '');
    this.post({ type: 'progress', text: message });
    void vscode.window.showErrorMessage(message, ...(command ? [ui.copyCommand] : [])).then(choice => {
      if (choice && command) void vscode.env.clipboard.writeText(command);
    });
    return false;
  }

  private async consent(): Promise<boolean> {
    if (this.ctx.extensionMode === vscode.ExtensionMode.Test || this.ctx.globalState.get(CONSENT)) return true;
    const choice = await vscode.window.showWarningMessage(ui.firstRun, { modal: true }, ui.continue, ui.onlyOnce);
    if (!choice) return false;
    if (choice === ui.onlyOnce)
      await vscode.workspace.getConfiguration('cppviz').update('recordOnly', true, vscode.ConfigurationTarget.Global);
    await this.ctx.globalState.update(CONSENT, true);
    return true;
  }

  async run(): Promise<void> {
    this.abort?.abort();
    const abort = (this.abort = new AbortController());
    const doc = this.doc;
    const current = () => !this.disposed && this.abort === abort;
    try {
      if (doc.isUntitled) { this.post({ type: 'progress', text: ui.saveFirst }); return; }
      if (doc.isDirty) {
        this.saving = true;
        try { if (!(await doc.save())) return; } finally { this.saving = false; }
      }
      if (!(await this.toolsReady()) || !(await this.consent()) || !current()) return;
      this.post({ type: 'progress', text: ui.running });
      const version = doc.version;
      const config = vscode.workspace.getConfiguration('cppviz');
      const result = await visualize({
        source: doc.fileName, args: this.input.args, stdin: this.input.stdin,
        maxSteps: config.get('maxSteps', 1000), timeoutMs: config.get('timeoutSeconds', 60) * 1000,
        extraFlags: config.get('extraCompileFlags', []), recordOnly: config.get('recordOnly', false), signal: abort.signal,
      }, { extensionDir: this.ctx.extensionPath, cacheDir: this.ctx.globalStorageUri.fsPath });
      if (!current()) return;
      this.diagnostics.clear();
      if (!result.ok) {
        this.report(result.diagnostics);
        const first = result.diagnostics.find(d => d.severity === 'error');
        this.post({ type: 'progress', text: ui.failed(first ? `${first.line}: ${first.message}` : 'gcc') });
        return;
      }
      this.lastTrace = result.trace;
      this.post({ type: 'load', trace: result.trace, findings: result.findings, memoryChecked: result.memoryChecked });
      if (doc.version !== version) this.post({ type: 'stale' });
    } catch (error) {
      if (current()) this.post({ type: 'progress', text: ui.failed((error as Error).message) });
    }
  }

  private report(found: { file: string; line: number; column: number; severity: string; message: string }[]) {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const d of found) {
      const range = new vscode.Range(d.line - 1, d.column - 1, d.line - 1, d.column);
      const list = byFile.get(d.file) ?? [];
      list.push(new vscode.Diagnostic(range, d.message,
        d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning));
      byFile.set(d.file, list);
    }
    for (const [file, list] of byFile) this.diagnostics.set(vscode.Uri.file(file), list);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort?.abort();
    this.highlight(true);
    this.decoration.dispose();
    this.subscriptions.forEach(s => s.dispose());
    this.panel.dispose();
    if (VizPanel.current === this) VizPanel.current = undefined;
  }

  private html(): string {
    const { webview } = this.panel;
    const asset = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', file));
    const nonce = randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${asset('style.css')}"></head>
<body>
<header>
  <input type="text" id="args" placeholder="${ui.args}" aria-label="${ui.args}">
  <textarea id="stdin" rows="1" placeholder="${ui.stdin}" aria-label="${ui.stdin}"></textarea>
  <button id="rerun">${ui.rerun}</button><button id="stop">${ui.stop}</button>
</header>
<div id="status" role="status"></div>
<main id="view"></main>
<footer><button id="back">${ui.back}</button><span id="position"></span><button id="next">${ui.next}</button>
<input type="range" id="slider" min="0" max="0" value="0" aria-label="${ui.step}"></footer>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body></html>`;
  }
}
