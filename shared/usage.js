// Extract billable API usage from Claude Code transcript entries (JSONL lines).
// Shared by the CLI and the VSCode extension so every reader counts the same way.

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { messageCost } from './pricing.js';

/**
 * @typedef {{
 *   id: string | null, model: string | null,
 *   input: number, output: number, cacheCreate: number, cacheRead: number,
 *   cost: number,
 * }} MessageUsage
 */

/**
 * Usage for one transcript entry, or null if it isn't a completed, billable
 * main-thread API response. Claude Code writes several entries per streamed
 * response; only the final one has stop_reason. Callers dedupe by `id`.
 * @param {any} entry  parsed JSONL line
 * @returns {MessageUsage | null}
 */
export function usageFromEntry(entry) {
  if (!entry || entry.isSidechain === true || entry.type !== 'assistant') return null;
  const msg = entry.message;
  if (!msg?.usage || !msg.stop_reason) return null;
  if (msg.model === '<synthetic>') return null;
  const u = msg.usage;
  return {
    id: typeof msg.id === 'string' ? msg.id : null,
    model: typeof msg.model === 'string' ? msg.model : null,
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheCreate: u.cache_creation_input_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cost: messageCost(msg.model, u),
  };
}

/** Running totals over a sequence of transcript entries, deduplicated by message id. */
export class UsageTotals {
  constructor() {
    this.input = 0; this.output = 0; this.cacheCreate = 0; this.cacheRead = 0;
    this.cost = 0; this.messages = 0;
    /** @type {string | null} first model seen */
    this.model = null;
    /** @type {string | null} working directory of the first user entry */
    this.cwd = null;
    /** @type {Set<string>} */
    this.seen = new Set();
  }

  /** @param {any} entry @returns {MessageUsage | null} the usage added, if any */
  add(entry) {
    if (this.cwd === null && entry?.type === 'user' && typeof entry.cwd === 'string') this.cwd = entry.cwd;
    const u = usageFromEntry(entry);
    if (!u) return null;
    if (u.id) {
      if (this.seen.has(u.id)) return null;
      this.seen.add(u.id);
    }
    this.model ??= u.model;
    this.input += u.input; this.output += u.output;
    this.cacheCreate += u.cacheCreate; this.cacheRead += u.cacheRead;
    this.cost += u.cost; this.messages++;
    return u;
  }
}

/**
 * Read a transcript, counting lines the way the Stop hook does (every line,
 * blank or not), and total the usage of lines startLine+1 … endLine.
 * @param {string} filePath
 * @param {number} [startLine]  lines already processed
 * @param {number} [endLine]    stop after this line (default: end of file)
 * @returns {Promise<{ totals: UsageTotals, totalLines: number }>}
 */
export function readTranscriptUsage(filePath, startLine = 0, endLine = Infinity) {
  return new Promise((resolve, reject) => {
    const totals = new UsageTotals();
    const stream = createReadStream(filePath, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    let lineNum = 0;
    rl.on('line', (line) => {
      lineNum++;
      if (lineNum <= startLine || lineNum > endLine || !line.trim()) return;
      try { totals.add(JSON.parse(line)); } catch { /* malformed line */ }
    });
    rl.on('close', () => resolve({ totals, totalLines: lineNum }));
    rl.on('error', reject);
    stream.on('error', reject);
  });
}
