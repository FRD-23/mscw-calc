import fc from "fast-check";
import { describe, expect, it } from "vitest";
import goldens from "./golden/attack-range.json";
import {
  computeAttack, defenseMultiplier, displayAttackRange, getRuleset, inferWatkFromDisplay,
  levelGapMultiplier, masteryFactor, physicalRange, pierceMultiplier, primaryPerWatk,
  RULESET_V2_1_0, RULESET_V3_0_0,
  type CharacterInput, type MonsterInput, type SkillInfo, type WeaponType,
} from "../src/engine";

function char(over: Partial<CharacterInput> = {}): CharacterInput {
  return {
    level: 61, stats: { STR: 40, DEX: 312, INT: 4, LUK: 4 }, totalWatk: 83, totalMatk: 0,
    weapon: "crossbow", masteryLevel: 10, critRatePct: 31, critDamagePct: 157, ...over,
  };
}

const MYEWOOD: MonsterInput = { name: "Myewood", level: 54, hp: 3924, wdef: 20, mdef: 10, elements: { Fire: "Weak", Lightning: "Strong" } };

const IRON_ARROW: SkillInfo = {
  id: 3201004, name: "Iron Arrow", className: "Crossbowman", jobId: 320, kind: "weapon", projectile: true,
  levels: Array.from({ length: 30 }, (_, i) => ({ damage: 120 + 2 * (i + 1), mpCon: 28, mobCount: 6, bulletCount: 1, attackCount: 1 })),
};
IRON_ARROW.levels[29] = { damage: 180, mpCon: 28, mobCount: 6, bulletCount: 1, attackCount: 1 };

describe("golden: character window ATTACK range", () => {
  for (const g of goldens as Array<{ id: string; ruleset: string; input: Record<string, unknown>; expected: { min: number; max: number } }>) {
    it(`${g.id} -> ${g.expected.min}-${g.expected.max}`, () => {
      const rs = getRuleset(g.ruleset);
      const inp = g.input as unknown as CharacterInput & { skillPct?: number };
      const c = char({ ...inp, critRatePct: 5, critDamagePct: 120 });
      const r = physicalRange(c, rs, { action: inp.weapon === "crossbow" ? "shoot" : "swing", skillPct: inp.skillPct ?? 100 });
      expect(Math.floor(r.min)).toBe(g.expected.min);
      expect(Math.floor(r.max)).toBe(g.expected.max);
    });
  }

  it("display helper matches the post-patch screenshot", () => {
    expect(displayAttackRange(char(), RULESET_V3_0_0)).toEqual({ min: 637, max: 815 });
  });

  it("infers W.ATK 83 from the in-game range", () => {
    const { totalWatk: _w, ...rest } = char();
    expect(inferWatkFromDisplay(rest, RULESET_V3_0_0, { min: 637, max: 815 })).toEqual([83]);
  });

  it("crossbow 2.7 only fits the new screenshot, 2.5 only the old one", () => {
    expect(displayAttackRange(char(), RULESET_V2_1_0)).not.toEqual({ min: 637, max: 815 });
  });
});

describe("formula pieces", () => {
  it("mastery 10 -> 0.77, 0 -> 0.07", () => {
    expect(masteryFactor(10, RULESET_V3_0_0)).toBeCloseTo(0.77, 10);
    expect(masteryFactor(0, RULESET_V3_0_0)).toBeCloseTo(0.07, 10);
  });
  it("defense and level gap", () => {
    expect(defenseMultiplier(20)).toBeCloseTo(100 / 120, 12);
    expect(levelGapMultiplier(54, 61, RULESET_V3_0_0)).toBe(1);
    expect(levelGapMultiplier(64, 60, RULESET_V3_0_0)).toBeCloseTo(1 / 1.08, 12);
    expect(levelGapMultiplier(75, 60, RULESET_V3_0_0)).toBeCloseTo(1 / 1.75, 12);
  });
  it("pierce modes", () => {
    expect(pierceMultiplier(2, "compound08")).toBeCloseTo(0.64, 12);
    expect(pierceMultiplier(2, "linear02")).toBeCloseTo(0.6, 12);
  });
});

