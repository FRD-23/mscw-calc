// Compare stat upgrades by their effect on expected damage per cast.

import { computeAttack, type AttackSpec } from "./attack";
import { primaryAndSecondary } from "./formulas";
import type { CharacterInput, MonsterInput, Ruleset, StatName } from "./types";

export interface Upgrade {
  label: string;
  watk?: number;
  matk?: number;
  stats?: Partial<Record<StatName, number>>;
  critRatePct?: number;
  critDamagePct?: number;
}

export interface UpgradeResult {
  label: string;
  expectedPerCast: number;
  gainPct: number;
}

export function applyUpgrade(char: CharacterInput, u: Upgrade): CharacterInput {
  const stats = { ...char.stats };
  for (const [k, v] of Object.entries(u.stats ?? {})) stats[k as StatName] += v ?? 0;
  return {
    ...char,
    stats,
    totalWatk: char.totalWatk + (u.watk ?? 0),
    totalMatk: char.totalMatk + (u.matk ?? 0),
    critRatePct: Math.min(100, char.critRatePct + (u.critRatePct ?? 0)),
    critDamagePct: char.critDamagePct + (u.critDamagePct ?? 0),
  };
}

function expectedPerCast(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): number | null {
  const r = computeAttack(char, monster, rs, { ...spec, simulate: false });
  return r.ok ? r.main.perCast.expected : null;
}

export function compareUpgrades(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec, upgrades: Upgrade[],
): { base: number; results: UpgradeResult[] } | null {
  const base = expectedPerCast(char, monster, rs, spec);
  if (base === null || base <= 0) return null;
  const results = upgrades.map((u) => {
    const v = expectedPerCast(applyUpgrade(char, u), monster, rs, spec) ?? base;
    return { label: u.label, expectedPerCast: v, gainPct: (v / base - 1) * 100 };
  });
  return { base, results };
}

/** How many points of the main stat are worth 1 W.ATK right now (physical only). */
export function primaryPerWatk(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): number | null {
  const { primaryName } = primaryAndSecondary(char, rs);
  const base = expectedPerCast(char, monster, rs, spec);
  const w = expectedPerCast(applyUpgrade(char, { label: "", watk: 1 }), monster, rs, spec);
  const p = expectedPerCast(applyUpgrade(char, { label: "", stats: { [primaryName]: 1 } }), monster, rs, spec);
  if (base === null || w === null || p === null || p - base <= 0) return null;
  return (w - base) / (p - base);
}
