// Scroll prices: the automatic market median (data/market.json), hand-typed
// defaults from src/prices.json, and edits kept in this browser.

import base from "../prices.json";
import { MARKET_ID, mergePrices, STALE_PREFIX, type MarketFile, type MarketItem, type PriceEntry } from "../engine";

export interface PriceSource { id: string; name: string; url: string; what: string }

const KEY = "mscw-calc.prices.v1";
export const MARKET_SOURCE: PriceSource = {
  id: MARKET_ID,
  name: "maplestory-classic.com",
  url: "https://maplestory-classic.com/market",
  what: "Median sale price, updated daily (automatic)",
};
export const SOURCES: PriceSource[] = [MARKET_SOURCE, ...base.sources];
export const SOURCE_IDS = SOURCES.map((s) => s.id);
/** Hand-typed market sources: set aside when much older than the automatic price. */
export const MANUAL_IDS = ["mesowatch", "niadb"];

type PriceMap = Record<string, PriceEntry>;

let market: MarketFile | null = null;

function readEdits(): PriceMap {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PriceMap) : {};
  } catch { return {}; }
}

function load(): PriceMap {
  return mergePrices(structuredClone(base.prices) as PriceMap, market, readEdits(), MANUAL_IDS);
}

let prices: PriceMap = load();
const listeners: Array<() => void> = [];

export function getPrices(): PriceMap { return prices; }
export function onPricesChange(fn: () => void): void { listeners.push(fn); }
export function getMarket(): MarketFile | null { return market; }
export function marketItem(id: number): MarketItem | undefined { return market?.items[String(id)]; }

globalThis.addEventListener?.("storage", (e) => { // edited in another browser tab
  if ((e as StorageEvent).key !== KEY) return;
  prices = load();
  listeners.forEach((f) => f());
});

/** Called once data/market.json has loaded (or failed: null). */
export function setMarket(m: MarketFile | null): void {
  market = m && typeof m.updatedAt === "string" && m.items ? m : null;
  prices = load();
  listeners.forEach((f) => f());
}

/** A hand-typed value that no longer counts because it is too old. */
export function staleValue(entry: PriceEntry | undefined, src: string): number | null {
  const v = entry?.[STALE_PREFIX + src];
  return typeof v === "number" ? v : null;
}

export function setPrice(scrollId: number, source: string, value: number | null): void {
  const id = String(scrollId);
  const date = new Date().toLocaleDateString("sv-SE");
  try {
    const edits = readEdits();
    edits[id] = { ...(edits[id] ?? {}), [source]: value, [`${source}_date`]: date, date };
    localStorage.setItem(KEY, JSON.stringify(edits));
  } catch { /* storage unavailable */ }
  prices = load();
  listeners.forEach((f) => f());
}

export function resetPrices(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  prices = load();
  listeners.forEach((f) => f());
}

/** The hand-typed price file (defaults + this browser's edits), ready to paste into src/prices.json. */
export function exportPrices(): string {
  const merged = mergePrices(structuredClone(base.prices) as PriceMap, null, readEdits(), []);
  for (const e of Object.values(merged)) delete e[MARKET_ID];
  return JSON.stringify({ ...base, prices: merged }, null, 2);
}
