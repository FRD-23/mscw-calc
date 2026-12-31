// Damage formulas for MapleStory Classic World (Classic rules, not v83).
// Source for every formula: https://meowdb.com/msclassic/formulas/damage
// Only the rounding points MeowDB names are applied (EffectiveDEF trunc,
// MagicTotal floor, final trunc+clamp). Everything else stays float64.

import type {
  Action, CharacterInput, MonsterInput, PierceMode, Ruleset, SourcedValue, StatName, WeaponType,
} from "./types";

export function masteryFactor(masteryLevel: number, rs: Ruleset): number {
  const { scale, offset, div } = rs.constants.mastery;
  const lv = Math.max(0, Math.min(10, masteryLevel));
  return (lv / div + offset) * scale;
}

/** The weapon table action used for a given attack action. */
function tableAction(action: Action): "swing" | "stab" | "shoot" | "mixed" {
  if (action === "closeSwing") return "swing";
  if (action === "closeStab") return "stab";
  return action;
}

/** All sourced multipliers for (weapon, action). Several values = sources disagree. */
export function weaponMultipliers(rs: Ruleset, weapon: WeaponType, action: Action): SourcedValue<number>[] {
  const list = rs.weapons[weapon].mult[tableAction(action)];
  if (!list || list.length === 0) {
    throw new Error(`${rs.weapons[weapon].label} has no '${tableAction(action)}' multiplier in ruleset ${rs.id}`);
  }
  return list;
}

export function hasAction(rs: Ruleset, weapon: WeaponType, action: Action): boolean {
  const list = rs.weapons[weapon].mult[tableAction(action)];
  return !!list && list.length > 0;
}

function divisors(rs: Ruleset, action: Action): { statDiv: number; apDiv: number } {
  const c = rs.constants;
  if (action === "closeSwing") return { statDiv: c.statDiv.close, apDiv: c.apDiv.closeSwing };
  if (action === "closeStab") return { statDiv: c.statDiv.close, apDiv: c.apDiv.closeStab };
  return { statDiv: c.statDiv.normal, apDiv: c.apDiv.normal };
}

export interface PhysicalOptions {
  skillPct?: number; // 100 = basic attack / character window
  action: Action;
  weaponMult?: number; // override (Lucky Seven 3.0)
  fixedMastery?: number; // override M directly (Lucky Seven 0.5)
  multIndex?: number; // which sourced multiplier to use when sources disagree
}

export interface RangeResult {
  min: number;
  max: number;
  avg: number;
  terms: Record<string, number>;
}

export function primaryAndSecondary(char: CharacterInput, rs: Ruleset): { primary: number; secondary: number; primaryName: StatName } {
  const rule = rs.weapons[char.weapon];
  const primary = char.stats[rule.primary];
  const secondary = rule.secondary.reduce((s, k) => s + char.stats[k], 0);
  return { primary, secondary, primaryName: rule.primary };
}

/** Physical damage range per hit, before monster defense, level gap, element and crit. */
export function physicalRange(char: CharacterInput, rs: Ruleset, opt: PhysicalOptions): RangeResult {
  const S = (opt.skillPct ?? 100) / 100;
  const list = weaponMultipliers(rs, char.weapon, opt.action);
  const W = opt.weaponMult ?? list[Math.min(opt.multIndex ?? 0, list.length - 1)]!.value;
  const M = opt.fixedMastery ?? masteryFactor(char.masteryLevel, rs);
  const { statDiv, apDiv } = divisors(rs, opt.action);
  const { primary, secondary } = primaryAndSecondary(char, rs);
  const ap = (char.attackPower ?? 0) / apDiv;
  const c = rs.constants;
  const max = S * char.totalWatk * (c.maxBase + (primary * W + secondary) / statDiv + ap);
  const min = S * char.totalWatk * (c.minBase + (primary * M * W + secondary) / statDiv + ap);
  return { min, max, avg: (min + max) / 2, terms: { S, W, M, statDiv, apDiv, primary, secondary } };
}

