import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyGain, castsAtConfidence, computeAttack, damageQuantile, gainEq, hitModel, killChance, killCurve,
  planScrolls, quickPlan, requirement, RULESET_V3_0_0, sumUniformCdf,
  type CharacterInput, type HitModel, type MonsterInput, type PlanItem, type SkillInfo,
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
      const y = m.mod * (m.base + m.a * rand() + m.b * rand()) * (rand() < m.critRate ? m.critHit : 1);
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

describe("requirement", () => {
  it("a goal that is already met needs nothing", () => {
    const req = requirement(char(), MYEWOOD, rs, spec, 50, 0.9, ["incWAT", "incDEX"])!;
    expect(req.need).toBe(0);
    expect(req.pNow).toBe(1);
  });

  it("adding exactly `need` W.ATK reaches the goal; a bit less does not", () => {
    const req = requirement(char(), MYEWOOD, rs, spec, 2, 0.9, ["incWAT", "incDEX", "incCRT"])!;
    expect(req.need).toBeGreaterThan(0);
    const after = hitModel(applyGain(char(), "incWAT", req.need + 0.05), MYEWOOD, rs, spec)!;
    const before = hitModel(applyGain(char(), "incWAT", Math.max(0, req.need - 0.6)), MYEWOOD, rs, spec)!;
    expect(killChance(after, MYEWOOD.hp, 2)).toBeGreaterThanOrEqual(0.899);
    expect(killChance(before, MYEWOOD.hp, 2)).toBeLessThan(0.9);
  });

  it("DEX weight is near the known 1 W.ATK ≈ 4.4 DEX, and crit is worthless for a guaranteed kill", () => {
    const req = requirement(char(), MYEWOOD, rs, spec, 2, 0.5, ["incWAT", "incDEX"])!;
    expect(1 / req.weights.incDEX!).toBeGreaterThan(3.0); // measured halfway to the goal, where W.ATK is higher
    expect(1 / req.weights.incDEX!).toBeLessThan(5.4);
    const sure = requirement(char(), MYEWOOD, rs, spec, 3, 1, ["incWAT", "incCRT"])!;
    expect(sure.weights.incCRT).toBe(0);
  });

  it("gainEq sums weighted gains", () => {
    expect(gainEq({ incWAT: 2, incDEX: 4 }, { incWAT: 1, incDEX: 0.25 })).toBeCloseTo(3, 12);
  });
});

// ---- planner ---------------------------------------------------------------

const opt = (id: number, p: number, eq: number, price: number) => ({ id, name: `s${id}`, p, eq, price });

