import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyGain, axisWeights, castsAtConfidence, computeAttack, damageQuantile, gainEq, hitModel, killChance, killChanceByScale, killCurve,
  levelUp, meanHit, needReport, planReport, planScrolls, RULESET_V3_0_0, sumUniformCdf,
  type CharacterInput, type HitModel, type MonsterInput, type PlanInput, type PlanItem, type SkillInfo,
} from "../src/engine";

const rs = RULESET_V3_0_0;

function char(over: Partial<CharacterInput> = {}): CharacterInput {
  return {
    level: 61, stats: { STR: 40, DEX: 312, INT: 4, LUK: 4 }, totalWatk: 83, totalMatk: 0,
    weapon: "crossbow", masteryLevel: 10, critRatePct: 31, critDamagePct: 157, ...over,
  };
}
const MYEWOOD: MonsterInput = { name: "Myewood", level: 54, hp: 3924, wdef: 20, mdef: 10 };
const IRON_ARROW: SkillInfo = {
  id: 3201004, name: "Iron Arrow", className: "Crossbowman", jobId: 320, kind: "weapon", projectile: true,
  levels: Array.from({ length: 30 }, () => ({ damage: 180, mpCon: 28, mobCount: 6, bulletCount: 1, attackCount: 1 })),
};
const spec = { skill: IRON_ARROW, skillLevel: 30 };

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

/** Brute-force Monte Carlo of the same hit model, independent of the grid code. */
function mcKill(m: HitModel, hp: number, casts: number, trials = 60000): number {
  const rand = mulberry32(7);
  let ok = 0;
  for (let t = 0; t < trials; t++) {
    let left = hp;
    for (let h = 0; h < casts * m.hitsPerCast; h++) {
      const y = m.mod * (m.parts[0]!.base + m.parts[0]!.a * rand() + m.parts[0]!.b * rand()) * (rand() < m.critRate ? m.critHit : 1);
      left -= Math.trunc(Math.max(m.cap.min, Math.min(m.cap.max, y)));
    }
    if (left <= 0) ok++;
  }
  return ok / trials;
}

describe("sum of two uniforms", () => {
  it("is a proper CDF: 0 → 0, a+b → 1, symmetric, non-decreasing", () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 100, noNaN: true }), fc.double({ min: 0.01, max: 100, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (a, b, f) => {
      const x = f * (a + b);
      const F = sumUniformCdf(x, a, b);
      expect(F).toBeGreaterThanOrEqual(0);
      expect(F).toBeLessThanOrEqual(1);
      expect(F + sumUniformCdf(a + b - x, a, b)).toBeCloseTo(1, 9);
      expect(sumUniformCdf(x + 0.01, a, b)).toBeGreaterThanOrEqual(F - 1e-12);
    }));
    expect(sumUniformCdf(0, 3, 5)).toBe(0);
    expect(sumUniformCdf(8, 3, 5)).toBe(1);
    expect(sumUniformCdf(4, 0, 8)).toBeCloseTo(0.5, 12); // plain uniform
  });
});

describe("kill chance", () => {
  const m = hitModel(char(), MYEWOOD, rs, spec)!;

  it("matches a brute-force Monte Carlo of the same model", () => {
    for (const casts of [1, 2, 3]) {
      const exact = killChance(m, MYEWOOD.hp, casts);
      expect(Math.abs(exact - mcKill(m, MYEWOOD.hp, casts))).toBeLessThan(0.012);
    }
  });

  it("agrees with the engine's own casts-to-kill bounds", () => {
    const r = computeAttack(char(), MYEWOOD, rs, spec);
    if (!r.ok) throw new Error("attack failed");
    const { best, worst } = r.main.castsToKill;
    expect(killChance(m, MYEWOOD.hp, worst)).toBe(1);
    if (best > 1) expect(killChance(m, MYEWOOD.hp, best - 1)).toBe(0);
    const curve = killCurve(m, MYEWOOD.hp);
    expect(curve.casts[0]).toBe(best);
    expect(curve.p[curve.p.length - 1]).toBeGreaterThan(0.9999);
    for (let i = 1; i < curve.p.length; i++) expect(curve.p[i]!).toBeGreaterThanOrEqual(curve.p[i - 1]!);
  });

  it("confidence 100% uses the smallest hit exactly", () => {
    const r = computeAttack(char(), MYEWOOD, rs, spec);
    if (!r.ok) throw new Error("attack failed");
    expect(damageQuantile(m, 3, 1)).toBe(r.main.perHit.min * 3);
    expect(castsAtConfidence(m, MYEWOOD.hp, 1)).toBe(r.main.castsToKill.worst);
  });

  it("the 50% threshold sits near the expected damage", () => {
    const r = computeAttack(char(), MYEWOOD, rs, spec);
    if (!r.ok) throw new Error("attack failed");
    const median = damageQuantile(m, 4, 0.5);
    expect(Math.abs(median / (r.main.perCast.expected * 4) - 1)).toBeLessThan(0.02);
  });
});

