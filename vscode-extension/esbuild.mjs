import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

const baseConfig = {
  bundle: true,
  sourcemap: true,
  minify: !watch,
};

// Extension host — runs inside Electron (VSCode)
const extensionConfig = {
  ...baseConfig,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  // vscode and better-sqlite3 (native .node) must be external
  external: ['vscode', 'better-sqlite3'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
};

// Stop hook — runs as a plain Node subprocess (not Electron)
// Uses node:sqlite built-in — zero npm deps
const hookConfig = {
  ...baseConfig,
  entryPoints: ['src/hook.ts'],
  outfile: 'dist/hook.js',
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node\n// Claude Token Tracker — Stop hook' },
};

// Uninstall step — run by the editor via package.json "vscode:uninstall"
// as a plain Node script after the extension is removed
const uninstallConfig = {
  ...baseConfig,
  entryPoints: ['src/uninstall.ts'],
  outfile: 'dist/uninstall.js',
  format: 'cjs',
  platform: 'node',
  target: 'node20',
};

// Webview — runs in the browser context inside VSCode's webview sandbox
const webviewConfig = {
  ...baseConfig,
  entryPoints: ['webview/main.ts'],
  outfile: 'dist/webview/main.js',
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
};

if (watch) {
  const contexts = await Promise.all(
    [extensionConfig, hookConfig, uninstallConfig, webviewConfig].map(c => esbuild.context(c)));
  await Promise.all(contexts.map(c => c.watch()));
  console.log('Watching for changes...');
} else {
  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(hookConfig),
    esbuild.build(uninstallConfig),
    esbuild.build(webviewConfig),
  ]);
  console.log('Build complete.');
}
