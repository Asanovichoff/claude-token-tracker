// Claude API pricing, shared by the CLI (src/) and the VSCode extension
// (vscode-extension/, bundled by esbuild). Plain ESM so both can import it.
//
// Source: https://platform.claude.com/docs/en/about-claude/pricing
// (checked 2026-12-12). Prices are USD per million tokens, first-party API.
//
// Costs are API-equivalent estimates: on a Claude subscription you don't pay
// per token, but this is what the same usage would cost on the API.

/**
 * @typedef {{ input: number, output: number, cacheRead: number }} Rates
 * @typedef {Rates & {
 *   fast?: number,                                   // fast-mode price multiplier
 *   longPrompt?: { over: number } & Rates,           // higher rates above a prompt size
 * }} ModelPricing
 */

/** @type {Record<string, ModelPricing>} keyed by "<family>-<major>.<minor>" */
const PRICING = {
  'fable-5.2':  { input: 8,    output: 40,   cacheRead: 0.20, fast: 2 },
  'mythos-5.2': { input: 8,    output: 40,   cacheRead: 0.20, fast: 2 },
  'fable-5.1':  { input: 10,   output: 50,   cacheRead: 0.25 },
  'mythos-5.1': { input: 10,   output: 50,   cacheRead: 0.25 },
  'fable-5.0':  { input: 10,   output: 50,   cacheRead: 1.00 },
  'mythos-5.0': { input: 10,   output: 50,   cacheRead: 1.00 },

  'opus-5.5':   { input: 4,    output: 20,   cacheRead: 0.20, fast: 2 },
  'opus-5.0':   { input: 5,    output: 25,   cacheRead: 0.50, fast: 2 },
  'opus-4.8':   { input: 5,    output: 25,   cacheRead: 0.50 },
  'opus-4.7':   { input: 5,    output: 25,   cacheRead: 0.50 },
  'opus-4.6':   { input: 5,    output: 25,   cacheRead: 0.50 },
  'opus-4.5':   { input: 5,    output: 25,   cacheRead: 0.50 },
  'opus-4.1':   { input: 15,   output: 75,   cacheRead: 1.50 },
  'opus-4.0':   { input: 15,   output: 75,   cacheRead: 1.50 },
  'opus-3.0':   { input: 15,   output: 75,   cacheRead: 1.50 },

  'sonnet-5.5': { input: 2,    output: 10,   cacheRead: 0.10 },
  'sonnet-5.0': { input: 2,    output: 10,   cacheRead: 0.20 },
  'sonnet-4.6': { input: 3,    output: 15,   cacheRead: 0.30 },
  'sonnet-4.5': { input: 3,    output: 15,   cacheRead: 0.30 },
  'sonnet-4.0': { input: 3,    output: 15,   cacheRead: 0.30 },
  'sonnet-3.7': { input: 3,    output: 15,   cacheRead: 0.30 },
  'sonnet-3.5': { input: 3,    output: 15,   cacheRead: 0.30 },

  'haiku-5.5':  { input: 0.10, output: 0.50, cacheRead: 0.01,
                  longPrompt: { over: 100_000, input: 0.50, output: 2.50, cacheRead: 0.05 } },
  'haiku-4.5':  { input: 1,    output: 5,    cacheRead: 0.10 },
  'haiku-3.5':  { input: 0.80, output: 4,    cacheRead: 0.08 },
  'haiku-3.0':  { input: 0.25, output: 1.25, cacheRead: 0.03 },
};

// Cache writes are priced relative to base input, on every model.
const CACHE_WRITE_5M = 1.25;
const CACHE_WRITE_1H = 2;
// inference_geo: "us" (Claude 4.6+) bills every token category at 1.1x.
const US_GEO = 1.1;
// Used when the model can't be identified at all.
const FALLBACK_KEY = 'sonnet-5.5';

/**
 * Parse a model id into "<family>-<major>.<minor>". Handles current ids
 * (claude-opus-5-5, claude-sonnet-4-5-20250929), Claude 3 ids
 * (claude-3-5-haiku-20241022, claude-3-opus-20240229) and platform prefixes
 * or suffixes (us.anthropic.…, …@20250514, …-v1:0).
 * @param {string} model
 * @returns {{ family: string, major: number, minor: number } | null}
 */
