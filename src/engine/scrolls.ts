// Value of each damage scroll for the current build, and its cost per +1% damage.

import { applyUpgrade, type Upgrade } from "./optimize";
import { computeAttack, type AttackSpec } from "./attack";
import type { CharacterInput, MonsterInput, Ruleset, StatName, WeaponType } from "./types";

export interface ScrollInfo {
  id: number;
  name: string;
  slot: string;
  tier: string | null;
  successRate: number; // %
  destroyRate: number; // % chance the item is destroyed when the scroll fails
  gain: Record<string, number>; // incWAT, incMAD, incSTR, incDEX, incINT, incLUK, incCRT, incCRD
  accountShared?: boolean;
}

export const WEAPON_SCROLL_SLOT: Record<WeaponType, string | null> = {
  sword1h: "1H Sword", sword2h: "2H Sword", axe1h: "1H Axe", axe2h: "2H Axe",
  blunt1h: "1H Blunt", blunt2h: "2H Blunt", spear: "Spear", polearm: "Polearm",
  dagger: "Dagger", claw: "Claw", bow: "Bow", crossbow: "Crossbow", wand: "Wand", staff: "Staff", barehand: null,
};

const STAT_KEY: Record<string, StatName> = { incSTR: "STR", incDEX: "DEX", incINT: "INT", incLUK: "LUK" };

/** Turn a scroll's stat gain into an engine upgrade. */
export function scrollUpgrade(s: ScrollInfo): Upgrade {
  const stats: Partial<Record<StatName, number>> = {};
  for (const [k, v] of Object.entries(s.gain)) if (STAT_KEY[k]) stats[STAT_KEY[k]!] = v;
  return {
    label: s.name,
    watk: s.gain.incWAT ?? 0,
    matk: s.gain.incMAD ?? 0,
    stats,
    critRatePct: s.gain.incCRT ?? 0,
    critDamagePct: s.gain.incCRD ?? 0,
  };
}

/**
 * Scrolls that can change damage for this weapon and attack kind. Account-shared
 * scrolls (the untradeable copies NPCs sell to players with a citizenship rank)
 * are left out unless `includeShared`.
 */
export function relevantScrolls(scrolls: ScrollInfo[], char: CharacterInput, rs: Ruleset, magic: boolean, includeShared = false): ScrollInfo[] {
  const weaponSlot = WEAPON_SCROLL_SLOT[char.weapon];
  const rule = rs.weapons[char.weapon];
  const useful = new Set<string>(["incCRT", "incCRD"]);
  if (magic) { useful.add("incMAD"); useful.add("incINT"); }
  else {
    useful.add("incWAT");
    for (const [k, stat] of Object.entries(STAT_KEY)) if (stat === rule.primary || rule.secondary.includes(stat)) useful.add(k);
  }
  const slots = new Set(["Glove", "Cape", "Overall", "Earring"]);
  return scrolls.filter((s) => (includeShared || !s.accountShared)
    && (slots.has(s.slot) || s.slot === weaponSlot)
    && Object.keys(s.gain).some((k) => useful.has(k)));
}

export interface PriceEntry { [source: string]: number | string | null | undefined }

export function averagePrice(entry: PriceEntry | undefined, sourceIds: string[]): { avg: number | null; used: string[] } {
  if (!entry) return { avg: null, used: [] };
  const used = sourceIds.filter((id) => typeof entry[id] === "number" && (entry[id] as number) > 0);
  if (!used.length) return { avg: null, used };
  const avg = used.reduce((t, id) => t + (entry[id] as number), 0) / used.length;
  return { avg, used };
}

export interface ScrollRow {
  scroll: ScrollInfo;
  gainPctOnSuccess: number; // damage change if the scroll works
  expectedGainPct: number; // × success rate (per attempt)
  price: number | null;
  priceSources: string[];
  mesoPerPct: number | null; // price / expected gain
  risky: boolean; // can destroy the item
}

export function rankScrolls(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec,
  scrolls: ScrollInfo[], prices: Record<string, PriceEntry>, sourceIds: string[],
): ScrollRow[] {
  const base = computeAttack(char, monster, rs, { ...spec, simulate: false });
  if (!base.ok || base.main.perCast.expected <= 0) return [];
  const baseV = base.main.perCast.expected;
  const magic = spec.skill?.kind === "magic";
  const rows: ScrollRow[] = [];
  for (const s of relevantScrolls(scrolls, char, rs, magic)) {
    const r = computeAttack(applyUpgrade(char, scrollUpgrade(s)), monster, rs, { ...spec, simulate: false });
    if (!r.ok) continue;
    const gainPctOnSuccess = (r.main.perCast.expected / baseV - 1) * 100;
    if (gainPctOnSuccess <= 0) continue;
    const expectedGainPct = gainPctOnSuccess * (s.successRate / 100);
    const { avg, used } = averagePrice(prices[String(s.id)], sourceIds);
    rows.push({
      scroll: s, gainPctOnSuccess, expectedGainPct,
      price: avg, priceSources: used,
      mesoPerPct: avg !== null && expectedGainPct > 0 ? avg / expectedGainPct : null,
      risky: s.destroyRate > 0,
    });
  }
  return rows.sort((a, b) => {
    if (a.mesoPerPct !== null && b.mesoPerPct !== null) return a.mesoPerPct - b.mesoPerPct;
    if (a.mesoPerPct !== null) return -1;
    if (b.mesoPerPct !== null) return 1;
    return b.expectedGainPct - a.expectedGainPct;
  });
}
