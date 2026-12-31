import fc from "fast-check";
import { describe, expect, it } from "vitest";
import goldens from "./golden/attack-range.json";
import {
  castsAtConfidence, computeAttack, defenseMultiplier, displayAttackRange, getRuleset, hitModel, inferWatkFromDisplay,
  killChance, killCurve, levelGapMultiplier, meanCasts, masteryFactor, physicalRange, pierceMultiplier, primaryPerWatk,
  RULESET_V2_1_0, RULESET_V3_0_0,
  type AttackSpec, type CharacterInput, type MonsterInput, type SkillInfo, type WeaponType,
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
    const mean = meanCasts(hitModel(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 })!, MYEWOOD.hp);
    expect(mean).toBeGreaterThanOrEqual(r.main.castsToKill.best);
    expect(mean).toBeLessThanOrEqual(r.main.castsToKill.worst);
  });

  it("each later Iron Arrow target takes 80% of the one before", () => {
    const at = (targetIndex: number) => {
      const r = computeAttack(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30, targetIndex });
      if (!r.ok) throw new Error("attack failed");
      return r.main.mods.pierce;
    };
    expect([0, 1, 2, 5].map(at).map((x) => Math.round(x * 100))).toEqual([100, 80, 64, 33]);
  });

  it("when sources disagree on a multiplier, every reading is returned", () => {
    const two = structuredClone(RULESET_V3_0_0);
    two.weapons.staff.mult.swing!.push({ value: 2.2, source: "other", confidence: "model" });
    const mage = char({ weapon: "staff", stats: { STR: 4, DEX: 20, INT: 300, LUK: 30 }, totalWatk: 40, masteryLevel: 0 });
    const r = computeAttack(mage, MYEWOOD, two, { skillLevel: 1, meleeAction: "swing" });
    expect(r.ok && r.variants.length).toBe(1);
  });

  it("~4.4 DEX is worth 1 W.ATK at the user's stats", () => {
    const v = primaryPerWatk(char(), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 });
    expect(v).not.toBeNull();
    expect(v!).toBeGreaterThan(4.2);
    expect(v!).toBeLessThan(4.6);
  });
});

describe("swinging and stabbing", () => {
  const spear = char({ level: 50, weapon: "spear", stats: { STR: 230, DEX: 45, INT: 4, LUK: 4 }, totalWatk: 90, critRatePct: 5, critDamagePct: 120 });

  it("an ordinary attack swings 60% and stabs 40% of the time", () => {
    const w = (over: Partial<AttackSpec> = {}, c = spear) => {
      const r = computeAttack(c, MYEWOOD, RULESET_V3_0_0, { skillLevel: 1, ...over });
      if (!r.ok) throw new Error("attack failed");
      return r.main;
    };
    expect(w().terms.W).toBeCloseTo(2.3, 12); // 0.6 × 1.5 + 0.4 × 3.5
    expect(w().perHit.expected).toBeCloseTo(0.6 * w({ meleeAction: "swing" }).perHit.expected + 0.4 * w({ meleeAction: "stab" }).perHit.expected, 6);
    expect(w().perHit.min).toBe(w({ meleeAction: "swing" }).perHit.min);
    expect(w().perHit.maxCrit).toBe(w({ meleeAction: "stab" }).perHit.maxCrit);
  });

  it("the character window runs from the weaker MIN to the stronger MAX", () => {
    const both = displayAttackRange(spear, RULESET_V3_0_0);
    expect(both.min).toBe(displayAttackRange(spear, RULESET_V3_0_0, "swing").min);
    expect(both.max).toBe(displayAttackRange(spear, RULESET_V3_0_0, "stab").max);
    const { totalWatk: _w, ...rest } = spear;
    expect(inferWatkFromDisplay(rest, RULESET_V3_0_0, both)).toEqual([90]);
  });

  it("the kill chance of a mixed attack matches a simulation", () => {
    const m = hitModel(spear, MYEWOOD, RULESET_V3_0_0, { skillLevel: 1 })!;
    let seed = 1;
    const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    let ok = 0;
    for (let t = 0; t < 40000; t++) {
      let left = MYEWOOD.hp;
      for (let h = 0; h < 8; h++) {
        const x = rand() < m.parts[0]!.p ? m.parts[0]! : m.parts[1]!;
        left -= Math.floor(m.mod * (x.base + x.a * rand() + x.b * rand()) * (rand() < m.critRate ? m.critHit : 1));
      }
      if (left <= 0) ok++;
    }
    expect(Math.abs(killChance(m, MYEWOOD.hp, 8) - ok / 40000)).toBeLessThan(0.012);
  });

  it("fixed skills: Savage Blow stabs, Final Attack with a spear stabs, with a polearm swings", () => {
    const W = (id: number, weapon: WeaponType) => {
      const s: SkillInfo = { ...IRON_ARROW, id, projectile: false };
      const r = computeAttack({ ...spear, weapon }, MYEWOOD, RULESET_V3_0_0, { skill: s, skillLevel: 30 });
      return r.ok ? r.main.terms.W : null;
    };
    expect([W(4201003, "dagger"), W(1301000, "spear"), W(1301001, "polearm"), W(1301005, "spear")]).toEqual([2, 3.5, 3.5, 2.5]);
  });
});

