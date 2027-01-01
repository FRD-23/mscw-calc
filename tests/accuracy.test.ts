import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { accuracyRule, JOBS } from "../src/classes";
import {
  accuracyFor, applyUpgrade, baseAccuracy, castsAtConfidence, computeAttack, expToNext, hitChance, hitModel, killChance, killCurve, levelUp, meanCasts, minHit, planReport, RULESET_V3_0_0 as rs,
  type CharacterInput, type MonsterInput,
} from "../src/engine";

const job = (id: number) => accuracyRule(JOBS.find((j) => j.id === id)!);
const stats = (o = {}) => ({ STR: 4, DEX: 4, INT: 4, LUK: 4, ...o });
const mob = (o: Partial<MonsterInput> = {}): MonsterInput => ({ name: "x", level: 20, hp: 2000, wdef: 10, mdef: 10, eva: 20, ...o });
const char = (o: Partial<CharacterInput> = {}): CharacterInput => ({
  level: 30, stats: stats({ DEX: 120, STR: 20 }), totalWatk: 60, totalMatk: 0, weapon: "bow", masteryLevel: 5, critRatePct: 20, critDamagePct: 140,
  accuracy: { ...job(310), bonus: 0 }, ...o,
});
const spec = { skillLevel: 1 };

describe("accuracy", () => {
  it("matches the worked examples of NiaDB and ms-classic.com", () => {
    expect(baseAccuracy(30, stats({ DEX: 30 }), job(100))).toBe(49); // Warrior, 30 DEX, 4 LUK
    expect(baseAccuracy(15, stats({ INT: 87, LUK: 5 }), job(200))).toBe(46);
    expect(baseAccuracy(20, stats({ INT: 108, LUK: 12 }), job(200))).toBe(54);
  });

  it("needs the ACC NiaDB lists to never miss", () => {
    expect(accuracyFor(1, 15, { level: 15, eva: 9 })).toBe(31); // Bubbling
    expect(accuracyFor(1, 20, { level: 20, eva: 13 })).toBe(44); // Stirge
  });

  it("property: more accuracy or level never hurts, AVOID 0 is always hit", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 99 }), fc.integer({ min: 1, max: 99 }), fc.integer({ min: 0, max: 80 }), (acc, lv, level, eva) => {
      const p = hitChance(acc, lv, { level, eva });
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      expect(hitChance(acc + 5, lv, { level, eva })).toBeGreaterThanOrEqual(p - 1e-9);
      expect(hitChance(acc, lv + 1, { level, eva })).toBeGreaterThanOrEqual(p - 1e-9);
      expect(hitChance(acc, lv, { level, eva: 0 })).toBe(1);
    }));
  });
});

describe("misses in the kill chance", () => {
  const sure = hitModel({ ...char(), accuracy: undefined }, mob(), rs, spec)!;
  it("no accuracy rule = never misses", () => expect(sure.hitRate).toBe(1));

  it("agrees with a simulation", () => {
    const m = { ...sure, hitRate: 0.7 };
    let seed = 7;
    const rnd = () => { // mulberry32
      seed = (seed + 0x6d2b79f5) >>> 0;
      let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const roll = () => {
      if (rnd() >= m.hitRate) return 0;
      const part = m.parts[0]!;
      return Math.floor(m.mod * (part.base + part.a * rnd() + part.b * rnd()) * (rnd() < m.critRate ? m.critHit : 1));
    };
    for (const n of [6, 9, 12]) {
      const hp = 900;
      let won = 0;
      for (let i = 0; i < 60000; i++) { let t = 0; for (let k = 0; k < n; k++) t += roll(); if (t >= hp) won++; }
      expect(Math.abs(killChance(m, hp, n) - won / 60000), `${n} casts`).toBeLessThan(0.008);
    }
  });

  it("one-shot kills follow the hit chance exactly", () => {
    const m = { ...sure, hitRate: 0.6 };
    const hp = minHit(m); // any landed hit kills
    expect(killChance(m, hp, 1)).toBeCloseTo(0.6, 3);
    expect(killChance(m, hp, 2)).toBeCloseTo(1 - 0.4 ** 2, 3);
    expect(meanCasts(m, hp)).toBeCloseTo(1 / 0.6, 2);
    expect(castsAtConfidence(m, hp, 0.9)).toBe(3);
    expect(Number.isFinite(killCurve(m, hp).casts.at(-1)!)).toBe(true);
  });

  it("long fights (bosses) take 1/hit chance as many casts", () => {
    const m = { ...sure, hitRate: 0.5 };
    expect(meanCasts(m, 200000) / meanCasts(sure, 200000)).toBeCloseTo(2, 1);
  });

  it("a monster that cannot be hit never dies, and nothing crashes", () => {
    const c = char({ accuracy: { ...job(310), bonus: -200 } });
    const m = hitModel(c, mob(), rs, spec)!;
    expect(m.hitRate).toBe(0);
    expect(killChance(m, 100, 50)).toBe(0);
    expect(castsAtConfidence(m, 100, 0.9)).toBe(Infinity);
    expect(killCurve(m, 100).casts).toEqual([]);
    expect(planReport({ input: { char: c, monster: mob(), spec, casts: 0, goal: 0.9, items: [], budget: null }, boosts: [] }, rs)).toBeNull();
  });

  it("average damage per cast counts misses, damage per hit does not", () => {
    const a = computeAttack(char({ accuracy: { ...job(310), bonus: 0 } }), mob({ level: 32, eva: 22 }), rs, spec);
    if (!a.ok) throw new Error();
    expect(a.main.hitRate).toBeGreaterThan(0);
    expect(a.main.hitRate).toBeLessThan(1);
    expect(a.main.perCast.expected).toBeCloseTo(a.main.perHit.expected * a.main.hitsPerCast * a.main.hitRate, 6);
  });
});

describe("levels", () => {
  it("EXP table matches NiaDB's list", () => {
    const list: Record<number, number> = { 1: 15, 5: 135, 6: 372, 10: 1716, 29: 83720, 30: 95700, 49: 655200, 50: 709716, 51: 748608, 52: 789631, 60: 1209994, 61: 1276301, 62: 1346242, 70: 2062925, 80: 3517093, 88: 5389449, 89: 5684790, 90: 11938059, 91: 25069923, 99: 9482161548 };
    for (const [l, exp] of Object.entries(list)) expect(expToNext(Number(l)), `level ${l}`).toBe(exp);
    expect(expToNext(100)).toBeNull();
  });

  it("in-game stat window, lv64 Crossbowman: 1,097,046 EXP shows as 73%; Accuracy 131 is 128 plus gear", () => {
    expect(Math.floor((1097046 / expToNext(64)!) * 100)).toBe(73);
    expect(baseAccuracy(64, stats({ STR: 40, DEX: 327 }), job(320))).toBe(128);
  });

  it("a level adds 5 AP and accuracy, and closes the gap", () => {
    const c = levelUp(char(), 2, "DEX");
    expect(c.level).toBe(32);
    expect(c.stats.DEX).toBe(130);
    const high = mob({ level: 34, eva: 21 });
    expect(hitModel(c, high, rs, spec)!.hitRate).toBeGreaterThan(hitModel(char(), high, rs, spec)!.hitRate);
    expect(hitModel(applyUpgrade(char(), { label: "", stats: { DEX: 20 } }), high, rs, spec)!.hitRate).toBeGreaterThan(hitModel(char(), high, rs, spec)!.hitRate);
  });
});