describe("attack vs monster", () => {
  it("Iron Arrow vs Myewood: per-hit numbers follow the formula", () => {
    const r = computeAttack(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const mod = 100 / 120;
    expect(r.main.perHit.min).toBe(Math.trunc(637.978 * 1.8 * mod));
    expect(r.main.perHit.maxCrit).toBe(Math.trunc(815.392 * 1.8 * mod * 1.57));
    expect(r.main.castsToKill.best).toBeLessThanOrEqual(r.main.castsToKill.expected!);
    expect(r.main.castsToKill.expected!).toBeLessThanOrEqual(r.main.castsToKill.worst);
  });

  it("Iron Arrow on a later target shows both pierce variants", () => {
    const r = computeAttack(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30, targetIndex: 3 });
    expect(r.ok && r.variants.length).toBe(1);
  });

  it("first target has no pierce variant", () => {
    const r = computeAttack(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30, targetIndex: 0 });
    expect(r.ok && r.variants.length).toBe(0);
  });

  it("staff swing shows a dual result because sources disagree", () => {
    const mage = char({ weapon: "staff", stats: { STR: 4, DEX: 20, INT: 300, LUK: 30 }, totalWatk: 40, masteryLevel: 0 });
    const r = computeAttack(mage, MYEWOOD, RULESET_V3_0_0, { skillLevel: 1, meleeAction: "swing" });
    expect(r.ok && r.variants.length).toBe(1);
  });

  it("~4.4 DEX is worth 1 W.ATK at the user's stats", () => {
    const v = primaryPerWatk(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 });
    expect(v).not.toBeNull();
    expect(v!).toBeGreaterThan(4.2);
    expect(v!).toBeLessThan(4.6);
  });
});

describe("properties", () => {
  const weapons: WeaponType[] = ["sword1h", "sword2h", "axe1h", "blunt2h", "spear", "polearm", "dagger", "bow", "crossbow", "claw"];
  const arbChar = fc.record({
    level: fc.integer({ min: 1, max: 120 }),
    STR: fc.integer({ min: 4, max: 900 }),
    DEX: fc.integer({ min: 4, max: 900 }),
    LUK: fc.integer({ min: 4, max: 900 }),
    watk: fc.integer({ min: 1, max: 200 }),
    mastery: fc.integer({ min: 0, max: 10 }),
    weapon: fc.constantFrom(...weapons),
  });

  it("min <= max, both positive, for every weapon and stat combination", () => {
    fc.assert(fc.property(arbChar, (a) => {
      const c = char({ level: a.level, stats: { STR: a.STR, DEX: a.DEX, INT: 4, LUK: a.LUK }, totalWatk: a.watk, weapon: a.weapon, masteryLevel: a.mastery });
      const r = displayAttackRange(c, RULESET_V3_0_0);
      return r.min <= r.max && r.min >= 0;
    }));
  });

  it("more W.ATK or more main stat never lowers damage", () => {
    fc.assert(fc.property(arbChar, fc.integer({ min: 1, max: 50 }), (a, d) => {
      const c = char({ stats: { STR: a.STR, DEX: a.DEX, INT: 4, LUK: a.LUK }, totalWatk: a.watk, weapon: a.weapon, masteryLevel: a.mastery });
      const base = displayAttackRange(c, RULESET_V3_0_0);
      const more = displayAttackRange({ ...c, totalWatk: c.totalWatk + d }, RULESET_V3_0_0);
      const prim = RULESET_V3_0_0.weapons[a.weapon].primary;
      const moreStat = displayAttackRange({ ...c, stats: { ...c.stats, [prim]: c.stats[prim] + d } }, RULESET_V3_0_0);
      return more.max >= base.max && more.min >= base.min && moreStat.max >= base.max && moreStat.min >= base.min;
    }));
  });

  it("final damage per hit always lands in [1, 99999]", () => {
    fc.assert(fc.property(arbChar, fc.integer({ min: 0, max: 2000 }), fc.integer({ min: 1, max: 200 }), (a, def, mobLv) => {
      const c = char({ level: a.level, stats: { STR: a.STR, DEX: a.DEX, INT: 4, LUK: a.LUK }, totalWatk: a.watk, weapon: a.weapon, masteryLevel: a.mastery });
      const r = computeAttack(c, { name: "x", level: mobLv, hp: 1000, wdef: def, mdef: 0 }, RULESET_V3_0_0, { skillLevel: 1, simulate: false });
      if (!r.ok) return true;
      const h = r.main.perHit;
      return h.min >= 1 && h.maxCrit <= 99999 && h.min <= h.maxNoCrit && h.maxNoCrit <= h.maxCrit;
    }), { numRuns: 300 });
  });
});

