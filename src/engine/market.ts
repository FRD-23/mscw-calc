// Automatic Free Market prices (public/data/market.json, made by scripts/sync-market.mjs)
// and how they combine with the hand-typed prices.

import type { PriceEntry } from "./scrolls";

export interface MarketItem {
  p: number; // median of recent sales
  p25: number | null; // middle half of sales
  p75: number | null;
  sold: number; // sales seen since launch
  asks: number; // listings now
  sellers: number;
  last: string | null; // last sale seen (ISO)
  wk: number | null; // median of the week before, for the trend
}

export interface MarketFile {
  source: string;
  url: string;
  updatedAt: string;
  fetchedAt?: string;
  lowDataBelow: number;
  items: Record<string, MarketItem>;
}

/** Price source id of the automatic market price. */
export const MARKET_ID = "mcc";
/** Hand-typed prices older than this, counted from the market file's date, stop counting. */
export const STALE_DAYS = 7;
/** Prefix for a hand-typed value that was set aside as too old (kept for display). */
export const STALE_PREFIX = "stale:";

const DAY = 86_400_000;

/**
 * base prices -> market median as source `mcc` -> the user's own edits (always win)
 * -> hand-typed market sources (`manualIds`) dated more than `staleDays` before the
 * market file are moved to `stale:<id>`, so averages use fresh numbers only.
 * NPC prices are not in `manualIds`: they are fixed and never go stale.
 */
export function mergePrices(
  base: Record<string, PriceEntry>,
  market: MarketFile | null,
  edits: Record<string, PriceEntry>,
  manualIds: string[],
  staleDays = STALE_DAYS,
): Record<string, PriceEntry> {
  const out: Record<string, PriceEntry> = {};
  for (const [id, e] of Object.entries(base)) out[id] = { ...e };
  if (market) {
    for (const [id, m] of Object.entries(market.items)) {
      if (!(m.p > 0)) continue;
      out[id] = { ...(out[id] ?? {}), [MARKET_ID]: m.p };
    }
  }
  for (const [id, e] of Object.entries(edits)) out[id] = { ...(out[id] ?? {}), ...e };
  const marketTime = market ? Date.parse(market.updatedAt) : NaN;
  if (Number.isFinite(marketTime)) {
    for (const e of Object.values(out)) {
      if (typeof e[MARKET_ID] !== "number") continue;
      for (const src of manualIds) {
        if (typeof e[src] !== "number") continue;
        const t = Date.parse(sourceDate(e, src) ?? "");
        if (Number.isFinite(t) && marketTime - t <= staleDays * DAY) continue;
        e[STALE_PREFIX + src] = e[src];
        delete e[src];
      }
    }
  }
  return out;
}

/** When a source's value was typed: `<src>_date` if set, else the entry's `date`. */
export function sourceDate(e: PriceEntry, src: string): string | null {
  const d = e[`${src}_date`] ?? e.date;
  return typeof d === "string" ? d : null;
}

/** Percent change of the median against the week before (null when unknown). */
export function weekTrend(m: MarketItem | undefined): number | null {
  if (!m || !m.wk || m.wk <= 0) return null;
  return ((m.p - m.wk) / m.wk) * 100;
}