describe("what a stat is worth", () => {
  it("DEX is near the known 1 W.ATK ≈ 4.4 DEX", () => {
    const w = axisWeights(char(), MYEWOOD, rs, spec, 3, { incWAT: 10, incDEX: 20, incCRT: 5 });
    expect(1 / w.incDEX!).toBeGreaterThan(3.6);
    expect(1 / w.incDEX!).toBeLessThan(5);
    expect(w.incCRT).toBeGreaterThan(0);
  });

  it("scaling all damage gives the same chance as adding the W.ATK", () => {
    const m = hitModel(char(), MYEWOOD, rs, spec)!;
    const by = killChanceByScale(m, MYEWOOD.hp, 3);
    const more = hitModel(applyGain(char(), "incWAT", 10), MYEWOOD, rs, spec)!;
    expect(by(93 / 83)).toBeCloseTo(killChance(more, MYEWOOD.hp, 3), 2);
    expect(by(1)).toBeCloseTo(killChance(m, MYEWOOD.hp, 3), 6);
    expect(by(0)).toBe(0);
    expect(by(50)).toBe(1);
  });

  it("gainEq sums weighted gains", () => {
    expect(gainEq({ incWAT: 2, incDEX: 4 }, { incWAT: 1, incDEX: 0.25 })).toBeCloseTo(3, 12);
  });
});

// ---- planner ---------------------------------------------------------------

const opt = (id: number, p: number, gain: Record<string, number>, price: number) => ({ id, name: `s${id}`, p, gain, price });
const GLOVE: PlanItem = { key: "glove", slots: 5, options: [opt(1, 1, { incWAT: 1 }, 400_000), opt(2, 0.6, { incWAT: 2 }, 2_600_000), opt(3, 0.1, { incWAT: 3 }, 60_000), opt(4, 1, { incCRT: 1 }, 45_000)] };
const OVERALL: PlanItem = { key: "overall", slots: 10, options: [opt(5, 1, { incDEX: 1 }, 55_000), opt(6, 0.6, { incDEX: 2 }, 450_000)] };
const WEAPON: PlanItem = { key: "weapon", slots: 7, options: [opt(7, 1, { incWAT: 1 }, 60_000), opt(8, 0.6, { incWAT: 2 }, 200_000), opt(9, 0.1, { incWAT: 4 }, 30_000)] };
const ask = (over: Partial<PlanInput> = {}): PlanInput => ({ char: char(), monster: MYEWOOD, spec, casts: 3, goal: 0.9, items: [GLOVE, OVERALL], budget: null, ...over });
const chanceWith = (gains: Record<string, number>, casts = 3) => {
  let c = char();
  for (const [k, v] of Object.entries(gains)) c = applyGain(c, k as "incWAT", v);
  return killChance(hitModel(c, MYEWOOD, rs, spec)!, MYEWOOD.hp, casts);
};

