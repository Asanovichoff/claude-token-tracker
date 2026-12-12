// Run by the editor after the extension is uninstalled (package.json
// "vscode:uninstall"), as a plain Node script: no `vscode` API available.
// Removes the Stop hook(s) this editor's copy of the extension registered in ~/.claude/settings.json.
// Recorded usage in ~/.claude/token-tracker/ is kept.

import { dirname } from 'path';
import { removeAllHooks } from './hookManager';
import pkg from '../package.json';

// This script is <extensions dir>/<extension>/dist/uninstall.js; only hooks of
// this editor's installation are removed, not another editor's.
removeAllHooks(`${pkg.publisher}.${pkg.name}`, dirname(dirname(__dirname)));
