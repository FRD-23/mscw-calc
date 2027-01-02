// One attack (basic attack or a skill) against one monster: per-hit damage,
// damage per cast and the bounds of casts-to-kill. When sources disagree on a
// number (weapon multiplier, pierce falloff), every alternative is computed and
// returned as a variant, so the UI can warn and show both.

import {
  actionOdds, basicAction, critHitMultiplier, defenseMultiplier, elementMultiplier, expectedCritMultiplier, finalClamp,
  hasAction, hitChance, levelGapMultiplier, magicRange, physicalRange, pierceMultiplier, totalAccuracy, weaponMultipliers,
} from "./formulas";
import { T } from "./text";
import type {
  Action, CharacterInput, MonsterInput, PierceMode, Ruleset, SkillInfo, SkillOverride, Text,
} from "./types";

export interface AttackSpec {
  skill?: SkillInfo; // undefined = basic attack
  skillLevel: number; // 1-based
  meleeAction?: Action; // for melee skills/basic attack: natural (default), swing, stab or mixed
  targetIndex?: number; // 0 = first target hit (pierce only)
}

export interface AttackNumbers {
  label: Text; // which source combination produced these numbers
  rangeBeforeMods: { min: number; max: number; avg: number };
  mods: { defense: number; levelGap: number; element: number; pierce: number; critExpected: number; critHit: number };
  perHit: { min: number; avg: number; maxNoCrit: number; maxCrit: number; expected: number };
  hitsPerCast: number;
  hitRate: number; // chance that a hit lands
  perCast: { min: number; expected: number; max: number };
  castsToKill: { best: number; worst: number }; // luckiest and unluckiest damage rolls, every hit landing
  mpCost: number;
  terms: Record<string, number>;
}

/**
 * The random model behind one hit, for exact probability maths (kill chances).
 * One of `parts` is rolled (a swing or a stab); raw damage before the monster is
 * then base + a·U1 + b·U2 with U1, U2 independent uniform on [0, 1] (physical:
 * the 0.8–1.0 roll and the mastery roll; magic: one roll, b = 0). Each hit is
 * × mod, × critHit on a crit, truncated and clamped to [cap.min, cap.max].
 */
export interface HitModel {
  parts: Array<{ p: number; base: number; a: number; b: number }>;
  mod: number;
  critRate: number; // 0..1
  critHit: number;
  hitsPerCast: number;
  hitRate: number; // 0..1: a miss deals nothing; every hit of a cast rolls on its own
  cap: { min: number; max: number };
}

export type AttackResult =
  | { ok: true; main: AttackNumbers; variants: AttackNumbers[]; warnings: Text[]; action: Action | "magic" }
  | { ok: false; reason: Text };

const RANGED: ReadonlyArray<CharacterInput["weapon"]> = ["bow", "crossbow", "claw"];
const MAIN_LABEL = T("Chính", "Main");

export function resolveOverride(rs: Ruleset, skill?: SkillInfo): SkillOverride {
  return skill ? rs.skillOverrides[String(skill.id)] ?? {} : {};
}

/** How this attack uses the weapon: fixed by the skill, else shooting, else the reader's choice. */
export function resolveAction(char: CharacterInput, rs: Ruleset, spec: AttackSpec): Action {
  const ov = resolveOverride(rs, spec.skill);
  if (ov.action) return ov.action;
  if (spec.skill?.projectile) return "shoot";
  if (!spec.skill && RANGED.includes(char.weapon)) return basicAction(char.weapon);
  if (RANGED.includes(char.weapon)) return "close"; // a skill that is not a shot, e.g. Disorder with a claw
  const wanted = spec.meleeAction ?? "natural";
  if (wanted === "natural" || hasAction(rs, char.weapon, wanted)) return wanted;
  return hasAction(rs, char.weapon, "stab") ? "stab" : "swing";
}

/** Why this attack cannot be made with this weapon; null when it can. */
function weaponProblem(char: CharacterInput, rs: Ruleset, spec: AttackSpec): Text | null {
  if (spec.skill?.kind === "magic") return null;
  if (actionOdds(rs, char.weapon, resolveAction(char, rs, spec)).every((o) => hasAction(rs, char.weapon, o.action))) return null;
  const weapon = rs.weapons[char.weapon].label;
  const name = spec.skill?.name;
  return T(`${name ?? "Đánh thường"} không dùng được với ${weapon}.`, `${name ?? "The basic attack"} cannot be used with ${weapon}.`);
}