describe("edges", () => {
  const casts = (over: Partial<CharacterInput>) => {
    const r = computeAttack(char(over), MYEWOOD, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 });
    if (!r.ok) throw new Error("attack failed");
    return r.main;
  };
  it("no crit at 0%, always a crit at 100%", () => {
    expect(casts({ critRatePct: 0 }).perHit.maxCrit).toBe(casts({ critRatePct: 0 }).perHit.maxNoCrit);
    const sure = casts({ critRatePct: 100 });
    expect(sure.perHit.min).toBe(Math.floor(637.978 * 1.8 * (100 / 120) * 1.57));
    expect(sure.castsToKill.worst).toBeLessThan(casts({}).castsToKill.worst);
    const knock: SkillInfo = { ...IRON_ARROW, id: 3001003, projectile: false };
    const r = computeAttack(char(), MYEWOOD, RULESET_V3_0_0, { skill: knock, skillLevel: 30 });
    expect(r.ok && r.main.mods.critExpected).toBeCloseTo(1.57, 12); // Power Knockback
  });
  it("small damage at low level: the chance matches a simulation", () => {
    const m = hitModel(char({ level: 10, weapon: "staff", stats: { STR: 4, DEX: 4, INT: 35, LUK: 15 }, totalMatk: 18, critRatePct: 5, critDamagePct: 120 }), { name: "x", level: 12, hp: 200, wdef: 0, mdef: 10 }, RULESET_V3_0_0,
      { skill: { ...IRON_ARROW, id: 2001002, kind: "magic", levels: [{ mad: 100, mastery: 10 }] }, skillLevel: 1 })!;
    let seed = 7;
    const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const n = castsAtConfidence(m, 200, 0.5);
    let ok = 0;
    for (let t = 0; t < 60000; t++) {
      let left = 200;
      for (let h = 0; h < n; h++) left -= Math.floor(m.mod * (m.parts[0]!.base + m.parts[0]!.a * rand()) * (rand() < m.critRate ? m.critHit : 1));
      if (left <= 0) ok++;
    }
    expect(Math.abs(killChance(m, 200, n) - ok / 60000)).toBeLessThan(0.01);
  });
  it("tough monsters: the curve covers the counts where the chance moves", () => {
    const m = hitModel(char(), { ...MYEWOOD, hp: 325400 }, RULESET_V3_0_0, { skill: IRON_ARROW, skillLevel: 30 })!;
    const c = killCurve(m, 325400);
    expect(c.casts).toContain(castsAtConfidence(m, 325400, 0.9));
    expect(c.casts.length).toBeLessThanOrEqual(12);
    expect(c.p[0]).toBeLessThan(0.2);
    expect(c.p.at(-1)).toBeGreaterThan(0.999);
    expect(Math.abs(meanCasts(m, 325400) - 325400 / casts({}).perCast.expected)).toBeLessThan(1);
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
      const r = computeAttack(c, { name: "x", level: mobLv, hp: 1000, wdef: def, mdef: 0 }, RULESET_V3_0_0, { skillLevel: 1 });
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
