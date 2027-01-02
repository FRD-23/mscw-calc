import { describe, expect, it } from "vitest";
import skills from "../public/data/skills.json";
import { attackSkillsFor, JOBS } from "../src/classes";
import type { SkillData } from "../src/data";
import {
  actionOdds, breakdown, computeAttack, displayAttackRange, RULESET_V2_1_0, RULESET_V3_0_0 as rs, resolveAction,
  type AttackSpec, type CharacterInput, type MonsterInput, type SkillInfo, type WeaponType,
} from "../src/engine";

const char = (weapon: WeaponType, over: Partial<CharacterInput> = {}): CharacterInput => ({
  level: 55, stats: { STR: 60, DEX: 90, INT: 210, LUK: 300 }, totalWatk: 71, totalMatk: 88, weapon,
  masteryLevel: 10, critRatePct: 31, critDamagePct: 157, attackPower: 20, ...over,
});
const MOB: MonsterInput = { name: "Mob", level: 60, hp: 5000, wdef: 20, mdef: 15, elements: { Fire: "Weak", Ice: "Strong" } };

describe("breakdown agrees with the calculation it explains", () => {
  for (const job of JOBS) {
    for (const weapon of job.weapons) {
      it(`${job.label}, ${weapon}`, () => {
        for (const ruleset of [rs, RULESET_V2_1_0]) {
          for (const over of [{}, { attackPower: 0, masteryLevel: 0, critRatePct: 0 }, { level: 90, masteryLevel: 4 }] as Partial<CharacterInput>[]) {
            const c = char(weapon, over);
            const specs: AttackSpec[] = [{ skillLevel: 1 }, ...attackSkillsFor(job, skills as unknown as SkillData[], weapon).flatMap((skill) => [1, skill.levels.length].map((skillLevel) => ({ skill, skillLevel, targetIndex: 2 })))];
            for (const spec of specs) {
              const r = computeAttack(c, MOB, ruleset, spec);
              const b = breakdown(c, MOB, ruleset, spec);
              expect(!!b).toBe(r.ok);
              if (!r.ok || !b) continue;
              const h = r.main.perHit;
              const all = b.rolls;
              const label = `${spec.skill?.name ?? "basic"} ${weapon}`;
              expect(all.reduce((s, x) => s + x.p, 0), label).toBeCloseTo(1, 9);
              expect(Math.min(...all.map((x) => (b.critRate >= 1 ? x.crit : x.normal).min)), label).toBe(h.min);
              expect(Math.max(...all.map((x) => x.normal.max)), label).toBe(h.maxNoCrit);
              if (b.critRate > 0) expect(Math.max(...all.map((x) => x.crit.max)), label).toBe(h.maxCrit);
              if (h.min > 5) expect(all.reduce((s, x) => s + x.p * x.expected, 0), label).toBeCloseTo(h.expected, 6);
              for (const { points: q, raw, spell } of all) {
                if (q) { // the lines on screen must add up
                  for (const k of ["min", "max"] as const) {
                    expect(q.base[k] + q.fromMain[k] + q.second + q.attackPower * q.perAttackPower, label).toBeCloseTo(q.sum[k], 9);
                    expect((q.sum[k] * c.totalWatk) / q.perHit, label).toBeCloseTo(raw[k], 6);
                  }
                }
                if (spell) for (const k of ["min", "max"] as const) expect(spell.total * spell.bonus[k], label).toBeCloseTo(raw[k], 6);
              }
            }
          }
        }
      });
    }
  }
});

