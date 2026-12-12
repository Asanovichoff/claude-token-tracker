// Types for pricing.js (see that file for documentation).
export interface Rates { input: number; output: number; cacheRead: number }
export interface ModelPricing extends Rates {
  fast?: number;
  longPrompt?: Rates & { over: number };
}
export function pricingFor(model: string | null | undefined): ModelPricing;
export function messageCost(model: string | null | undefined, usage: Record<string, any>): number;
export function estimateCost(
  model: string | null | undefined,
  input: number, output: number, cacheCreate: number, cacheRead: number,
): number;
export interface CostParts { input: number; cacheWrite: number; cacheRead: number; output: number }
export function costParts(
  model: string | null | undefined,
  input: number, output: number, cacheCreate: number, cacheRead: number,
): CostParts;