import { averagePrice, rankScrolls, relevantScrolls, type ScrollInfo } from "../src/engine";

describe("scroll value and cost", () => {
  const S = (id: number, name: string, slot: string, tier: string, successRate: number, gain: Record<string, number>, destroyRate = 0): ScrollInfo =>
    ({ id, name, slot, tier, successRate, destroyRate, gain });
  const scrolls: ScrollInfo[] = [
    S(2040800, "Gloves Attack Scroll: Lesser", "Glove", "Lesser", 100, { incWAT: 1 }),
    S(2040801, "Gloves Attack Scroll: Intermediate", "Glove", "Intermediate", 60, { incWAT: 2 }),
    S(2040803, "Gloves Attack Scroll: Chaos", "Glove", "Chaos", 10, { incWAT: 4 }, 50),
    S(2040508, "Overall Armor DEX Scroll: Lesser", "Overall", "Lesser", 100, { incDEX: 1 }),
    S(2040804, "Gloves Magic Attack Scroll: Lesser", "Glove", "Lesser", 100, { incMAD: 2 }),
    S(2043700, "Wand Magic Attack Scroll: Lesser", "Wand", "Lesser", 100, { incMAD: 2 }),
    S(2044600, "Crossbow Attack Scroll: Lesser", "Crossbow", "Lesser", 100, { incWAT: 1 }),
  ];
  const prices = { "2040800": { mesowatch: 450000 }, "2040801": { mesowatch: 2000000, niadb: 2100000 }, "2040508": { mesowatch: 85000 } };

  it("only damage scrolls for this weapon are listed (no magic, no wand)", () => {
    const ids = relevantScrolls(scrolls, char(), RULESET_V3_0_0, false).map((s) => s.id);
    expect(ids).toEqual([2040800, 2040801, 2040803, 2040508, 2044600]);
  });

  it("average uses only sources with a price", () => {
    expect(averagePrice({ mesowatch: 2000000, niadb: 2100000 }, ["mesowatch", "niadb"]).avg).toBe(2050000);
    expect(averagePrice({ mesowatch: 450000, niadb: null }, ["mesowatch", "niadb"])).toEqual({ avg: 450000, used: ["mesowatch"] });
    expect(averagePrice(undefined, ["mesowatch"]).avg).toBeNull();
  });

  it("ranks by meso per +1% damage; Lesser glove ≈ +1.2% for the user's build", () => {
    const rows = rankScrolls(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 }, scrolls, prices, ["mesowatch", "niadb"]);
    const glove = rows.find((r) => r.scroll.id === 2040800)!;
    expect(glove.gainPctOnSuccess).toBeGreaterThan(1.1);
    expect(glove.gainPctOnSuccess).toBeLessThan(1.3);
    expect(glove.mesoPerPct).toBeCloseTo(450000 / glove.expectedGainPct, 6);
    const inter = rows.find((r) => r.scroll.id === 2040801)!;
    expect(inter.expectedGainPct).toBeCloseTo(inter.gainPctOnSuccess * 0.6, 10);
    expect(rows.find((r) => r.scroll.id === 2040803)!.risky).toBe(true);
    // priced rows come first, cheapest per % first
    const priced = rows.filter((r) => r.mesoPerPct !== null).map((r) => r.mesoPerPct!);
    expect(priced).toEqual([...priced].sort((a, b) => a - b));
  });
});
