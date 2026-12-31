import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { extractScrollPrices } from "../scripts/sync-market.mjs";
import { averagePrice, MARKET_ID, mergePrices, STALE_PREFIX, weekTrend, type MarketFile } from "../src/engine";

const scrolls = [
  { id: 2040800, name: "Gloves Attack Scroll: Lesser", accountShared: false },
  { id: 2040816, name: "Gloves Attack Scroll: Lesser", accountShared: true },
  { id: 2040801, name: "Gloves Attack Scroll: Intermediate", accountShared: false },
];

const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}`;
const raw = {
  updatedAt: "2026-12-30T12:00:52+00:00",
  lowDataBelow: 5,
  items: [
    { n: "Gloves Attack Scroll: Lesser", k: "Scrolls", p: 410000, p25: 400000, p75: 415000, sold: 2727, asks: 0, sellers: 45, last: "2026-12-30T11:57:40Z",
      h: Array.from({ length: 16 }, (_, i) => [day(15 + i), i < 9 ? 440000 : 410000, 20]) },
    { n: "Gloves Attack Scroll: Intermediate", k: "Scrolls", p: 2600000, sold: 3, h: [] },
    { n: "Hat Accuracy Scroll: Greater", k: "Scrolls", p: 3999, sold: 100 },
    { n: "Iron Ore", k: "Etc", p: 119, sold: 61878 },
  ],
};

describe("market.json -> scroll prices", () => {
  const out = extractScrollPrices(raw, scrolls);

  it("keys rows by our scroll id and keeps only scrolls we know", () => {
    expect(Object.keys(out.items).sort()).toEqual(["2040800", "2040801"]);
    expect(out.unmatched).toBe(1);
    expect(out.updatedAt).toBe(raw.updatedAt);
  });

  it("gives the price to the tradable id, not the account-shared NPC copy", () => {
    expect(out.items["2040800"].p).toBe(410000);
    expect(out.items["2040816"]).toBeUndefined();
  });

  it("keeps range, sales and the week-before median", () => {
    expect(out.items["2040800"]).toMatchObject({ p25: 400000, p75: 415000, sold: 2727, sellers: 45 });
    expect(out.items["2040800"].wk).toBe(440000);
    expect(weekTrend(out.items["2040800"])).toBeCloseTo(-6.82, 1);
    expect(out.items["2040801"].wk).toBeNull();
  });

  it("refuses a file without items or date", () => {
    expect(() => extractScrollPrices({ items: [] }, scrolls)).toThrow();
    expect(() => extractScrollPrices(null, scrolls)).toThrow();
  });
});

describe("the shipped market snapshot", () => {
  const snap = JSON.parse(readFileSync(new URL("../public/data/market.json", import.meta.url), "utf8")) as MarketFile;
  it("has the damage scrolls with positive prices", () => {
    expect(Object.keys(snap.items).length).toBeGreaterThanOrEqual(30);
    expect(snap.items["2040801"]!.p).toBeGreaterThan(0);
    for (const m of Object.values(snap.items)) expect(m.p).toBeGreaterThan(0);
  });
});

describe("combining automatic and hand-typed prices", () => {
  const market: MarketFile = {
    source: "x", url: "x", updatedAt: "2026-12-30T12:00:00Z", lowDataBelow: 5,
    items: { "1": { p: 100, p25: null, p75: null, sold: 50, asks: 0, sellers: 1, last: null, wk: null },
      "2": { p: 200, p25: null, p75: null, sold: 50, asks: 0, sellers: 1, last: null, wk: null } },
  };
  const base = {
    "1": { mesowatch: 300, date: "2026-12-12" }, // 18 days older: set aside
    "2": { mesowatch: 260, date: "2026-12-28" }, // fresh: counts
    "3": { mesowatch: 50, date: "2026-12-01" }, // no market price: stays
    "4": { npc: 40000, date: "2026-10-27" },
  };
  const ids = ["mesowatch", "niadb"];

  it("adds the market median and sets old hand-typed prices aside", () => {
    const m = mergePrices(base, market, {}, ids);
    expect(m["1"]!).toMatchObject({ [MARKET_ID]: 100, [STALE_PREFIX + "mesowatch"]: 300 });
    expect(m["1"]!.mesowatch).toBeUndefined();
    expect(averagePrice(m["1"], [MARKET_ID, ...ids]).avg).toBe(100);
    expect(averagePrice(m["2"], [MARKET_ID, ...ids]).avg).toBe(230);
    expect(m["3"]!.mesowatch).toBe(50);
    expect(m["4"]!.npc).toBe(40000);
  });

  it("your own edits win and count", () => {
    const m = mergePrices(base, market, { "1": { [MARKET_ID]: 120, mesowatch: 140, date: "2026-12-31" } }, ids);
    expect(averagePrice(m["1"], [MARKET_ID, ...ids]).avg).toBe(130);
  });

  it("a per-source date beats the row date", () => {
    const m = mergePrices({ "1": { mesowatch: 300, niadb: 90, niadb_date: "2026-12-31", date: "2026-12-12" } }, market, {}, ids);
    expect(m["1"]!.niadb).toBe(90);
    expect(m["1"]!.mesowatch).toBeUndefined();
  });

  it("without a market file nothing changes", () => {
    const m = mergePrices(base, null, {}, ids);
    expect(m["1"]!.mesowatch).toBe(300);
    expect(m["1"]![MARKET_ID]).toBeUndefined();
  });
});