describe("planner", () => {
  it("deterministic scrolls: exact cost, certain success", () => {
    const items: PlanItem[] = [{ key: "glove", slots: 5, options: [opt(1, 1, 1, 100)] }];
    const r = planScrolls(items, 3, { runs: 2000 });
    const cheap = r.strategies.find((s) => s.key === "cheap")!;
    expect(cheap.p).toBeCloseTo(1, 12);
    expect(cheap.cost).toBeCloseTo(300, 6);
    expect(cheap.sim.cost.p90).toBeCloseTo(300, 6);
    expect(cheap.sim.usage[0]!.p90).toBe(3);
  });

  it("hand-worked case: 60% +2 vs 100% +1 with 2 slots, need 2", () => {
    const items: PlanItem[] = [{ key: "glove", slots: 2, options: [opt(1, 0.6, 2, 50), opt(2, 1, 1, 100)] }];
    const r = planScrolls(items, 2, { runs: 4000, target: 0.8 });
    const safe = r.strategies.find((s) => s.key === "safe")!;
    const cheap = r.strategies.find((s) => s.key === "cheap")!;
    expect(safe.p).toBeCloseTo(1, 12); // 100% twice
    expect(safe.cost).toBeCloseTo(200, 6);
    expect(cheap.p).toBeCloseTo(0.84, 9); // 60%, and again if it fails
    expect(cheap.cost).toBeCloseTo(70, 6); // 50 + 0.4·50
  });

  it("budget plan never spends more than the budget and matches the safe plan when money is no issue", () => {
    const items: PlanItem[] = [
      { key: "glove", slots: 3, options: [opt(1, 0.6, 2, 2000), opt(2, 1, 1, 450)] },
      { key: "earring", slots: 4, options: [opt(3, 1, 0.23, 39), opt(4, 0.6, 0.46, 120)] },
    ];
    const rich = planScrolls(items, 3, { runs: 3000, budget: 1e9 });
    const safe = rich.strategies.find((s) => s.key === "safe")!;
    const bud = rich.strategies.find((s) => s.key === "budget")!;
    expect(bud.p).toBeCloseTo(safe.p, 6);
    const poor = planScrolls(items, 3, { runs: 3000, budget: 1500 });
    const b2 = poor.strategies.find((s) => s.key === "budget")!;
    expect(b2.sim.costAll.p90).toBeLessThanOrEqual(1500 + 1e-6);
    expect(b2.p).toBeLessThanOrEqual(safe.p + 1e-9);
  });

  it("the DP chance agrees with simulating its own policy", () => {
    const items: PlanItem[] = [
      { key: "glove", slots: 2, options: [opt(1, 0.6, 2, 2000), opt(2, 1, 1, 450), opt(5, 0.1, 3, 1000)] },
      { key: "overall", slots: 5, options: [opt(3, 1, 0.23, 85), opt(4, 0.6, 0.46, 452), opt(6, 0.1, 0.69, 29)] },
    ];
    const r = planScrolls(items, 2.5, { runs: 40000 });
    for (const s of r.strategies) expect(Math.abs(s.p - s.sim.pSuccess)).toBeLessThan(0.01);
  });

  it("property: the safe plan beats every fixed (non-adaptive) assignment of scrolls to slots", () => {
    fc.assert(fc.property(
      fc.array(fc.record({ p: fc.constantFrom(0.1, 0.6, 1), eq: fc.integer({ min: 1, max: 3 }), price: fc.integer({ min: 1, max: 9 }) }), { minLength: 1, maxLength: 3 }),
      fc.integer({ min: 1, max: 3 }),
      fc.integer({ min: 1, max: 6 }),
      (os, slots, need) => {
        const options = os.map((o, i) => opt(i + 1, o.p, o.eq, o.price));
        const items: PlanItem[] = [{ key: "x", slots, options }];
        const q = quickPlan(items, need, null)!;
        // Enumerate every fixed sequence of options for the slots.
        let bestFixed = 0;
        const rec = (k: number, dist: Map<number, number>) => {
          if (k === slots) {
            let p = 0;
            for (const [g, pr] of dist) if (g >= need) p += pr;
            bestFixed = Math.max(bestFixed, p);
            return;
          }
          for (const o of options) {
            const next = new Map<number, number>();
            for (const [g, pr] of dist) {
              next.set(g + o.eq, (next.get(g + o.eq) ?? 0) + pr * o.p);
              next.set(g, (next.get(g) ?? 0) + pr * (1 - o.p));
            }
            rec(k + 1, next);
          }
        };
        rec(0, new Map([[0, 1]]));
        expect(q.p).toBeGreaterThanOrEqual(bestFixed - 1e-9);
      },
    ), { numRuns: 60 });
  });

  it("an out-of-reach goal is reported as not feasible", () => {
    const items: PlanItem[] = [{ key: "glove", slots: 2, options: [opt(1, 1, 1, 100)] }];
    const r = planScrolls(items, 5, { runs: 100 });
    expect(r.feasible).toBe(false);
    expect(r.strategies).toHaveLength(0);
  });
});

import { parseMeso } from "../src/ui/planner";
describe("meso input", () => {
  it("reads the ways players write meso", () => {
    expect(parseMeso("5m")).toBe(5_000_000);
    expect(parseMeso("5tr")).toBe(5_000_000);
    expect(parseMeso("1,5b")).toBe(1_500_000_000);
    expect(parseMeso("1.5b")).toBe(1_500_000_000);
    expect(parseMeso("1 tỷ")).toBe(1_000_000_000);
    expect(parseMeso("450k")).toBe(450_000);
    expect(parseMeso("2.050.000")).toBe(2_050_000);
    expect(parseMeso("2,050,000")).toBe(2_050_000);
    expect(parseMeso("2,05m")).toBe(2_050_000);
    expect(parseMeso("abc")).toBeNull();
  });
});