/** Why nothing can be computed; null when it can. */
function problem(char: CharacterInput, rs: Ruleset, spec: AttackSpec): Text | null {
  const ov = resolveOverride(rs, spec.skill);
  if (ov.unsupported) return ov.unsupported;
  if (char.totalWatk <= 0 && spec.skill?.kind !== "magic") return T("W.ATK phải lớn hơn 0.", "W.ATK must be above 0.");
  return weaponProblem(char, rs, spec);
}

interface Built {
  range: { min: number; max: number; avg: number; terms: Record<string, number> };
  model: HitModel;
  mods: AttackNumbers["mods"];
  lv: NonNullable<SkillInfo["levels"][number]>;
}

function build(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec,
  multIndex: number, pierceMode: PierceMode,
): Built | Text {
  const ov = resolveOverride(rs, spec.skill);
  const lvIdx = Math.max(0, Math.min((spec.skill?.levels.length ?? 1) - 1, spec.skillLevel - 1));
  const lv = spec.skill?.levels[lvIdx] ?? {};
  const isMagic = spec.skill?.kind === "magic";

  let range: Built["range"];
  let parts: HitModel["parts"];
  if (isMagic) {
    if (!lv.mad) return T("Skill này không có chỉ số Basic Attack trong dữ liệu client.", "This skill has no Basic Attack value in the client data.");
    range = magicRange(char, rs, lv.mad, lv.mastery ?? 0);
    parts = [{ p: 1, base: range.min, a: range.max - range.min, b: 0 }];
  } else {
    const skillPct = spec.skill ? lv.damage ?? 0 : 100;
    if (spec.skill && !skillPct) return T("Skill này không gây damage trực tiếp (hoặc thiếu dữ liệu % damage).", "This skill deals no direct damage (or its damage % is missing).");
    const c = rs.constants;
    const rolls = actionOdds(rs, char.weapon, resolveAction(char, rs, spec)).map(({ action, p }) => {
      const r = physicalRange(char, rs, { action, skillPct, weaponMult: ov.weaponMult, fixedMastery: ov.fixedMastery, multIndex });
      const a = r.terms.S! * char.totalWatk * (c.maxBase - c.minBase);
      return { p, r, a, b: r.max - r.min - a };
    });
    parts = rolls.map(({ p, r, a, b }) => ({ p, base: r.min, a, b }));
    range = {
      min: Math.min(...rolls.map((x) => x.r.min)),
      max: Math.max(...rolls.map((x) => x.r.max)),
      avg: rolls.reduce((s, x) => s + x.p * x.r.avg, 0),
      terms: { ...rolls[0]!.r.terms, W: rolls.reduce((s, x) => s + x.p * x.r.terms.W!, 0) },
    };
  }

  const defense = defenseMultiplier(isMagic ? monster.mdef : monster.wdef);
  const levelGap = levelGapMultiplier(monster.level, char.level, rs);
  const element = elementMultiplier(monster, isMagic ? ov.element : undefined, rs);
  const pierce = ov.pierce ? pierceMultiplier(spec.targetIndex ?? 0, pierceMode) : 1;
  const critHit = critHitMultiplier(char.critDamagePct);
  const critPct = ov.alwaysCrit ? 100 : Math.max(0, Math.min(100, char.critRatePct));
  const hitsPerCast = Math.max(1, lv.attackCount ?? 1) * Math.max(1, lv.bulletCount ?? 1);

  const acc = totalAccuracy(char);
  const hitRate = acc === null ? 1 : hitChance(acc, char.level, monster);

  return {
    range,
    model: { parts, hitRate, mod: defense * levelGap * element * pierce, critRate: critPct / 100, critHit, hitsPerCast, cap: rs.constants.cap },
    mods: { defense, levelGap, element, pierce, critExpected: expectedCritMultiplier(critPct, char.critDamagePct), critHit },
    lv,
  };
}

