// Run by the editor after the extension is uninstalled (package.json
// "vscode:uninstall"), as a plain Node script: no `vscode` API available.
// Removes the Stop hook(s) this extension registered in ~/.claude/settings.json.
// Recorded usage in ~/.claude/token-tracker/ is kept.

import { removeAllHooks } from './hookManager';
import pkg from '../package.json';

removeAllHooks(`${pkg.publisher}.${pkg.name}`);