function parseModel(model) {
  const m = model.toLowerCase();
  // Claude 3 style first: "claude-3-5-haiku-20241022" would otherwise match
  // the newer pattern with the date as the version.
  let r = /claude-(\d)(?:-(\d))?-(opus|sonnet|haiku)/.exec(m);
  if (r) return { family: r[3], major: +r[1], minor: r[2] ? +r[2] : 0 };
  r = /(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?!\d)(?:-(\d)(?!\d))?/.exec(m);
  if (r) return { family: r[1], major: +r[2], minor: r[3] ? +r[3] : 0 };
  const fam = /(opus|sonnet|haiku|fable|mythos)/.exec(m);
  return fam ? { family: fam[1], major: Infinity, minor: 0 } : null;
}

/**
 * Pricing for a model id. Unknown versions of a known family use the newest
 * known version at or below it (or the newest overall, for newer models).
 * @param {string | null | undefined} model
 * @returns {ModelPricing}
 */
export function pricingFor(model) {
  const p = model ? parseModel(model) : null;
  if (!p) return PRICING[FALLBACK_KEY];
  const exact = PRICING[`${p.family}-${p.major}.${p.minor}`];
  if (exact) return exact;
  const want = p.major + p.minor / 10;
  const candidates = Object.keys(PRICING)
    .filter(k => k.startsWith(p.family + '-'))
    .map(k => ({ k, v: parseFloat(k.slice(p.family.length + 1)) }))
    .sort((a, b) => b.v - a.v);
  const pick = candidates.find(c => c.v <= want) ?? candidates[0];
  return pick ? PRICING[pick.k] : PRICING[FALLBACK_KEY];
}

/**
 * Cost in USD of one API response, from its `usage` object as recorded in a
 * Claude Code transcript. Accounts for the 5-minute vs 1-hour cache-write
 * split, Haiku 5.5's long-prompt rates, fast mode and US-only inference.
 * @param {string | null | undefined} model
 * @param {Record<string, any>} usage
 * @returns {number}
 */
export function messageCost(model, usage) {
  const pricing = pricingFor(model);
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;

  // Split cache writes by TTL when the breakdown is present; the API default
  // TTL is 5 minutes, so attribute anything unaccounted for to that.
  const write1h = Math.min(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, cacheWrite);

  // Haiku 5.5: the whole request is billed at higher rates when its prompt
  // (input + cache reads + cache writes) is over the threshold.
  const promptTokens = input + cacheRead + cacheWrite;
  const rates = pricing.longPrompt && promptTokens > pricing.longPrompt.over ? pricing.longPrompt : pricing;

  let usd = costAt(rates, input, usage.output_tokens ?? 0, cacheWrite - write1h, write1h, cacheRead);
  if (usage.speed === 'fast' && pricing.fast) usd *= pricing.fast;
  if (usage.inference_geo === 'us') usd *= US_GEO;
  return usd;
}

/**
 * Estimate from aggregate token counts, for sessions recorded before per-message
 * costs were stored and whose transcript is gone. Assumes Claude Code's 1-hour
 * cache writes, standard speed and (for Haiku 5.5) prompts under the
 * long-prompt threshold, since per-request sizes are unknown.
 * @param {string | null | undefined} model
 * @param {number} input @param {number} output
 * @param {number} cacheCreate @param {number} cacheRead
 * @returns {number}
 */
export function estimateCost(model, input, output, cacheCreate, cacheRead) {
  return costAt(pricingFor(model), input ?? 0, output ?? 0, 0, cacheCreate ?? 0, cacheRead ?? 0);
}

/**
 * What each kind of token costs at list rates, in USD, for showing where the
 * money goes. Assumes 1-hour cache writes, like estimateCost.
 * @returns {{input: number, cacheWrite: number, cacheRead: number, output: number}}
 */
export function costParts(model, input, output, cacheCreate, cacheRead) {
  const r = pricingFor(model);
  return {
    input: (input ?? 0) * r.input / 1_000_000,
    cacheWrite: (cacheCreate ?? 0) * r.input * CACHE_WRITE_1H / 1_000_000,
    cacheRead: (cacheRead ?? 0) * r.cacheRead / 1_000_000,
    output: (output ?? 0) * r.output / 1_000_000,
  };
}

/**
 * @param {Rates} rates
 * @param {number} input @param {number} output
 * @param {number} write5m @param {number} write1h @param {number} cacheRead
 */
function costAt(rates, input, output, write5m, write1h, cacheRead) {
  return (
    input * rates.input +
    write5m * rates.input * CACHE_WRITE_5M +
    write1h * rates.input * CACHE_WRITE_1H +
    cacheRead * rates.cacheRead +
    output * rates.output
  ) / 1_000_000;
}
