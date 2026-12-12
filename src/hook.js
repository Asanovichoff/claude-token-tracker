#!/usr/bin/env node --no-warnings
// Claude Code Stop hook for the CLI install (see install.sh). The logic is
// shared with the VSCode extension: shared/stop-hook.js.
import { runStopHook } from '../shared/stop-hook.js';

runStopHook().catch(() => {}).finally(() => process.exit(0));
