// Stop hook — runs as a plain Node.js subprocess (NOT inside Electron/VSCode),
// bundled by esbuild into dist/hook.js. The logic is shared with the CLI:
// shared/stop-hook.js. Uses node:sqlite (Node 22.5+).
import { runStopHook } from '../../shared/stop-hook.js';

runStopHook().catch(() => {}).finally(() => process.exit(0));
