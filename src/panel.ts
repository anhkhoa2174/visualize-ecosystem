import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { languageOf } from './build';
import { ui } from './i18n/vi';
import type { FromWebview, MemoryState, ToWebview } from './messages';
import { visualize } from './pipeline';
import { checkToolchain, installCommand } from './toolchain';
import type { Trace } from './trace/types';

const CONSENT = 'cppviz.consented';
const blocked = (trace: Trace) => trace.end.reason === 'deadlock' || trace.end.reason === 'stuck';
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
      vscode.workspace.onDidOpenTextDocument(opened => { if (this.same(opened)) this.doc = opened; }),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (this.same(e.document) && e.contentChanges.length) this.post({ type: 'stale' });
      }),
      vscode.workspace.onDidSaveTextDocument(saved => {
        if (this.same(saved) && !this.saving && vscode.workspace.getConfiguration('cppviz').get('runOnSave')) void this.run();
      }),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (this.same(e.textEditor.document) && e.kind === vscode.TextEditorSelectionChangeKind.Mouse)
          this.post({ type: 'goToLine', line: e.selections[0].active.line + 1 });
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.highlight()),
    );
  }

  static show(ctx: vscode.ExtensionContext, doc: vscode.TextDocument, diagnostics: vscode.DiagnosticCollection): VizPanel {
    const existing = VizPanel.current;
    if (!existing) return (VizPanel.current = new VizPanel(ctx, doc, diagnostics));
    if (!existing.same(doc)) {
      existing.abort?.abort();
      existing.highlight(true);
      existing.post({ type: 'clear' });
      existing.doc = doc;
      existing.line = 0;
      existing.restoreInput();
    } else existing.doc = doc;
    existing.panel.reveal(undefined, true);
    if (existing.ready) void existing.run();
    return existing;
  }

  private same(doc: vscode.TextDocument): boolean {
    return doc.uri.toString() === this.doc.uri.toString();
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
      case 'enableCheck':
        void vscode.workspace.getConfiguration('cppviz').update('recordOnly', false, vscode.ConfigurationTarget.Global)
          .then(() => this.run());
        break;
      case 'stop':
        this.abort?.abort();
        break;
    }
  }

  private highlight(clear = false) {
    for (const editor of vscode.window.visibleTextEditors) {
      if (!this.same(editor.document)) continue;
      const shown = !clear && this.line > 0 && this.line <= editor.document.lineCount;
      const range = shown ? editor.document.lineAt(this.line - 1).range : undefined;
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
      // taken right after saving: an edit made while a dialog is open must still mark the view stale
      const version = doc.version;
      const source = doc.getText().split(/\r?\n/);
      if (!(await this.toolsReady()) || !(await this.consent()) || !current()) return;
      this.post({ type: 'progress', text: ui.running });
      const config = vscode.workspace.getConfiguration('cppviz');
      const recordOnly = config.get('recordOnly', false);
      const stale = () => { if (doc.version !== version) this.post({ type: 'stale' }); };
      let shown = false;
      const result = await visualize({
        source: doc.fileName, args: this.input.args, stdin: this.input.stdin,
        maxSteps: config.get('maxSteps', 1000), timeoutMs: config.get('timeoutSeconds', 60) * 1000,
        extraFlags: config.get('extraCompileFlags', []), recordOnly, signal: abort.signal,
        onTrace: (trace, search) => {
          if (!current()) return;
          shown = true;
          this.lastTrace = trace;
          this.diagnostics.clear();
          this.post({ type: 'load', trace, source, findings: [], memory: recordOnly ? 'off' : blocked(trace) ? 'blocked' : 'checking', search });
          stale();
        },
      }, { extensionDir: this.ctx.extensionPath, cacheDir: this.ctx.globalStorageUri.fsPath });
      if (!current()) return;
      if (!result.ok) {
        this.diagnostics.clear();
        this.report(result.diagnostics);
        const first = result.diagnostics.find(d => d.severity === 'error');
        this.post({ type: 'clear' });
        this.post({ type: 'progress', text: ui.failed(first ? `${first.line}: ${first.message}` : 'gcc') });
        return;
      }
      const memory: MemoryState = result.memoryChecked ? 'checked' : recordOnly ? 'off' : blocked(result.trace) ? 'blocked' : 'incomplete';
      if (shown) this.post({ type: 'findings', findings: result.findings, memory });
      stale();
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
<header class="toolbar">
  <button id="first" title="${ui.first}" aria-label="${ui.first}">⇤</button>
  <button id="back" title="${ui.back}" aria-label="${ui.back}">◀</button>
  <button id="next" title="${ui.next}" aria-label="${ui.next}">▶</button>
  <button id="last" title="${ui.last}" aria-label="${ui.last}">⇥</button>
  <input type="range" id="slider" min="0" max="0" value="0" aria-label="${ui.step}">
  <span id="position"></span>
  <button id="rerun" class="secondary" title="${ui.rerun}" aria-label="${ui.rerun}">⟳</button>
  <button id="stop" class="secondary" title="${ui.stop}" aria-label="${ui.stop}">■</button>
</header>
<div id="timeline"></div>
<details class="inputs"><summary>${ui.inputs}</summary>
  <input type="text" id="args" placeholder="${ui.args}" aria-label="${ui.args}">
  <textarea id="stdin" rows="3" placeholder="${ui.stdin}" aria-label="${ui.stdin}"></textarea>
</details>
<div id="status" role="status"></div>
<div id="banner" hidden><span id="note"></span><button id="enable">${ui.enableCheck}</button></div>
<main id="view"></main>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body></html>`;
  }
}