function compute(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec,
  multIndex: number, pierceMode: PierceMode, label: Text,
): AttackNumbers | Text {
  const built = build(char, monster, rs, spec, multIndex, pierceMode);
  if ("vi" in built) return built;
  const { range, mods, lv, model } = built;
  const { mod, critRate, critHit, hitsPerCast, hitRate, cap } = model;

  // Cutting the decimals costs half a point on average.
  const mean = (x: number, floor: number) => Math.min(cap.max, Math.max(floor, x - 0.5));
  const min = finalClamp(range.min * mod * (critRate >= 1 ? critHit : 1), rs); // no plain hit exists at 100% crit
  const maxNoCrit = finalClamp(range.max * mod, rs);
  const perHit = {
    min,
    avg: mean(range.avg * mod, finalClamp(range.min * mod, rs)),
    maxNoCrit,
    maxCrit: critRate > 0 ? finalClamp(range.max * mod * critHit, rs) : maxNoCrit,
    expected: mean(range.avg * mod * mods.critExpected, min),
  };
  const perCast = { min: perHit.min * hitsPerCast, expected: perHit.expected * hitsPerCast * hitRate, max: perHit.maxCrit * hitsPerCast };
  const hp = Math.max(1, monster.hp);
  return {
    label,
    rangeBeforeMods: { min: range.min, max: range.max, avg: range.avg },
    mods,
    perHit,
    hitsPerCast,
    hitRate,
    perCast,
    castsToKill: { best: Math.ceil(hp / Math.max(1, perCast.max)), worst: Math.ceil(hp / Math.max(1, perCast.min)) },
    mpCost: lv.mpCon ?? 0,
    terms: range.terms,
  };
}

/** The random model of the main variant (first multiplier, first pierce rule). */
export function hitModel(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): HitModel | null {
  if (problem(char, rs, spec)) return null;
  const built = build(char, monster, rs, spec, 0, rs.constants.pierceFalloff[0]!.value);
  return "vi" in built ? null : built.model;
}

export function computeAttack(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): AttackResult {
  const reason = problem(char, rs, spec);
  if (reason) return { ok: false, reason };
  const ov = resolveOverride(rs, spec.skill);
  const magic = spec.skill?.kind === "magic";
  const action = magic ? "magic" as const : resolveAction(char, rs, spec);
  const warnings: Text[] = [];

  const pierceModes = ov.pierce && (spec.targetIndex ?? 0) > 0 ? rs.constants.pierceFalloff : [rs.constants.pierceFalloff[0]!];
  const mults = magic || ov.weaponMult !== undefined
    ? [{ value: 0, source: "", confidence: "published" as const }]
    : weaponMultipliers(rs, char.weapon, actionOdds(rs, char.weapon, action as Action)[0]!.action);

  const results: AttackNumbers[] = [];
  let failed: Text | null = null;
  mults.forEach((m, mi) => {
    pierceModes.forEach((p) => {
      const why = [mults.length > 1 ? `W ${m.value} (${m.source})` : "", pierceModes.length > 1 ? `${p.note ?? p.value} (${p.source})` : ""].filter(Boolean).join(", ");
      const r = compute(char, monster, rs, spec, mi, p.value, why ? T(why, why) : MAIN_LABEL);
      if ("vi" in r) failed = r; else results.push(r);
    });
  });
  if (!results.length) return { ok: false, reason: failed ?? T("Không tính được.", "Could not compute.") };

  if (mults.length > 1) {
    const list = mults.map((m) => `${m.value} (${m.source})`).join(" vs ");
    warnings.push(T(`Các nguồn lệch nhau về hệ số vũ khí: ${list}. Đang hiện cả hai.`, `Sources disagree on the weapon multiplier: ${list}. Both are shown.`));
  }
  if (pierceModes.length > 1) {
    warnings.push(T("Các nguồn lệch nhau về cách giảm damage khi xuyên: hiện cả hai.", "Sources disagree on how pierce damage falls off: both are shown."));
  }
  if (ov.note) warnings.push(ov.note);
  return { ok: true, main: results[0]!, variants: results.slice(1), warnings, action };
}
