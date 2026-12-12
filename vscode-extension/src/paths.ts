import { homedir } from 'os';
import { join } from 'path';

export { TRACKER_DIR, DB_PATH } from "../../shared/db.js";
export const CLAUDE_DIR = join(homedir(), '.claude');
export const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects');
export const CLAUDE_SETTINGS_PATH = join(homedir(), '.claude', 'settings.json');
