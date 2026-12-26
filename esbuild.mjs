import { copyFileSync } from 'node:fs';
import { build } from 'esbuild';
await build({ entryPoints: ['src/extension.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: 'dist/extension.js', external: ['vscode'] });
await build({ entryPoints: ['webview/main.ts'], bundle: true, format: 'iife', outfile: 'dist/webview.js' });
copyFileSync('webview/style.css', 'dist/style.css');
