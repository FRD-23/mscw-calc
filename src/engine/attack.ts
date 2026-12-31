// One attack (basic attack or a skill) against one monster: per-hit damage,
// damage per cast and casts-to-kill. When sources disagree on a number (weapon
// multiplier, pierce falloff), every alternative is computed and returned as a
// variant, so the UI can warn and show both.

import {
  critHitMultiplier, defenseMultiplier, elementMultiplier, expectedCritMultiplier, finalClamp,
  hasAction, levelGapMultiplier, magicRange, physicalRange, pierceMultiplier,
  primaryAndSecondary, weaponMultipliers,
} from "./formulas";
import { T } from "./text";
import type {
  Action, CharacterInput, MonsterInput, PierceMode, Ruleset, SkillInfo, SkillOverride, Text,
} from "./types";

export interface AttackSpec {
  skill?: SkillInfo; // undefined = basic attack
  skillLevel: number; // 1-based
  meleeAction?: Action; // for melee skills/basic attack: swing, stab or mixed
  targetIndex?: number; // 0 = first target hit (pierce only)
  pierceMode?: PierceMode;
  multIndex?: number;
  simulate?: boolean; // run the Monte Carlo for expected casts (default true)
}

export interface AttackNumbers {
  label: Text; // which source combination produced these numbers
  rangeBeforeMods: { min: number; max: number; avg: number };
  mods: { defense: number; levelGap: number; element: number; pierce: number; critExpected: number; critHit: number };
  perHit: { min: number; avg: number; maxNoCrit: number; maxCrit: number; expected: number };
  hitsPerCast: number;
  perCast: { min: number; expected: number; max: number };
  castsToKill: { best: number; worst: number; expected: number | null; p90: number | null };
  mpCost: number;
  terms: Record<string, number>;
}

/**
 * The random model behind one hit, for exact probability maths (kill chances).
 * Raw damage before the monster = base + a·U1 + b·U2 with U1, U2 independent
 * uniform on [0, 1] (physical: the 0.8–1.0 roll and the mastery roll; magic:
 * one roll, b = 0). Each hit is then × mod, × critHit on a crit, truncated and
 * clamped to [cap.min, cap.max].
 */
