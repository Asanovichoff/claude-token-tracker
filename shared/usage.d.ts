// Types for usage.js (see that file for documentation).
export interface MessageUsage {
  id: string | null; model: string | null;
  input: number; output: number; cacheCreate: number; cacheRead: number;
  cost: number;
}
export function usageFromEntry(entry: unknown): MessageUsage | null;
export class UsageTotals {
  input: number; output: number; cacheCreate: number; cacheRead: number;
  cost: number; messages: number;
  model: string | null;
  cwd: string | null;
  add(entry: unknown): MessageUsage | null;
}
export function readTranscriptUsage(
  filePath: string, startLine?: number, endLine?: number,
): Promise<{ totals: UsageTotals; totalLines: number }>;
