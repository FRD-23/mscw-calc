// Damage formulas for MapleStory Classic World (Classic rules, not v83).
// Source for every formula: https://meowdb.com/msclassic/formulas/damage
// Only the rounding points MeowDB names are applied (EffectiveDEF trunc,
// MagicTotal floor, final trunc+clamp). Everything else stays float64.

import type {
  AccuracyRule, Action, CharacterInput, MonsterInput, PierceMode, Ruleset, SourcedValue, StatName, WeaponType,
} from "./types";

export function masteryFactor(masteryLevel: number, rs: Ruleset): number {
  const { scale, offset, div } = rs.constants.mastery;
  const lv = Math.max(0, Math.min(10, masteryLevel));
  return (lv / div + offset) * scale;
}

/** The weapon table action used for a given attack action. */
function tableAction(action: Action): "swing" | "stab" | "shoot" | "mixed" {
  if (action === "closeSwing" || action === "natural") return "swing";
  if (action === "closeStab" || action === "close") return "stab";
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

/** The single actions behind an action, with their odds: "natural" is a swing or a stab. */
export function actionOdds(rs: Ruleset, weapon: WeaponType, action: Action): Array<{ action: Action; p: number }> {
  if (action === "close") { // OSMS, read from the client: bows swing, claws stab, crossbows do either
    if (weapon === "bow") return [{ action: "closeSwing", p: 1 }];
    return weapon === "crossbow" ? [{ action: "closeSwing", p: 0.5 }, { action: "closeStab", p: 0.5 }] : [{ action: "closeStab", p: 1 }];
  }
  if (action !== "natural") return [{ action, p: 1 }];
  const { swing, stab } = rs.weapons[weapon].mult;
  if (!swing?.length) return [{ action: "stab", p: 1 }];
  if (!stab?.length || swing[0]!.value === stab[0]!.value) return [{ action: "swing", p: 1 }];
  const p = rs.constants.swingOdds;
  return [{ action: "swing", p }, { action: "stab", p: 1 - p }];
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

/** The basic attack of a weapon: ranged weapons shoot, the others swing or stab. */
export function basicAction(weapon: WeaponType): Action {
  return weapon === "bow" || weapon === "crossbow" || weapon === "claw" ? "shoot" : "natural";
}

function windowRange(char: CharacterInput, rs: Ruleset, action?: Action): { min: number; max: number } {
  const ranges = actionOdds(rs, char.weapon, action ?? basicAction(char.weapon)).map((o) => physicalRange(char, rs, { action: o.action }));
  return { min: Math.min(...ranges.map((r) => r.min)), max: Math.max(...ranges.map((r) => r.max)) };
}

/**
 * The ATTACK range in the character window: basic attack, floored, nothing from
 * the monster. NiaDB: weapons with two basic attacks show the lowest MIN to the
 * highest MAX of the two.
 */
export function displayAttackRange(char: CharacterInput, rs: Ruleset, action?: Action): { min: number; max: number } {
  const r = windowRange(char, rs, action);
  return { min: wholeDamage(r.min), max: wholeDamage(r.max) };
}

/**
 * Solve total W.ATK from the character window's MAX value. Returns every
 * integer W.ATK whose floored range matches the observed min–max exactly.
 */
export function inferWatkFromDisplay(
  char: Omit<CharacterInput, "totalWatk">, rs: Ruleset, observed: { min: number; max: number }, action?: Action,
): number[] {
  const out: number[] = [];
  const per = windowRange({ ...char, totalWatk: 1 }, rs, action);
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

/** Accuracy from level and stats, before gear (NiaDB formulas). */
export function baseAccuracy(level: number, stats: CharacterInput["stats"], rule: Pick<AccuracyRule, "main" | "div" | "add">): number {
  return Math.floor((1.2 * stats[rule.main] + 2 * level + 0.6 * stats.LUK) / rule.div + rule.add + 1e-9);
}

export function totalAccuracy(char: CharacterInput): number | null {
  return char.accuracy ? Math.max(0, baseAccuracy(char.level, char.stats, char.accuracy) + char.accuracy.bonus) : null;
}

/**
 * Chance that one hit lands (NiaDB, a model fitted to in-game tests). Accuracy
 * shrinks for every level the monster is above you; being above it adds nothing.
 */
export function hitChance(accuracy: number, playerLevel: number, monster: Pick<MonsterInput, "level" | "eva">): number {
  const eva = monster.eva ?? 0;
  if (eva <= 0) return 1;
  const gap = Math.max(0, monster.level - playerLevel);
  const a = (accuracy * 100) / (10 * gap + 255);
  if (a <= 0) return 0;
  const d = a - eva;
  if (d >= 25 + gap * (0.5 * playerLevel + 15)) return 1;
  const f = 0.15 + 0.2 / (1 + Math.exp(d / 12));
  const q = eva / a;
  return Math.max(0, Math.min(1, (1 + f - q) / (2 * f)));
}

/** Smallest whole accuracy that lands at least `p` of the hits. */
export function accuracyFor(p: number, playerLevel: number, monster: Pick<MonsterInput, "level" | "eva">): number {
  let lo = 0;
  let hi = 20000;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (hitChance(mid, playerLevel, monster) >= p) hi = mid; else lo = mid + 1; }
  return lo;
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

/** Cut the decimals, but not a whole number that floating point left a hair short. */
export function wholeDamage(value: number): number {
  return Math.floor(value + 1e-7);
}

export function finalClamp(value: number, rs: Ruleset): number {
  const { min, max } = rs.constants.cap;
  return wholeDamage(Math.max(min, Math.min(max, value)));
}