describe("planner", () => {
  it("guaranteed scrolls: exact cost and exact chance", () => {
    const p = planScrolls(ask({ items: [{ key: "glove", slots: 5, options: [opt(1, 1, { incWAT: 1 }, 100)] }] }), rs)!;
    expect(p.levels.length).toBeGreaterThan(0);
    for (const l of p.levels) {
      const n = l.gains.incWAT!;
      expect(l.cost.mean).toBeCloseTo(100 * n, 6);
      expect(l.cost.max).toBeCloseTo(l.cost.mean, 6);
      expect(l.chance).toBeCloseTo(chanceWith({ incWAT: n }), 9);
      expect(l.usage[0]!.p90).toBe(Math.round(n));
    }
    expect(p.levels.at(-1)!.gains.incWAT).toBeCloseTo(5, 9);
    expect(p.ceiling).toBeCloseTo(chanceWith({ incWAT: 5 }), 9);
  });

  it("stops at the cheapest plan that reaches the goal", () => {
    const items: PlanItem[] = [{ key: "weapon", slots: 15, options: [opt(1, 1, { incWAT: 1 }, 100)] }];
    for (const goal of [0.5, 0.6, 0.7]) {
      const p = planScrolls(ask({ items, goal }), rs)!;
      const l = p.levels[p.best]!;
      expect(p.best).toBe(p.goalAt);
      expect(l.chance).toBeGreaterThanOrEqual(goal - 5e-4);
      expect(chanceWith({ incWAT: Math.round(l.gains.incWAT!) - 1 })).toBeLessThan(goal);
    }
  });

  it("levels cost more and kill more, step by step, and stay under the ceiling", () => {
    const p = planScrolls(ask({ items: [GLOVE, OVERALL, WEAPON] }), rs)!;
    expect(p.levels.length).toBeGreaterThan(2);
    p.levels.forEach((l, i) => {
      expect(l.chance).toBeGreaterThan(i ? p.levels[i - 1]!.chance : p.now);
      if (i) expect(l.cost.mean).toBeGreaterThan(p.levels[i - 1]!.cost.mean);
      expect(l.chance).toBeLessThanOrEqual(p.ceiling + 1e-9);
      expect(l.low).toBeLessThanOrEqual(l.high);
      expect(l.usage.length).toBeGreaterThan(0);
      expect(l.ends.reduce((s, e) => s + e.w, 0)).toBeCloseTo(1, 9);
    });
  });

  it("a goal out of reach still gives a plan that helps (never 0% for 0 meso)", () => {
    const p = planScrolls(ask({ casts: 2, goal: 0.99 }), rs)!;
    expect(p.goalAt).toBe(-1);
    expect(p.best).toBeGreaterThanOrEqual(0);
    expect(p.levels[p.best]!.chance).toBeGreaterThan(p.now);
    expect(p.levels[p.best]!.cost.mean).toBeGreaterThan(0);
  });

  it("nothing to do: no slots, no prices, or already killing every time", () => {
    for (const items of [[], [{ ...GLOVE, slots: 0 }], [{ ...GLOVE, options: [] }], [{ ...GLOVE, options: [opt(1, 1, { incWAT: 1 }, NaN)] }]]) {
      const p = planScrolls(ask({ items }), rs)!;
      expect(p.levels).toHaveLength(0);
      expect(p.best).toBe(-1);
      expect(p.now).toBeGreaterThan(0);
    }
    const done = planScrolls(ask({ casts: 50 }), rs)!;
    expect(done.now).toBe(1);
    expect(done.levels).toHaveLength(0);
  });

  it("a budget is never exceeded, and more budget never kills less", () => {
    let last = 0;
    for (const budget of [40_000, 150_000, 600_000, 2_000_000, 8_000_000]) {
      const p = planScrolls(ask({ items: [GLOVE, OVERALL, WEAPON], goal: 0.99, budget }), rs)!;
      if (p.best < 0) { expect(budget).toBeLessThan(45_000); continue; }
      const l = p.levels[p.best]!;
      if (p.capped) expect(l.cost.max).toBeLessThanOrEqual(budget + 1e-6);
      else expect(l.cost.p90).toBeLessThanOrEqual(budget + 1e-6);
      expect(l.chance).toBeGreaterThanOrEqual(last - 0.01);
      last = l.chance;
    }
    expect(last).toBeGreaterThan(0.6);
  });

  it("property: no fixed choice of scrolls per slot is much better for the same meso", () => {
    fc.assert(fc.property(
      fc.array(fc.record({ p: fc.constantFrom(0.1, 0.6, 1), v: fc.integer({ min: 1, max: 6 }), price: fc.integer({ min: 1, max: 9 }) }), { minLength: 1, maxLength: 3 }),
      fc.integer({ min: 1, max: 3 }),
      (os, slots) => {
        const options = os.map((o, i) => opt(i + 1, o.p, { incWAT: o.v }, o.price * 1000));
        const p = planScrolls(ask({ items: [{ key: "x", slots, options }], goal: 1 }), rs)!;
        const top = p.levels.at(-1)?.chance ?? p.now;
        const rec = (k: number, dist: Map<number, number>): number => {
          if (k === slots) return [...dist].reduce((s, [g, pr]) => s + pr * chanceWith({ incWAT: g }), 0);
          return Math.max(...options.map((o) => {
            const next = new Map<number, number>();
            for (const [g, pr] of dist) {
              next.set(g + o.gain.incWAT!, (next.get(g + o.gain.incWAT!) ?? 0) + pr * o.p);
              next.set(g, (next.get(g) ?? 0) + pr * (1 - o.p));
            }
            return rec(k + 1, next);
          }));
        };
        expect(top).toBeGreaterThanOrEqual(rec(0, new Map([[0, 1]])) - 0.015); // 2,000 runs: about 1 point of noise
      },
    ), { numRuns: 25 });
  });

  it("the report picks a number of casts by itself and shows the counts around it", () => {
    const r = planReport({ input: ask({ casts: 0 }) }, rs)!;
    expect(r.casts90Now).toBe(4);
    expect(r.plan.casts).toBe(3);
    const row = r.rows.find((x) => x.casts === 3)!;
    expect(row.now).toBe(r.plan.now);
    expect(row.after).toEqual(r.plan.levels.map((l) => l.chance));
    expect(r.rows.map((x) => x.casts)[0]).toBe(2);
  });
});