describe("worked out by hand", () => {
  const L7: SkillInfo = { id: 4001003, name: "Lucky Seven", className: "Rogue", jobId: 400, kind: "weapon", projectile: true, levels: [{ damage: 130, attackCount: 1, bulletCount: 2 }] };
  const sin = char("claw", { stats: { STR: 4, DEX: 80, INT: 4, LUK: 300 }, totalWatk: 70 });
  const soft: MonsterInput = { name: "Soft", level: 1, hp: 1000, wdef: 0, mdef: 0 };

  it("Lucky Seven: ×3 and half the LUK at worst, whatever Claw Mastery says; Attack Power counts twice", () => {
    for (const masteryLevel of [0, 10]) {
      const b = breakdown({ ...sin, masteryLevel }, soft, rs, { skill: L7, skillLevel: 1 })!;
      const q = b.rolls[0]!.points!;
      expect(q).toMatchObject({ W: 3, M: 0.5, main: 300, second: 84, perAttackPower: 2, perHit: 100, base: { min: 80, max: 100 }, fromMain: { min: 450, max: 900 } });
      expect(q.sum).toEqual({ min: 654, max: 1124 }); // 80+450+84+40, 100+900+84+40
      expect(b.rolls[0]!.normal).toEqual({ min: 595, max: 1022 }); // × 70 / 100 × 1.3
      expect(b.numbers.hitsPerCast).toBe(2);
    }
  });
  it("an ordinary throw: ×2.5 and 77% of the LUK, and the stat window shows it", () => {
    const b = breakdown({ ...sin, attackPower: 0 }, soft, rs, { skillLevel: 1 })!;
    expect(b.rolls[0]!.points).toMatchObject({ W: 2.5, main: 300, perHit: 100 });
    expect(b.rolls[0]!.normal).toEqual({ min: 519, max: 653 }); // (80+577.5+84)×0.7, (100+750+84)×0.7
    expect(displayAttackRange({ ...sin, attackPower: 0 }, rs)).toEqual({ min: 519, max: 653 });
  });
  it("a spear stabs at 3.5 two times in five and swings at 1.5 the rest", () => {
    const b = breakdown(char("spear"), soft, rs, { skillLevel: 1 })!;
    expect(b.rolls.map((r) => [r.action, r.p, r.points!.W])).toEqual([["swing", 0.6, 1.5], ["stab", 0.4, 3.5]]);
  });
  it("ranged weapons used up close: ×1 and 300 points per W.ATK; only a stab gets full Attack Power", () => {
    const shove: SkillInfo = { id: 3001003, name: "Power Knockback", className: "Archer", jobId: 300, kind: "weapon", projectile: false, levels: [{ damage: 180 }] };
    const disorder: SkillInfo = { id: 4001000, name: "Disorder", className: "Rogue", jobId: 400, kind: "weapon", projectile: false, levels: [{ damage: 100 }] };
    const kinds = (w: WeaponType, skill: SkillInfo) => actionOdds(rs, w, resolveAction(char(w), rs, { skill, skillLevel: 1 }));
    expect(kinds("bow", shove)).toEqual([{ action: "closeSwing", p: 1 }]);
    expect(kinds("crossbow", shove)).toEqual([{ action: "closeSwing", p: 0.5 }, { action: "closeStab", p: 0.5 }]);
    expect(kinds("claw", disorder)).toEqual([{ action: "closeStab", p: 1 }]);
    expect(kinds("dagger", disorder).map((x) => x.action)).toEqual(["swing", "stab"]);
    const [swing, stab] = breakdown(char("crossbow"), soft, rs, { skill: shove, skillLevel: 1 })!.rolls;
    expect(swing!.points).toMatchObject({ W: 1, perHit: 300, perAttackPower: 2, base: { min: 240, max: 300 } });
    expect(stab!.points).toMatchObject({ W: 1, perHit: 300, perAttackPower: 6 });
  });
  it("a spell: half the INT plus M.ATK, then INT once more", () => {
    const beam: SkillInfo = { id: 2201003, name: "Cold Beam", className: "I/L Wizard", jobId: 220, kind: "magic", projectile: false, levels: [{ mad: 180, mastery: 10 }] };
    const b = breakdown(char("wand", { stats: { STR: 4, DEX: 4, INT: 250, LUK: 30 }, totalMatk: 75 }), soft, rs, { skill: beam, skillLevel: 1 })!;
    expect(b.rolls[0]!.spell).toMatchObject({ halfInt: 125, matk: 75, total: 200 });
    expect(b.rolls[0]!.spell!.bonus.max).toBeCloseTo(3, 12); // 1 + 250/125
    expect(b.rolls[0]!.normal.max).toBe(1080); // 200 × 3 × 1.8
  });
});
