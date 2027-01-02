// The damage formula taken apart, one factor at a time, for showing to a reader.
// Same functions as the calculation itself; tests check that both agree.
//
// Physical damage is written in "points": 100 points deal the weapon's W.ATK once.
//   points = 80–100 (random) + main stat × W (× M at worst) + second stats + 2 × Attack Power
// which is MeowDB's (0.8–1.0) + (main × W + second) / 100 + AP / 50, times 100.

import { computeAttack, resolveAction, resolveOverride, type AttackNumbers, type AttackSpec } from "./attack";
import { actionOdds, finalClamp, magicRange, physicalRange, primaryAndSecondary } from "./formulas";
import type { Action, CharacterInput, MonsterInput, Ruleset, StatName } from "./types";

export interface Span { min: number; max: number }

export interface StatPoints {
  W: number; // points per point of main stat
  M: number; // share of the main stat counted on the worst roll
  mainName: StatName;
  main: number;
  base: Span;
  fromMain: Span;
  second: number;
  attackPower: number; // the stat itself
  perAttackPower: number; // points each Attack Power gives
  sum: Span;
  perHit: number; // points that deal W.ATK once: 100, or 300 for a ranged weapon used up close
}

export interface SpellParts { halfInt: number; matk: number; total: number; M: number; bonus: Span }

export interface Roll {
  action: Action | "magic";
  p: number; // share of attacks made this way
  points: StatPoints | null; // physical
  spell: SpellParts | null; // magic
  raw: Span; // points × W.ATK, or spell total × bonus
  skill: Span; // × skill %
  normal: Span; // × monster side, as shown in game
  crit: Span;
  expected: number; // average hit of this kind, crits included
}

export interface Breakdown { rolls: Roll[]; S: number; critRate: number; numbers: AttackNumbers }

const times = (r: Span, k: number): Span => ({ min: r.min * k, max: r.max * k });

export function breakdown(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): Breakdown | null {
  const res = computeAttack(char, monster, rs, spec);
  if (!res.ok) return null;
  const a = res.main;
  const ov = resolveOverride(rs, spec.skill);
  const S = a.terms.S ?? 1;
  const critRate = ov.alwaysCrit ? 1 : Math.max(0, Math.min(1, char.critRatePct / 100));
  const mod = a.mods.defense * a.mods.levelGap * a.mods.element * a.mods.pierce;
  const finish = (raw: Span): Pick<Roll, "raw" | "skill" | "normal" | "crit" | "expected"> => {
    const skill = times(raw, S);
    const shown = (k: number): Span => ({ min: finalClamp(skill.min * mod * k, rs), max: finalClamp(skill.max * mod * k, rs) });
    const mean = ((skill.min + skill.max) / 2) * mod * (1 + critRate * (a.mods.critHit - 1));
    return { raw, skill, normal: shown(1), crit: shown(a.mods.critHit), expected: Math.min(rs.constants.cap.max, Math.max(shown(1).min, mean - 0.5)) };
  };

  if (res.action === "magic") {
    const lv = spec.skill!.levels[Math.max(0, Math.min(spec.skill!.levels.length, spec.skillLevel) - 1)]!;
    const r = magicRange(char, rs, 100, lv.mastery ?? 0);
    const { M, magicTotal, INT } = r.terms as { M: number; magicTotal: number; INT: number };
    const d = rs.constants.magicIntDiv;
    const spell = { halfInt: Math.floor(INT / 2), matk: char.totalMatk, total: magicTotal, M, bonus: { min: 1 + (INT * M) / d, max: 1 + INT / d } };
    return { rolls: [{ action: "magic", p: 1, points: null, spell, ...finish(r) }], S, critRate, numbers: a };
  }

  const { primaryName } = primaryAndSecondary(char, rs);
  const c = rs.constants;
  const rolls = actionOdds(rs, char.weapon, resolveAction(char, rs, spec)).map(({ action, p }): Roll => {
    const r = physicalRange(char, rs, { action, weaponMult: ov.weaponMult, fixedMastery: ov.fixedMastery });
    const { W, M, statDiv, apDiv, primary, secondary } = r.terms as Record<"W" | "M" | "statDiv" | "apDiv" | "primary" | "secondary", number>;
    const base = { min: c.minBase * statDiv, max: c.maxBase * statDiv };
    const fromMain = { min: primary * M * W, max: primary * W };
    const perAttackPower = statDiv / apDiv;
    const attackPower = char.attackPower ?? 0;
    const rest = secondary + attackPower * perAttackPower;
    return {
      action, p, spell: null,
      points: {
        W, M, mainName: primaryName, main: primary, base, fromMain, second: secondary, attackPower, perAttackPower, perHit: statDiv,
        sum: { min: base.min + fromMain.min + rest, max: base.max + fromMain.max + rest },
      },
      ...finish(r),
    };
  });
  return { rolls, S, critRate, numbers: a };
}