import { parseMeso } from "../src/ui/planner";
describe("meso input", () => {
  it("reads the ways players write meso", () => {
    expect(parseMeso("5m")).toBe(5_000_000);
    expect(parseMeso("5tr")).toBe(5_000_000);
    expect(parseMeso("5")).toBe(5_000_000); // nobody plans with 5 meso
    expect(parseMeso("1,5b")).toBe(1_500_000_000);
    expect(parseMeso("1.5b")).toBe(1_500_000_000);
    expect(parseMeso("1 tỷ")).toBe(1_000_000_000);
    expect(parseMeso("1 tỉ")).toBe(1_000_000_000);
    expect(parseMeso("450k")).toBe(450_000);
    expect(parseMeso("450000")).toBe(450_000);
    expect(parseMeso("2.050.000")).toBe(2_050_000);
    expect(parseMeso("2,050,000")).toBe(2_050_000);
    expect(parseMeso("2,05m")).toBe(2_050_000);
    expect(parseMeso("abc")).toBeNull();
  });
});

describe("needReport: what would N casts take?", () => {
  const GLOVE: PlanItem = { key: "glove", slots: 5, options: [{ id: 1, name: "60%", p: 0.6, price: 400_000, gain: { incWAT: 2 } }, { id: 2, name: "100%", p: 1, price: 900_000, gain: { incWAT: 1 } }] };
  const WEAPON: PlanItem = { key: "weapon", slots: 7, options: [{ id: 3, name: "w60%", p: 0.6, price: 150_000, gain: { incWAT: 2, incDEX: 1 } }] };
  const input: PlanInput = { char: char(), monster: MYEWOOD, spec, casts: 3, goal: 0.9, items: [GLOVE], budget: null };
  const r = needReport({ input, fresh: [GLOVE, WEAPON], main: "DEX" }, rs)!;
  const P = (c: CharacterInput, n: number) => killChance(hitModel(c, MYEWOOD, rs, spec)!, MYEWOOD.hp, n);

  it("lists every count from 1 to the one that already works", () => {
    const reach = castsAtConfidence(hitModel(char(), MYEWOOD, rs, spec)!, MYEWOOD.hp, 0.9);
    expect(r.rows.map((x) => x.casts)).toEqual(Array.from({ length: reach }, (_, i) => i + 1));
    expect(r.rows.at(-1)).toMatchObject({ atk: 0, stat: 0, levels: 0, cost: 0 });
    for (const x of r.rows) expect(x.now).toBeCloseTo(P(char(), x.casts), 9);
  });
  it("finds the smallest amount of each stat: one less is not enough", () => {
    for (const x of r.rows.filter((y) => y.atk !== 0)) {
      const near = 0.9 - 5e-4;
      expect(P(char({ totalWatk: 83 + x.atk! }), x.casts)).toBeGreaterThanOrEqual(near);
      expect(P(char({ totalWatk: 82 + x.atk! }), x.casts)).toBeLessThan(near);
      expect(P(applyGain(char(), "incDEX", x.stat!), x.casts)).toBeGreaterThanOrEqual(near);
      expect(P(applyGain(char(), "incDEX", x.stat! - 1), x.casts)).toBeLessThan(near);
      if (x.levels !== null) {
        expect(P(levelUp(char(), x.levels, "DEX"), x.casts)).toBeGreaterThanOrEqual(near);
        expect(P(levelUp(char(), x.levels - 1, "DEX"), x.casts)).toBeLessThan(near);
      } else expect(P(levelUp(char(), 100 - 61, "DEX"), x.casts)).toBeLessThan(near);
    }
  });
  it("scrolls: same answer as the planner, and free slots never do worse", () => {
    for (const [items, cost, top] of [[[GLOVE], r.rows[2]!.cost, r.rows[2]!.top], [[GLOVE, WEAPON], r.fresh!.cost, r.fresh!.top]] as const) {
      const p = planScrolls({ ...input, items: [...items] }, rs)!;
      if (cost !== null) expect(p.levels[p.goalAt]!.cost.mean).toBeCloseTo(cost, 0);
      else expect(p.goalAt).toBeLessThan(0);
      expect(top).toBeGreaterThanOrEqual(r.rows[2]!.now);
    }
    expect(r.fresh!.top).toBeGreaterThanOrEqual(r.rows[2]!.top - 0.01);
  });
  it("says so when scrolls cannot get there, without claiming a price", () => {
    expect(r.rows[0]).toMatchObject({ casts: 1, cost: null });
    expect(r.rows[0]!.top).toBeLessThan(0.9);
  });
});

