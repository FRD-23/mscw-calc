// Free Market scroll prices from maplestory-classic.com's public market.json.
//
// One GET per run. The page points developers to this file; its terms ask only
// that the site is not scraped "at a rate that affects other readers" and that
// it is credited with a link. The site shows both, see src/ui/sources.ts.
//
// Output: public/data/market.json, scrolls only, keyed by our scroll id.
// If the download or a check fails, the previous file is kept. The script then
// ends with an error only when someone should look: the file arrived but does
// not look right, or the prices in use are more than three days old.
//
// Usage: node scripts/sync-market.mjs            (download)
//        MARKET_FILE=/path/market.json node ...   (use a local copy)

import { readFile, writeFile, appendFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acceptAnything, priceProblems } from "./check-data.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "data", "market.json");
const SCROLLS = path.join(ROOT, "public", "data", "scrolls.json");
const REPORT = path.join(ROOT, "data", "sync-report.md");
export const SOURCE_URL = "https://maplestory-classic.com/market.json";
export const PAGE_URL = "https://maplestory-classic.com/market";
const USER_AGENT = "mscw-calc-sync/0.1 (personal, non-commercial; about once a day; credits maplestory-classic.com)";
const MIN_MATCHED = 30; // fewer matches than this means the format or the names changed
const MAX_AGE_DAYS = 3;

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** Median of the daily medians in the 7 days that end `daysBack` days before the last entry. */
function weekMedian(h, daysBack) {
  if (!Array.isArray(h) || !h.length) return null;
  const last = Date.parse(h[h.length - 1][0]);
  const to = last - daysBack * 86400000;
  const from = to - 6 * 86400000;
  const xs = h.filter((r) => { const t = Date.parse(r[0]); return t >= from && t <= to && num(r[1]) !== null; }).map((r) => r[1]).sort((a, b) => a - b);
  if (!xs.length) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}

/**
 * Keep the scroll rows of market.json and key them by our scroll id.
 * Names come from the same client data (OSMS) on both sides. Where a name has
 * two ids, the account-shared NPC copy cannot be traded, so the tradable id wins.
 */
export function extractScrollPrices(raw, scrolls) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items) || typeof raw.updatedAt !== "string") {
    throw new Error("market.json: unexpected format (no items or updatedAt)");
  }
  const byName = new Map();
  for (const s of scrolls) {
    if (s.accountShared) continue;
    if (!byName.has(s.name)) byName.set(s.name, s.id);
  }
  const items = {};
  const unmatched = [];
  for (const it of raw.items) {
    if (it?.k !== "Scrolls" || typeof it.n !== "string") continue;
    const id = byName.get(it.n);
    const p = num(it.p);
    if (id === undefined) { unmatched.push(it.n); continue; }
    if (p === null || p <= 0) continue;
    items[id] = {
      p: Math.round(p),
      p25: num(it.p25) !== null ? Math.round(it.p25) : null,
      p75: num(it.p75) !== null ? Math.round(it.p75) : null,
      sold: num(it.sold) ?? 0,
      asks: num(it.asks) ?? 0,
      sellers: num(it.sellers) ?? 0,
      last: typeof it.last === "string" ? it.last : null,
      wk: weekMedian(it.h, 7), // median of the week before, for the trend
    };
  }
  return {
    source: "maplestory-classic.com",
    url: PAGE_URL,
    updatedAt: raw.updatedAt,
    lowDataBelow: num(raw.lowDataBelow) ?? 5,
    items,
    unmatched: unmatched.length,
  };
}

async function download() {
  if (process.env.MARKET_FILE) return JSON.parse(await readFile(process.env.MARKET_FILE, "utf8"));
  const res = await fetch(SOURCE_URL, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function report(line) {
  console.log(line);
  try { await appendFile(REPORT, `\n${line}\n`); } catch { /* no report file */ }
}

const REFRESH_HOURS = 23; // the source writes a new file once a day
const ageHours = (file) => (Date.now() - Date.parse(file.updatedAt)) / 3600000;
const tooOld = (file) => !file || Date.now() - Date.parse(file.updatedAt) > MAX_AGE_DAYS * 86400000;

async function main() {
  let prev = null;
  try { prev = JSON.parse(await readFile(OUT, "utf8")); } catch { /* first run */ }
  if (prev && !process.env.MARKET_FILE && ageHours(prev) < REFRESH_HOURS) {
    await report(`- Market prices: still the newest (maplestory-classic.com ${prev.updatedAt}), nothing requested.`);
    return;
  }
  let arrived = false;
  try {
    const scrolls = JSON.parse(await readFile(SCROLLS, "utf8"));
    const raw = await download();
    arrived = true;
    const out = extractScrollPrices(raw, scrolls);
    const n = Object.keys(out.items).length;
    if (n < MIN_MATCHED) throw new Error(`only ${n} scrolls matched by name`);
    if (prev && prev.updatedAt === out.updatedAt) {
      await report(`- Market prices: unchanged (maplestory-classic.com ${out.updatedAt}).`);
      if (tooOld(prev)) process.exitCode = 1;
      return;
    }
    const problems = priceProblems(out, prev);
    if (problems.length && !acceptAnything()) throw new Error(`the new prices do not look right: ${problems.join("; ")}`);
    const tmp = `${OUT}.tmp`;
    await writeFile(tmp, JSON.stringify({ ...out, fetchedAt: new Date().toISOString() }));
    await rename(tmp, OUT);
    await report(`- Market prices: ${n} scrolls from maplestory-classic.com (${out.updatedAt}); ${out.unmatched} non-damage scrolls skipped.`);
  } catch (e) {
    await report(`- ⚠️ Market prices not updated (${e.message}). Kept ${prev ? `the copy from ${prev.updatedAt}` : "no copy"}.`);
    if (arrived || tooOld(prev)) process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
