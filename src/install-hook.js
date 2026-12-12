#!/usr/bin/env node
// Safely merges the Stop hook entry into ~/.claude/settings.json.
// Idempotent: running install twice does not duplicate the hook.
// Usage: node src/install-hook.js <settings-path> <hook-command>

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const [, , settingsPath, hookCmd] = process.argv;

if (!settingsPath || !hookCmd) {
  console.error('Usage: node install-hook.js <settings-path> <hook-command>');
  process.exit(1);
}

let settings = {};
if (existsSync(settingsPath)) {
  const text = readFileSync(settingsPath, 'utf8');
  if (text.trim()) {
    try {
      settings = JSON.parse(text);
    } catch (err) {
      // Never overwrite a settings file we can't parse: it would lose the user's settings.
      console.error(`claude-token-tracker: ${settingsPath} is not valid JSON (${err.message}).`);
      console.error('Fix the file, then run ./install.sh again. Nothing was changed.');
      process.exit(1);
    }
  }
}

settings.hooks ??= {};
settings.hooks.Stop ??= [];

// Check if this exact command is already registered (idempotency)
const alreadyInstalled = settings.hooks.Stop.some((entry) =>
  entry?.hooks?.some((h) => h?.command === hookCmd),
);

if (alreadyInstalled) {
  console.log('claude-token-tracker: hook already installed, skipping.');
  process.exit(0);
}

settings.hooks.Stop.push({
  hooks: [{ type: 'command', command: hookCmd, async: true, timeout: 30 }],
});

mkdirSync(dirname(settingsPath), { recursive: true });
// Write via a temp file + rename so a crash can't leave a truncated file
const tmp = `${settingsPath}.${process.pid}.tmp`;
writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
renameSync(tmp, settingsPath);
console.log(`claude-token-tracker: Stop hook registered in ${settingsPath}`);