describe("planScrolls: most damage, full budget, scrolls chosen by hand", () => {
  // real prices of Dec 30: GFA against glove crit
  const GFA = { id: 11, name: "GFA 60%", p: 0.6, price: 2_600_000, gain: { incWAT: 2 } };
  const GFA100 = { id: 12, name: "GFA 100%", p: 1, price: 410_000, gain: { incWAT: 1 } };
  const CRIT = { id: 13, name: "crit 60%", p: 0.6, price: 189_000, gain: { incCRT: 2 } };
  const G: PlanItem = { key: "glove", slots: 2, options: [GFA, GFA100, CRIT] };
  const O: PlanItem = { key: "overall", slots: 6, options: [{ id: 21, name: "DEX 60%", p: 0.6, price: 300_000, gain: { incDEX: 2 } }, { id: 22, name: "DEX 100%", p: 1, price: 55_000, gain: { incDEX: 1 } }] };
  const dmg = (over: Partial<PlanInput> = {}) => planScrolls({ char: char(), monster: MYEWOOD, spec, casts: 3, goal: 2, items: [G, O], budget: null, objective: "damage", spend: "most", ...over }, rs)!;
  const ids = (p: ReturnType<typeof dmg>) => new Set(p.levels[p.best]!.usage.map((u) => u.id));
  const D = (g: Record<string, number>) => meanHit(hitModel(Object.entries(g).reduce((c, [k, v]) => applyGain(c, k as "incWAT", v), char()), MYEWOOD, rs, spec)!);

  it("the average hit matches the attack calculation", () => {
    const r = computeAttack(char(), MYEWOOD, rs, spec);
    if (!r.ok) throw new Error("no attack");
    expect(D({}) / (r.main.perHit.expected * r.main.hitRate)).toBeCloseTo(1, 2);
  });
  it("without a limit it takes the scroll that adds most damage per slot: GFA, not crit", () => {
    const p = dmg();
    expect(ids(p)).toEqual(new Set([11, 21]));
    expect(p.best).toBe(p.levels.length - 1);
    // the average over luck is close to the damage of the average stats: 2 × 1.2 W.ATK, 6 × 1.2 DEX
    expect(p.damage!.now + p.levels[p.best]!.chance * p.damage!.span).toBeCloseTo(D({ incWAT: 2.4, incDEX: 7.2 }), -1);
  });
  it("more budget never hits softer, and each budget is used and kept", () => {
    let last = 0;
    for (const budget of [150_000, 500_000, 1_500_000, 3_000_000, 6_000_000, 20_000_000]) {
      const l = dmg({ budget }).levels[dmg({ budget }).best]!;
      expect(l.cost.max).toBeLessThanOrEqual(budget);
      expect(l.chance).toBeGreaterThanOrEqual(last - 0.01);
      last = l.chance;
    }
  });
  it("best value stops earlier than no limit", () => {
    const p = dmg({ spend: "worth" });
    expect(p.best).toBe(p.worth);
    expect(p.levels[p.best]!.cost.mean).toBeLessThan(dmg().levels.at(-1)!.cost.mean / 2);
  });
  it("a scroll chosen by hand goes on every slot, for either goal", () => {
    for (const objective of ["damage", "kill"] as const) {
      const p = dmg({ objective, goal: objective === "damage" ? 2 : 0.99, casts: 2, items: [{ ...G, options: [GFA], must: true }, O] });
      for (const l of p.levels) expect(l.usage.find((u) => u.id === 11)!.mean).toBeCloseTo(2, 6);
      expect(p.best).toBeGreaterThanOrEqual(0);
    }
  });
});
