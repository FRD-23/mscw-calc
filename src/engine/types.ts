// Core types for the damage engine. The engine is pure: no DOM, no fetch,
// no global state. Every number it uses comes from a Ruleset (formula constants
// for one patch) or from the input.

export type WeaponType =
  | "sword1h" | "sword2h"
  | "axe1h" | "axe2h"
  | "blunt1h" | "blunt2h"
  | "spear" | "polearm"
  | "dagger" | "claw"
  | "bow" | "crossbow"
  | "wand" | "staff"
  | "barehand";

/**
 * How the weapon is used in one attack. "natural" = the weapon's own odds of
 * swinging or stabbing; "mixed" = the fixed midpoint of the two (Rush);
 * "close" = a ranged weapon hitting up close.
 */
export type Action = "natural" | "swing" | "stab" | "shoot" | "mixed" | "closeSwing" | "closeStab" | "close"; // close: a ranged weapon used up close, however it lands

export type StatName = "STR" | "DEX" | "INT" | "LUK";

/** compound08: target i takes 0.8^i. linear02: target i takes 1 - 0.2·i. */
export type PierceMode = "compound08" | "linear02";

/** Text the UI shows in the reader's language. */
export interface Text {
  vi: string;
  en: string;
}

/** Where a number came from and how much we trust it. */
export type Confidence = "verified" | "published" | "inferred" | "model";

export interface SourcedValue<T> {
  value: T;
  source: string;
  url?: string;
  confidence: Confidence;
  note?: string;
}

export interface WeaponRule {
  label: string;
  primary: StatName;
  /** Secondary stats are added together (dagger/claw use STR + DEX). */
  secondary: StatName[];
  /** Weapon multiplier per action. Missing action = not possible with this weapon. */
  mult: Partial<Record<"swing" | "stab" | "shoot" | "mixed", SourcedValue<number>[]>>;
}

export interface Ruleset {
  id: string;
  patch: Text;
  effectiveFrom: string;
  notes: Text;
  constants: {
    minBase: number; // 0.8
    maxBase: number; // 1.0
    statDiv: { normal: number; close: number };
    apDiv: { normal: number; closeSwing: number; closeStab: number };
    mastery: { scale: number; offset: number; div: number };
    magicIntDiv: number;
    /** Chance that an ordinary melee attack swings (it stabs otherwise). */
    swingOdds: number;
    crit: { baseRate: number; baseDamage: number };
    levelGap: { quadK: number; linK: number; quadMaxGap: number };
    elements: { Immune: number; Strong: number; Neutral: number; Weak: number };
    cap: { min: number; max: number };
    /** How damage drops for each later target of a piercing skill (Iron Arrow). */
    pierceFalloff: SourcedValue<PierceMode>[];
  };
  weapons: Record<WeaponType, WeaponRule>;
  /** Per-skill overrides that the client data cannot tell us (action, special multipliers). */
  skillOverrides: Record<string, SkillOverride>;
}

export interface SkillOverride {
  action?: Action;
  weaponMult?: number;
  fixedMastery?: number; // M used directly, e.g. Lucky Seven 0.5
  unsupported?: Text; // reason the engine cannot compute this skill yet
  element?: string; // spell element, matched against monster `elements` keys
  pierce?: boolean; // later targets take reduced damage (Iron Arrow)
  alwaysCrit?: boolean; // every hit is a critical (Power Knockback)
  mobCount?: number; // targets per cast where the client data does not say (Arrow Bomb)
  note?: Text;
}

/** A skill as the engine needs it (built from OSMS skills.json + ruleset overrides). */
export interface SkillLevel {
  damage?: number; // % for weapon skills (180 = 180%)
  mad?: number; // magic power for spells
  mastery?: number; // spells carry their own mastery level
  mobCount?: number;
  attackCount?: number;
  bulletCount?: number;
  mpCon?: number;
  prop?: number; // proc chance % (Final Attack, bleed, burn)
  dot?: number; // damage over time: % (bleed) or Basic Attack (burn, poison), shown but not counted
  dotTime?: number; // seconds
}

export interface SkillInfo {
  id: number;
  name: string;
  className: string;
  jobId: number;
  kind: "weapon" | "magic";
  projectile: boolean; // fires arrows/stars/bolts (uses the "shoot" multiplier)
  levels: SkillLevel[]; // index 0 = level 1
}

export interface CharacterInput {
  level: number;
  stats: Record<StatName, number>; // totals as shown in the character window
  totalWatk: number;
  totalMatk: number; // equipment + scroll + buff M.ATK (magic only)
  weapon: WeaponType;
  masteryLevel: number; // 0–10 scale used by the formula
  critRatePct: number; // character window CRIT. RATE, e.g. 31
  critDamagePct: number; // character window CRIT. DAMAGE, e.g. 157 (crit hits deal 157%)
  attackPower?: number; // flat AP buffs (Steal, Rage...), default 0
  accuracy?: AccuracyRule; // missing = attacks never miss
}

/** Accuracy = floor((1.2 × main + 2 × level + 0.6 × LUK) / div + add) + bonus. */
export interface AccuracyRule {
  main: "DEX" | "INT"; // INT for Magicians
  div: number;
  add: number;
  bonus: number; // from gear, skills and potions
}

export interface MonsterInput {
  name: string;
  level: number;
  hp: number;
  wdef: number;
  mdef: number;
  eva?: number;
  elements?: Record<string, "Weak" | "Strong" | "Immune">;
}