export interface HitModel {
  base: number;
  a: number;
  b: number;
  mod: number;
  critRate: number; // 0..1
  critHit: number;
  hitsPerCast: number;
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

/** Pick the attack action from the skill type, overrides and weapon. */
export function resolveAction(char: CharacterInput, rs: Ruleset, spec: AttackSpec): { action: Action; warnings: Text[] } {
  const warnings: Text[] = [];
  const ov = resolveOverride(rs, spec.skill);
  if (ov.action) return { action: ov.action, warnings };
  const isRanged = RANGED.includes(char.weapon);
  if (spec.skill?.projectile) {
    if (!isRanged) warnings.push(T(`${spec.skill.name} cần cung, nỏ hoặc vuốt (claw).`, `${spec.skill.name} needs a bow, crossbow or claw.`));
    return { action: "shoot", warnings };
  }
  if (!spec.skill && isRanged) return { action: "shoot", warnings };
  const wanted = spec.meleeAction ?? "mixed";
  if (hasAction(rs, char.weapon, wanted)) return { action: wanted, warnings };
  return { action: hasAction(rs, char.weapon, "stab") ? "stab" : "swing", warnings };
}

/** Why this attack cannot be made with this weapon; null when it can. */
function weaponProblem(char: CharacterInput, rs: Ruleset, spec: AttackSpec): Text | null {
  if (spec.skill?.kind === "magic" || hasAction(rs, char.weapon, resolveAction(char, rs, spec).action)) return null;
  const weapon = rs.weapons[char.weapon].label;
  const name = spec.skill?.name;
  return T(`${name ?? "Đánh thường"} không dùng được với ${weapon}.`, `${name ?? "The basic attack"} cannot be used with ${weapon}.`);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Built {
  range: { min: number; max: number; avg: number; terms: Record<string, number> };
  sample: (rand: () => number) => number;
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
  let sample: Built["sample"];
  let a: number;
  let b: number;
  if (isMagic) {
    if (!lv.mad) return T("Skill này không có chỉ số Basic Attack trong dữ liệu client.", "This skill has no Basic Attack value in the client data.");
    range = magicRange(char, rs, lv.mad, lv.mastery ?? 0);
    const r = range;
    sample = (rand) => r.min + (r.max - r.min) * rand();
    a = r.max - r.min;
    b = 0;
  } else {
    const skillPct = spec.skill ? lv.damage ?? 0 : 100;
    if (spec.skill && !skillPct) return T("Skill này không gây damage trực tiếp (hoặc thiếu dữ liệu % damage).", "This skill deals no direct damage (or its damage % is missing).");
    const { action } = resolveAction(char, rs, spec);
    range = physicalRange(char, rs, {
      action, skillPct, weaponMult: ov.weaponMult, fixedMastery: ov.fixedMastery, multIndex,
    });
    const t = range.terms;
    const { primary, secondary } = primaryAndSecondary(char, rs);
    const c = rs.constants;
    const ap = (char.attackPower ?? 0) / t.apDiv!;
    // Kept exactly as before so the seeded Monte Carlo gives the same numbers.
    sample = (rand) => {
      const B = c.minBase + (c.maxBase - c.minBase) * rand();
      const Q = primary * t.M! + (primary - primary * t.M!) * rand();
      return t.S! * char.totalWatk * (B + (Q * t.W! + secondary) / t.statDiv! + ap);
    };
    a = t.S! * char.totalWatk * (c.maxBase - c.minBase);
    b = (t.S! * char.totalWatk * primary * (1 - t.M!) * t.W!) / t.statDiv!;
  }

  const defense = defenseMultiplier(isMagic ? monster.mdef : monster.wdef);
  const levelGap = levelGapMultiplier(monster.level, char.level, rs);
  const element = elementMultiplier(monster, isMagic ? ov.element : undefined, rs);
  const pierce = ov.pierce ? pierceMultiplier(spec.targetIndex ?? 0, pierceMode) : 1;
  const mod = defense * levelGap * element * pierce;
  const critHit = critHitMultiplier(char.critDamagePct);
  const critExpected = expectedCritMultiplier(char.critRatePct, char.critDamagePct);
  const critRate = Math.max(0, Math.min(100, char.critRatePct)) / 100;
  const hitsPerCast = Math.max(1, lv.attackCount ?? 1) * Math.max(1, lv.bulletCount ?? 1);

  return {
    range,
    sample,
    model: { base: range.min, a, b, mod, critRate, critHit, hitsPerCast, cap: rs.constants.cap },
    mods: { defense, levelGap, element, pierce, critExpected, critHit },
    lv,
  };
}

function compute(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec,
  multIndex: number, pierceMode: PierceMode, label: Text,
): AttackNumbers | Text {
  const built = build(char, monster, rs, spec, multIndex, pierceMode);
  if ("vi" in built) return built;
  const { range, sample, mods, lv, model } = built;
  const mod = mods.defense * mods.levelGap * mods.element * mods.pierce;
  const { critHit, critExpected } = mods;
  const critRate = model.critRate;

  const perHit = {
    min: finalClamp(range.min * mod, rs),
    avg: range.avg * mod,
    maxNoCrit: finalClamp(range.max * mod, rs),
    maxCrit: finalClamp(range.max * mod * critHit, rs),
    expected: range.avg * mod * critExpected,
  };
  const hitsPerCast = model.hitsPerCast;
  const perCast = {
    min: perHit.min * hitsPerCast,
    expected: perHit.expected * hitsPerCast,
    max: perHit.maxCrit * hitsPerCast,
  };

  const hp = Math.max(1, monster.hp);
  const best = Math.ceil(hp / Math.max(1, perCast.max));
  const worst = Math.ceil(hp / Math.max(1, perCast.min));

  // Monte Carlo for the expected number of casts. Skipped when a kill needs too
  // many hits to simulate quickly (bosses); the UI then shows HP / expected.
  let expected: number | null = null;
  let p90: number | null = null;
  const hitsNeededRough = hp / Math.max(1, perHit.expected);
  if (spec.simulate !== false && hitsNeededRough <= 2000) {
    const rand = mulberry32(12345);
    const trials = 2000;
    const casts: number[] = [];
    for (let t = 0; t < trials; t++) {
      let left = hp;
      let n = 0;
      while (left > 0 && n < 100000) {
        n++;
        for (let h = 0; h < hitsPerCast && left > 0; h++) {
          const crit = rand() < critRate;
          left -= finalClamp(sample(rand) * mod * (crit ? critHit : 1), rs);
        }
      }
      casts.push(n);
    }
    casts.sort((x, y) => x - y);
    expected = casts.reduce((s, x) => s + x, 0) / trials;
    p90 = casts[Math.floor(trials * 0.9)] ?? null;
  }

  return {
    label,
    rangeBeforeMods: { min: range.min, max: range.max, avg: range.avg },
    mods,
    perHit,
    hitsPerCast,
    perCast,
    castsToKill: { best, worst, expected, p90 },
    mpCost: lv.mpCon ?? 0,
    terms: range.terms,
  };
}

/** The random model of the main variant (first multiplier, first pierce rule). */
export function hitModel(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): HitModel | null {
  const ov = resolveOverride(rs, spec.skill);
  if (ov.unsupported) return null;
  if (char.totalWatk <= 0 && spec.skill?.kind !== "magic") return null;
  if (weaponProblem(char, rs, spec)) return null;
  const built = build(char, monster, rs, spec, 0, rs.constants.pierceFalloff[0]!.value);
  return "vi" in built ? null : built.model;
}

export function computeAttack(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec): AttackResult {
  const ov = resolveOverride(rs, spec.skill);
  if (ov.unsupported) return { ok: false, reason: ov.unsupported };
  if (char.totalWatk <= 0 && spec.skill?.kind !== "magic") return { ok: false, reason: T("W.ATK phải lớn hơn 0.", "W.ATK must be above 0.") };
  const problem = weaponProblem(char, rs, spec);
  if (problem) return { ok: false, reason: problem };

  const { action, warnings } = spec.skill?.kind === "magic"
    ? { action: "magic" as const, warnings: [] as Text[] }
    : resolveAction(char, rs, spec);

  const pierceModes = ov.pierce && (spec.targetIndex ?? 0) > 0 ? rs.constants.pierceFalloff : [rs.constants.pierceFalloff[0]!];
  const mults = spec.skill?.kind === "magic" || ov.weaponMult !== undefined
    ? [{ value: 0, source: "", confidence: "published" as const }]
    : weaponMultipliers(rs, char.weapon, action as Action);

  const results: AttackNumbers[] = [];
  mults.forEach((m, mi) => {
    pierceModes.forEach((p) => {
      const vi: string[] = [];
      const en: string[] = [];
      if (mults.length > 1) { vi.push(`W ${m.value} (${m.source})`); en.push(`W ${m.value} (${m.source})`); }
      if (pierceModes.length > 1) {
        const rule = p.value === "compound08" ? "0.8^i" : null;
        vi.push(`xuyên: ${rule ?? "−20%/mục tiêu"} (${p.source})`);
        en.push(`pierce: ${rule ?? "−20% per target"} (${p.source})`);
      }
      const label = vi.length ? T(vi.join(", "), en.join(", ")) : MAIN_LABEL;
      const r = compute(char, monster, rs, spec, mi, p.value, label);
      if ("vi" in r) return;
      results.push(r);
    });
  });
  if (results.length === 0) {
    const r = compute(char, monster, rs, spec, 0, pierceModes[0]!.value, MAIN_LABEL);
    return { ok: false, reason: "vi" in r ? r : T("Không tính được.", "Could not compute.") };
  }

  if (mults.length > 1) {
    const list = mults.map((m) => `${m.value} (${m.source})`).join(" vs ");
    warnings.push(T(`Các nguồn lệch nhau về hệ số vũ khí: ${list}. Đang hiện cả hai.`, `Sources disagree on the weapon multiplier: ${list}. Both are shown.`));
  }
  for (const m of mults) {
    if (m.confidence !== "verified" && m.confidence !== "published" && m.value) {
      warnings.push(T(`Hệ số ${m.value} (${m.source}) mới ở mức "${m.confidence}", chưa đối chiếu trong game.`, `Multiplier ${m.value} (${m.source}) is only "${m.confidence}", not yet checked in game.`));
    }
  }
  if (ov.pierce && pierceModes.length > 1 && (spec.targetIndex ?? 0) > 0) {
    warnings.push(T("Cách giảm damage khi xuyên chưa được xác nhận: hiện cả hai cách tính.", "How pierce damage falls off is not confirmed: both rules are shown."));
  }
  if (ov.note) warnings.push(ov.note);
  return { ok: true, main: results[0]!, variants: results.slice(1), warnings, action };
}
