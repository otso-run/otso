/**
 * What the chat has cost this calendar month (UTC), and the cap on it. Each answer's tokens
 * are priced with the rates in settings and added to one small document per month in the
 * plugin's state, so the count holds across every app that chats.
 */
import type { BlobStore } from '@otso/core';
import type { ModelUsage } from './model';

export interface Prices { input: number; output: number }

export const monthOf = (at: number) => new Date(at).toISOString().slice(0, 7);

/** The first day of next month, for "resets on ...". */
export function resetsOn(at: number): string {
	const date = new Date(at);
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** US dollars, from prices per million tokens. */
export const costOf = (usage: ModelUsage, prices: Prices) => (usage.input * prices.input + usage.output * prices.output) / 1_000_000;

const key = (at: number) => `chat/spend/${monthOf(at)}.json`;

export async function spent(state: BlobStore, at = Date.now()): Promise<number> {
	const blob = await state.get(key(at));
	if (!blob) return 0;
	try { return Number((JSON.parse(await blob.text()) as { usd?: number }).usd) || 0; } catch { return 0; }
}

/** Adds to the month. A read then a write: two answers finishing at once may undercount by one. */
export async function charge(state: BlobStore, usd: number, at = Date.now()): Promise<number> {
	const total = (await spent(state, at)) + (usd > 0 ? usd : 0);
	if (usd > 0) await state.put(key(at), JSON.stringify({ usd: total, updatedAt: new Date(at).toISOString() }), { contentType: 'application/json' });
	return total;
}