/** Spell damage range per hit. S = skill "mad" / 100, M from the spell's own mastery. */
export function magicRange(char: CharacterInput, rs: Ruleset, mad: number, spellMastery: number): RangeResult {
  const S = mad / 100;
  const INT = char.stats.INT;
  const magicTotal = Math.floor(INT / 2) + char.totalMatk;
  const M = masteryFactor(spellMastery, rs);
  const d = rs.constants.magicIntDiv;
  const max = S * magicTotal * (1 + INT / d);
  const min = S * magicTotal * (1 + (INT * M) / d);
  return { min, max, avg: (min + max) / 2, terms: { S, M, magicTotal, INT } };
}

/** The ATTACK range in the character window: basic attack, floored, nothing from the monster. */
export function displayAttackRange(char: CharacterInput, rs: Ruleset, action?: Action): { min: number; max: number } {
  const act = action ?? defaultDisplayAction(char.weapon);
  const r = physicalRange(char, rs, { action: act, skillPct: 100 });
  return { min: Math.floor(r.min), max: Math.floor(r.max) };
}

export function defaultDisplayAction(weapon: WeaponType): Action {
  if (weapon === "bow" || weapon === "crossbow" || weapon === "claw") return "shoot";
  if (weapon === "barehand") return "stab";
  return "swing";
}

/**
 * Solve total W.ATK from the character window's MAX value. Returns every
 * integer W.ATK whose floored range matches the observed min–max exactly.
 */
export function inferWatkFromDisplay(
  char: Omit<CharacterInput, "totalWatk">, rs: Ruleset, observed: { min: number; max: number }, action?: Action,
): number[] {
  const out: number[] = [];
  const per = physicalRange({ ...char, totalWatk: 1 }, rs, { action: action ?? defaultDisplayAction(char.weapon) });
  if (per.max <= 0) return out;
  const guess = Math.round(observed.max / per.max);
  for (let w = Math.max(1, guess - 3); w <= guess + 3; w++) {
    const r = displayAttackRange({ ...char, totalWatk: w }, rs, action);
    if (r.min === observed.min && r.max === observed.max) out.push(w);
  }
  return out;
}

export function defenseMultiplier(def: number): number {
  const eff = Math.trunc(Math.max(0, def));
  return 100 / (eff + 100);
}

export function levelGapMultiplier(monsterLevel: number, playerLevel: number, rs: Ruleset): number {
  const gap = monsterLevel - playerLevel;
  const g = rs.constants.levelGap;
  if (gap <= 0) return 1;
  if (gap <= g.quadMaxGap) return 1 / (1 + gap * gap * g.quadK);
  return 1 / (1 + gap * g.linK);
}

export function elementMultiplier(monster: MonsterInput, element: string | undefined, rs: Ruleset): number {
  if (!element) return 1;
  const res = monster.elements?.[element];
  if (!res) return rs.constants.elements.Neutral;
  return rs.constants.elements[res];
}

export function pierceMultiplier(targetIndex: number, mode: PierceMode): number {
  const i = Math.max(0, Math.floor(targetIndex));
  if (mode === "compound08") return Math.pow(0.8, i);
  return Math.max(0, 1 - 0.2 * i);
}

/** Crit hit multiplier from the character window (CRIT. DAMAGE 157% -> 1.57). */
export function critHitMultiplier(critDamagePct: number): number {
  return Math.max(1, critDamagePct / 100);
}

export function expectedCritMultiplier(critRatePct: number, critDamagePct: number): number {
  const c = Math.max(0, Math.min(100, critRatePct)) / 100;
  return 1 + c * (critHitMultiplier(critDamagePct) - 1);
}

export function finalClamp(value: number, rs: Ruleset): number {
  const { min, max } = rs.constants.cap;
  return Math.trunc(Math.max(min, Math.min(max, value)));
}
