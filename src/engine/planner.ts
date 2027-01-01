// Scroll planner: with these slots, how much faster can this build kill?
//
// Two goals. "damage": the most damage per hit, whatever the monster's HP. "kill":
// the chance to kill the monster within N casts *after* scrolling,
// averaged over how the scrolls turn out. It never collapses to zero the way
// "chance to reach an exact number of W.ATK" does, partial progress counts, and
// crit scrolls get their fair value.
//
// 1. axisWeights(): what +1 of every stat is worth in attack points (W.ATK, or
//    M.ATK for spells) around the build the plan ends up with.
// 2. A dynamic programme over (slot, attack points gained so far) picks the
//    scroll for every slot given the results so far; a failed scroll still uses
//    its slot. For an exchange rate of λ meso per unit of kill chance it
//    minimises spent + λ·(1 − chance). Sweeping λ walks the best trade-offs from
//    "spend nothing" to "spend whatever helps".
// 3. Each trade-off is replayed thousands of times for its cost spread and
//    shopping list, and its result is corrected with exact kill chances of the
//    real stats, because one attack-point axis is only an approximation.
// 4. knee(): the point after which each further percent gets much dearer.
// Chaos-type scrolls (can destroy the item) are left out by the caller.

import { hitModel, type AttackSpec, type HitModel } from "./attack";
import { castsAtConfidence, damageQuantile, killChance, killChanceByScale } from "./killchance";
import { LEVEL_CAP, levelUp } from "./leveling";
import type { CharacterInput, MonsterInput, Ruleset, StatName } from "./types";

export type GainKey = "incWAT" | "incMAD" | "incSTR" | "incDEX" | "incINT" | "incLUK" | "incCRT" | "incCRD";
export const GAIN_KEYS: GainKey[] = ["incWAT", "incMAD", "incSTR", "incDEX", "incINT", "incLUK", "incCRT", "incCRD"];

const STAT: Partial<Record<GainKey, StatName>> = { incSTR: "STR", incDEX: "DEX", incINT: "INT", incLUK: "LUK" };

export function applyGain(char: CharacterInput, key: GainKey, amount: number): CharacterInput {
  if (!amount) return char;
  const stat = STAT[key];
  if (stat) return { ...char, stats: { ...char.stats, [stat]: char.stats[stat] + amount } };
  if (key === "incWAT") return { ...char, totalWatk: char.totalWatk + amount };
  if (key === "incMAD") return { ...char, totalMatk: char.totalMatk + amount };
  if (key === "incCRT") return { ...char, critRatePct: Math.min(100, char.critRatePct + amount) };
  return { ...char, critDamagePct: char.critDamagePct + amount };
}

export function applyGains(char: CharacterInput, gains: Record<string, number>): CharacterInput {
  let c = char;
  for (const [k, v] of Object.entries(gains)) c = applyGain(c, k as GainKey, v);
  return c;
}

export type Weights = Partial<Record<GainKey, number>>;
export type Axis = "incWAT" | "incMAD";
export const axisOf = (spec: AttackSpec): Axis => (spec.skill?.kind === "magic" ? "incMAD" : "incWAT");

const axisTotal = (c: CharacterInput, axis: Axis) => (axis === "incMAD" ? Math.floor(c.stats.INT / 2) + c.totalMatk : c.totalWatk);

/**
 * Attack points per +1 of each stat for the chance to kill within `casts` at
 * this build: `steps` says how much of each stat the plan could add, and the
 * answer is how many attack points raise the chance by as much. When the chance
 * is about 0% or 100% there is nothing to compare, so the damage reached 5% or
 * 95% of the time is used instead.
 */
export function axisWeights(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec, casts: number, steps: Weights): Weights {
  const axis = axisOf(spec);
  const out: Weights = { [axis]: 1 };
  const hp = Math.max(1, monster.hp);
  const m = hitModel(char, monster, rs, spec);
  if (!m) return out;
  const now = killChance(m, hp, casts);
  const total = axisTotal(char, axis);
  const conf = Math.min(0.95, Math.max(0.05, now));
  const reached = damageQuantile(m, casts, conf);
  const byScale = killChanceByScale(m, hp, casts);
  for (const [k, s] of Object.entries(steps) as Array<[GainKey, number]>) {
    if (k === axis || !(s > 0)) continue;
    const x = hitModel(applyGain(char, k, s), monster, rs, spec);
    if (!x) continue;
    const p = killChance(x, hp, casts);
    if (now > 0.002 && p < 0.998) {
      let lo = 1;
      let hi = 1.5;
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (byScale(mid) < p) lo = mid; else hi = mid; }
      out[k] = p > now + 1e-9 ? ((lo - 1) * total) / s : 0;
    } else out[k] = reached > 0 ? Math.max(0, ((damageQuantile(x, casts, conf) / reached - 1) * total) / s) : 0;
  }
  return out;
}

/** Damage of an average hit, crits and misses included (truncation and the damage cap left out). */
export function meanHit(m: HitModel): number {
  const base = m.parts.reduce((s, x) => s + x.p * (x.base + (x.a + x.b) / 2), 0);
  return m.hitRate * m.mod * base * (1 + m.critRate * (m.critHit - 1));
}

/** Like axisWeights, but comparing what each stat adds to an average hit. */
export function damageWeights(char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec, steps: Weights): Weights {
  const axis = axisOf(spec);
  const out: Weights = { [axis]: 1 };
  const m = hitModel(char, monster, rs, spec);
  const now = m ? meanHit(m) : 0;
  if (!(now > 0)) return out;
  for (const [k, s] of Object.entries(steps) as Array<[GainKey, number]>) {
    const x = k === axis || !(s > 0) ? null : hitModel(applyGain(char, k, s), monster, rs, spec);
    if (x) out[k] = Math.max(0, ((meanHit(x) / now - 1) * axisTotal(char, axis)) / s);
  }
  return out;
}

/** Attack points a scroll adds on success, under these weights. */
export function gainEq(gain: Record<string, number>, weights: Weights): number {
  let s = 0;
  for (const [k, v] of Object.entries(gain)) s += (weights[k as GainKey] ?? 0) * v;
  return s;
}

// ---- planner -------------------------------------------------------------

export interface PlanOption {
  id: number;
  name: string;
  p: number; // success chance 0..1
  price: number; // meso per scroll
  gain: Record<string, number>; // stats on success
}
export interface PlanItem {
  key: string;
  slots: number;
  options: PlanOption[];
  must?: boolean; // the reader chose the scroll: use it on every slot
}

export interface PlanInput {
  char: CharacterInput;
  monster: MonsterInput;
  spec: AttackSpec;
  casts: number;
  goal: number; // wanted chance to kill within `casts`, 0..1
  items: PlanItem[];
  budget: number | null; // never spend more than this
  objective?: "kill" | "damage"; // default "kill"; for "damage" every chance below is a share of the most damage the slots could add
  spend?: "worth" | "most"; // when the goal is out of reach: stop where it gets dear (default), or go as far as scrolls and budget allow
  onlyIfReachable?: boolean; // stop early when not even perfect luck reaches the goal
}

export interface Usage {
  item: string;
  id: number;
  name: string;
  price: number;
  p: number;
  mean: number; // scrolls used on average
  p90: number; // buy this many to run short only 1 time in 10
}

/** One way to scroll, from "a little" to "whatever helps". */
export interface PlanLevel {
  chance: number; // chance to kill within N casts after scrolling, averaged over the scrolls' luck
  low: number; // … in the unluckiest tenth of runs (its upper end)
  high: number; // … in the luckiest tenth (its lower end)
  cost: { mean: number; p90: number; max: number };
  order: string[]; // item keys in the order they are scrolled
  usage: Usage[];
  gains: Record<string, number>; // average stats added
  ends: Array<{ w: number; gains: Record<string, number> }>; // how it can turn out, unlucky to lucky (weights add up to 1)
}

export interface ScrollPlan {
  casts: number;
  now: number; // chance to kill within `casts` now
  ceiling: number; // … if every slot got its strongest scroll and every scroll worked
  weights: Weights; // around the level worth stopping at
  axis: Axis;
  levels: PlanLevel[]; // cheapest first, each better than the ones before
  goalAt: number; // index of the cheapest level that reaches the goal; -1 = none does, or no level is needed
  best: number; // index of the level to follow; -1 = nothing worth buying (or affordable)
  worth: number; // index of the level after which each further bit gets much dearer
  capped: boolean; // the budget, not the goal, decided `best`
  damage: { now: number; span: number } | null; // objective "damage": average hit now, and what a level of 1 would add
}

const LEVELS = 240;

interface Compiled {
  items: Array<PlanItem & { units: number[]; eq: number[] }>;
  f: Float64Array; // kill chance at each level of attack points gained
  u: number; // attack points per level
}

interface Policy { order: number[]; seq: number[]; pick: (k: number, l: number) => number; P: number; C: number }

const sequence = (cp: Compiled, order: number[]) => order.flatMap((i) => new Array<number>(cp.items[i]!.slots).fill(i));

/** Exact DP for one item order at λ meso per unit of kill chance. */
function solve(cp: Compiled, order: number[], lambda: number): Policy {
  const seq = sequence(cp, order);
  const W = LEVELS + 1;
  let P = Float64Array.from(cp.f);
  let C = new Float64Array(W);
  let nP = new Float64Array(W);
  let nC = new Float64Array(W);
  const act = new Int8Array(seq.length * W).fill(-1);
  for (let k = seq.length - 1; k >= 0; k--) {
    const it = cp.items[seq[k]!]!;
    for (let l = 0; l < W; l++) {
      let bp = P[l]!;
      let bc = C[l]!;
      let ba = -1;
      let bv = it.must ? Infinity : bc - lambda * bp;
      for (let j = 0; j < it.options.length; j++) {
        const o = it.options[j]!;
        const lj = Math.min(LEVELS, l + it.units[j]!);
        const p = o.p * P[lj]! + (1 - o.p) * P[l]!;
        const c = o.price + o.p * C[lj]! + (1 - o.p) * C[l]!;
        const v = c - lambda * p;
        if (v < bv - 1e-6) { bp = p; bc = c; ba = j; bv = v; }
      }
      nP[l] = bp;
      nC[l] = bc;
      act[k * W + l] = ba;
    }
    [P, nP] = [nP, P];
    [C, nC] = [nC, C];
  }
  return { order, seq, pick: (k, l) => act[k * W + l]!, P: P[0]!, C: C[0]! };
}

/**
 * Best average kill chance while never spending more than the budget (part of
 * the DP state). Called with `want`, the smallest part of the budget that gets there.
 */
function solveBudget(cp: Compiled, order: number[], budget: number): (want?: number) => Policy {
  const B = 100;
  const seq = sequence(cp, order);
  const W = LEVELS + 1;
  const B1 = B + 1;
  const unit = budget / B;
  const cost = cp.items.map((it) => it.options.map((o) => Math.ceil(o.price / unit - 1e-9)));
  let P = new Float64Array(W * B1);
  let nP = new Float64Array(W * B1);
  for (let l = 0; l < W; l++) P.fill(cp.f[l]!, l * B1, (l + 1) * B1);
  const act = new Int8Array(seq.length * W * B1).fill(-1);
  for (let k = seq.length - 1; k >= 0; k--) {
    const it = cp.items[seq[k]!]!;
    const cu = cost[seq[k]!]!;
    for (let l = 0; l < W; l++) {
      for (let b = 0; b < B1; b++) {
        let bp = P[l * B1 + b]!;
        let ba = -1;
        let forced = it.must;
        for (let j = 0; j < it.options.length; j++) {
          const left = b - cu[j]!;
          if (left < 0) continue;
          const o = it.options[j]!;
          const p = o.p * P[Math.min(LEVELS, l + it.units[j]!) * B1 + left]! + (1 - o.p) * P[l * B1 + left]!;
          if (forced || p > bp + 1e-6) { bp = p; ba = j; forced = false; } // a millionth of a chance is not worth meso
        }
        nP[l * B1 + b] = bp;
        act[(k * W + l) * B1 + b] = ba;
      }
    }
    [P, nP] = [nP, P];
  }
  return (want) => {
    const enough = want === undefined ? -1 : P.subarray(0, B1).findIndex((x) => x >= want);
    const start = enough < 0 ? B : enough;
    let left = start;
    const pick = (k: number, l: number): number => {
      if (k === 0) left = start; // a new run
      const j = act[(k * W + l) * B1 + left]!;
      if (j >= 0) left -= cost[seq[k]!]![j]!;
      return j;
    };
    return { order, seq, pick, P: P[start]!, C: NaN };
  };
}

function permutations(n: number): number[][] {
  const out: number[][] = [];
  const a = Array.from({ length: n }, (_, i) => i);
  const rec = (k: number) => {
    if (k === n) { out.push([...a]); return; }
    for (let i = k; i < n; i++) {
      [a[k], a[i]] = [a[i]!, a[k]!];
      rec(k + 1);
      [a[k], a[i]] = [a[i]!, a[k]!];
    }
  };
  rec(0);
  return out;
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

const at = (sorted: ArrayLike<number>, q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;

/** Replay a policy many times: cost spread, scrolls used, and the exact kill chance of the results. */
function replay(cp: Compiled, pol: Policy, exact: (gains: Record<string, number>) => number, runs: number): PlanLevel {
  const rand = mulberry32(20261231);
  const keys = [...new Set(cp.items.flatMap((it) => it.options.flatMap((o) => Object.keys(o.gain))))];
  const costs = new Float64Array(runs);
  const used = new Map<string, Uint8Array>();
  // Runs that end with the same successes end with the same stats.
  const ends = new Map<string, { n: number; eq: number; gains: Record<string, number> }>();
  for (let r = 0; r < runs; r++) {
    let l = 0;
    let eq = 0;
    let sure = true;
    const hit: string[] = [];
    for (let k = 0; k < pol.seq.length; k++) {
      const i = pol.seq[k]!;
      const j = pol.pick(k, l);
      if (j < 0) continue;
      const it = cp.items[i]!;
      const o = it.options[j]!;
      costs[r]! += o.price;
      const id = `${i}:${j}`;
      let n = used.get(id);
      if (!n) used.set(id, n = new Uint8Array(runs));
      n[r]!++;
      if (o.p < 1) sure = false;
      if (o.p >= 1 || rand() < o.p) { l = Math.min(LEVELS, l + it.units[j]!); eq += it.eq[j]!; hit.push(id); }
    }
    if (sure && runs > 1) return replay(cp, pol, exact, 1); // nothing random: every run is this one
    const key = hit.sort().join();
    const e = ends.get(key);
    if (e) { e.n++; continue; }
    const gains: Record<string, number> = {};
    for (const id of hit) {
      const [i, j] = id.split(":").map(Number) as [number, number];
      for (const [g, v] of Object.entries(cp.items[i]!.options[j]!.gain)) gains[g] = (gains[g] ?? 0) + v;
    }
    ends.set(key, { n: 1, eq, gains });
  }

  // The DP's chance per attack point, plus how far it is off on the results that matter most.
  const chanceAt = (eq: number) => {
    const x = Math.min(LEVELS, eq / cp.u);
    const i = Math.min(LEVELS - 1, Math.floor(x));
    return cp.f[i]! + (cp.f[i + 1]! - cp.f[i]!) * (x - i);
  };
  const list = [...ends.values()].sort((a, b) => b.n - a.n);
  const sample = list.length <= 16 ? list : list.filter((_, i) => i < 8 || i % Math.ceil(list.length / 8) === 0);
  let off = 0;
  let weight = 0;
  const truth = new Map(sample.map((e) => {
    const t = exact(e.gains);
    off += e.n * (t - chanceAt(e.eq));
    weight += e.n;
    return [e, t] as const;
  }));
  off /= weight;
  const chances = list.map((e) => ({ n: e.n, gains: e.gains, p: Math.min(1, Math.max(0, truth.get(e) ?? chanceAt(e.eq) + off)) })).sort((a, b) => a.p - b.p);
  const luck = (q: number) => { let c = 0; for (const x of chances) { c += x.n; if (c >= q * runs) return x; } return chances.at(-1)!; };

  const usage: Usage[] = [...used].map(([id, n]) => {
    const [i, j] = id.split(":").map(Number) as [number, number];
    const { key } = cp.items[i]!;
    const o = cp.items[i]!.options[j]!;
    return { item: key, id: o.id, name: o.name, price: o.price, p: o.p, mean: n.reduce((s, x) => s + x, 0) / runs, p90: at(Uint8Array.from(n).sort(), 0.9) };
  }).sort((a, b) => b.mean * b.price - a.mean * a.price);
  const sorted = Float64Array.from(costs).sort();
  return {
    chance: chances.reduce((s, x) => s + x.n * x.p, 0) / runs,
    low: luck(0.1).p,
    high: luck(0.9).p,
    cost: { mean: costs.reduce((s, x) => s + x, 0) / runs, p90: at(sorted, 0.9), max: sorted[runs - 1]! },
    order: pol.order.map((i) => cp.items[i]!.key),
    usage,
    gains: Object.fromEntries(keys.map((g) => [g, list.reduce((s, e) => s + e.n * (e.gains[g] ?? 0), 0) / runs])),
    ends: chances.length <= 5 ? chances.map((e) => ({ w: e.n / runs, gains: e.gains })) : [0.1, 0.3, 0.5, 0.7, 0.9].map((q) => ({ w: 0.2, gains: luck(q).gains })),
  };
}

/** The point farthest above the straight line from "nothing" to "everything": after it, each percent gets much dearer. */
export function knee(points: Array<{ cost: number; chance: number }>, now: number): number {
  const top = points.at(-1);
  if (!top || top.chance <= now) return -1;
  let best = -1;
  let far = 0;
  points.forEach((p, i) => {
    const d = (p.chance - now) / (top.chance - now) - p.cost / top.cost;
    if (d > far + 1e-9 || (i === points.length - 1 && best < 0)) { far = d; best = i; }
  });
  return best;
}

/** Six points a reader can tell apart: the ends, the ones asked for, and evenly spread ones between. */
function spread<T>(points: T[], chance: (p: T) => number, must: number[], max = 6): T[] {
  const keep = new Set([0, points.length - 1, ...must].filter((i) => i >= 0 && i < points.length));
  while (keep.size < Math.min(max, points.length)) {
    let gap = 0.01;
    let add = -1;
    points.forEach((p, i) => {
      if (keep.has(i)) return;
      const lo = Math.max(...[...keep].filter((x) => x < i));
      const hi = Math.min(...[...keep].filter((x) => x > i));
      const d = Math.min(chance(p) - chance(points[lo]!), chance(points[hi]!) - chance(p));
      if (d > gap) { gap = d; add = i; }
    });
    if (add < 0) break;
    keep.add(add);
  }
  return [...keep].sort((x, y) => x - y).map((i) => points[i]!);
}

/** Chance to kill within `casts` once a level is done, averaged over how it can turn out. */
export function chanceAfter(level: PlanLevel, char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec, casts: number): number {
  return level.ends.reduce((s, e) => {
    const m = hitModel(applyGains(char, e.gains), monster, rs, spec);
    return s + e.w * (m ? killChance(m, Math.max(1, monster.hp), casts) : 0);
  }, 0);
}

export function planScrolls(input: PlanInput, rs: Ruleset, runs = 1200): ScrollPlan | null {
  const { char, monster, spec, casts, budget, goal } = input;
  const m0 = hitModel(char, monster, rs, spec);
  if (!m0) return null;
  const hp = Math.max(1, monster.hp);
  const axis = axisOf(spec);
  const items = input.items.map((it) => ({ ...it, slots: Math.max(0, Math.min(20, Math.floor(it.slots))) })).filter((it) => it.slots > 0);
  const memo = new Map<string, number>();
  const damage = input.objective === "damage";
  const d0 = meanHit(m0);
  let span = 1; // set below, once the strongest outcome is known
  const value = (m: HitModel): number => (damage ? (meanHit(m) - d0) / span : killChance(m, hp, casts));
  const exact = (gains: Record<string, number>): number => {
    const key = Object.entries(gains).sort(([a], [b]) => (a < b ? -1 : 1)).join();
    let p = memo.get(key);
    if (p === undefined) {
      const m = hitModel(applyGains(char, gains), monster, rs, spec);
      memo.set(key, p = m ? value(m) : 0);
    }
    return p;
  };
  const now = exact({});
  const plan: ScrollPlan = { casts, now, ceiling: now, weights: { [axis]: 1 }, axis, levels: [], goalAt: -1, best: -1, worth: -1, capped: false, damage: null };
  const forced = items.some((it) => it.must);

  // How much of each stat the slots could add on average: the scale at which stats are compared.
  const steps: Weights = {};
  for (const it of items) {
    const best: Weights = {};
    for (const o of it.options) for (const [k, v] of Object.entries(o.gain) as Array<[GainKey, number]>) if (GAIN_KEYS.includes(k)) best[k] = Math.max(best[k] ?? 0, o.p * v * it.slots);
    for (const [k, v] of Object.entries(best) as Array<[GainKey, number]>) steps[k] = (steps[k] ?? 0) + v;
  }

  // Everything in attack points along one axis, exact around `anchor` (stats a plan ends up adding).
  const compile = (anchor: Record<string, number>): { cp: Compiled; weights: Weights; anchor: Record<string, number> } | null => {
    const there = applyGains(char, anchor);
    const weights = damage ? damageWeights(there, monster, rs, spec, steps) : axisWeights(there, monster, rs, spec, casts, steps);
    const kept = items.map((it) => ({ ...it, options: it.options.filter((o) => o.p > 0 && o.price >= 0 && (it.must || gainEq(o.gain, weights) > 1e-6)) })).filter((it) => it.options.length);
    if (!kept.length) return null;
    const eq = kept.map((it) => it.options.map((o) => gainEq(o.gain, weights)));
    const maxEq = kept.reduce((s, it, i) => s + it.slots * Math.max(...eq[i]!), 0);
    const model = hitModel(there, monster, rs, spec)!;
    const hit = meanHit(model);
    const byScale = damage ? (k: number) => (hit * k - d0) / span : killChanceByScale(model, hp, casts); // damage is proportional to the axis
    const total = axisTotal(there, axis);
    const from = gainEq(anchor, weights);
    const chance = (x: number) => byScale((total + x - from) / total);
    const u = maxEq / LEVELS;
    return {
      weights, anchor,
      cp: { u, f: Float64Array.from({ length: LEVELS + 1 }, (_, l) => chance(l * u)), items: kept.map((it, i) => ({ ...it, eq: eq[i]!, units: eq[i]!.map((x) => (x > 1e-6 ? Math.max(1, Math.round(x / u)) : 0)) })) },
    };
  };
  let first = compile({});
  if (!first) return plan;

  // If every scroll worked: the strongest scroll in every slot.
  const top: Record<string, number> = {};
  first.cp.items.forEach((it) => {
    const o = it.options[it.eq.indexOf(Math.max(...it.eq))]!;
    for (const [k, v] of Object.entries(o.gain)) top[k] = (top[k] ?? 0) + v * it.slots;
  });
  if (damage) {
    const best = hitModel(applyGains(char, top), monster, rs, spec);
    span = best ? meanHit(best) - d0 : 0;
    if (!(span > 1e-9)) return plan;
    plan.damage = { now: d0, span };
    first = compile({})!;
  }
  plan.ceiling = Math.max(now, exact(top));
  plan.weights = first.weights;
  if (now >= 0.9995 || (input.onlyIfReachable && plan.ceiling < goal)) return plan;

  // Item order barely matters; settle it once at a middling exchange rate.
  let orderKeys: string[] = [];
  let bestV = Infinity;
  for (const o of permutations(first.cp.items.length)) {
    const p = solve(first.cp, o, 3e7);
    if (p.C - 3e7 * p.P < bestV - 1) { bestV = p.C - 3e7 * p.P; orderKeys = o.map((i) => first.cp.items[i]!.key); }
  }
  const orderFor = (cp: Compiled) => cp.items.map((_, i) => i).sort((a, b) => orderKeys.indexOf(cp.items[a]!.key) - orderKeys.indexOf(cp.items[b]!.key));

  // Trade-offs seen from one anchor, replayed on the real stats.
  const priced = first.cp.items.flatMap((it) => it.options.map((o) => Math.max(1, o.price)));
  const [dearFrom, dearTo] = [Math.log10(Math.min(...priced)), Math.log10(Math.max(...priced)) + 5];
  const frontier = ({ cp }: { cp: Compiled }, max: number): PlanLevel[] => {
    const order = orderFor(cp);
    const found: Policy[] = [];
    for (let e = dearFrom; e <= dearTo; e += 0.25) {
      const p = solve(cp, order, 10 ** e);
      const last = found.at(-1);
      if (p.C > 0 && (!last || p.C > last.C * 1.02)) found.push(p);
    }
    const reaches = found.findIndex((p) => p.P >= goal);
    return spread(found, (p) => p.P, [knee(found.map((p) => ({ cost: p.C, chance: p.P })), cp.f[0]!), reaches, reaches + 1], max).map((p) => replay(cp, p, exact, runs));
  };
  // Stats are worth different amounts at different builds, so look again from where the first plans end up.
  const seen = [first];
  let pool = frontier(first, 5);
  for (const lv of [...pool].reverse()) {
    if (seen.length > 4) break;
    const c = compile(lv.gains);
    if (c) { seen.push(c); pool = pool.concat(frontier(c, 7)); }
  }
  const pareto = (all: PlanLevel[]): PlanLevel[] => {
    let top_ = now;
    let any = false;
    return [...all].sort((a, b) => a.cost.mean - b.cost.mean || b.chance - a.chance)
      .filter((x) => x.cost.mean > 0 && (x.chance > top_ + 0.002 || (forced && !any)) && (top_ = Math.max(top_, x.chance), any = true));
  };
  let levels = pareto(pool);
  if (!levels.length) return plan;
  const reached = (all: PlanLevel[]) => (now >= goal - 5e-4 ? -1 : all.findIndex((x) => x.chance >= goal - 5e-4));
  // The sweep skips some plans, so look between the last one short of the goal and the first past it.
  const past = levels[reached(levels)];
  if (past && now < goal) {
    const near = seen.map((c) => ({ c, d: Math.abs(exact(c.anchor) - goal) })).sort((a, b) => a.d - b.d)[0]!.c;
    const within = solveBudget(near.cp, orderFor(near.cp), past.cost.max);
    for (const want of [goal, goal + 0.01, goal + 0.03]) {
      const l = replay(near.cp, within(want), exact, runs);
      if (l.chance < goal - 5e-4) continue;
      if (l.cost.mean < past.cost.mean) levels = pareto(levels.concat(l));
      break;
    }
  }
  const bend = (all: PlanLevel[]) => (all.length ? Math.max(0, knee(all.map((x) => ({ cost: x.cost.mean, chance: x.chance })), now)) : -1);
  // Follow the cheapest level that reaches the goal; else go all the way, or stop where each further percent gets dear.
  let pick = levels[reached(levels) >= 0 ? reached(levels) : input.spend === "most" ? levels.length - 1 : bend(levels)]!;
  if (budget !== null && budget > 0 && now < goal && pick.cost.p90 > budget) {
    plan.capped = true;
    const affordable = levels.filter((x) => x.cost.max <= budget).at(-1);
    const tries = [seen[0]!, ...seen.slice(2, 3)].map(({ cp }) => replay(cp, solveBudget(cp, orderFor(cp), budget)(), exact, runs)).concat(affordable ?? []).filter((x) => x.cost.mean > 0 && x.chance > now + 0.002);
    const best = tries.sort((a, b) => b.chance - a.chance)[0];
    if (best && best !== affordable) levels = pareto(levels.concat(best));
    pick = best ?? pick;
    if (!best) { plan.levels = spread(levels, (x) => x.chance, [reached(levels), bend(levels)]); plan.goalAt = reached(plan.levels); plan.worth = bend(plan.levels); return plan; }
    // A cheaper-on-average plan can hide it, but only this one is sure to stay within the budget.
    if (!levels.includes(pick)) levels = pareto(levels.filter((x) => x.cost.mean > pick.cost.mean || x.chance < pick.chance - 0.003).concat(pick));
  }
  const worth = levels[bend(levels)]!;
  plan.levels = spread(levels, (x) => x.chance, [levels.indexOf(pick), reached(levels), bend(levels)]);
  plan.worth = plan.levels.indexOf(worth);
  plan.goalAt = reached(plan.levels);
  plan.best = plan.levels.indexOf(pick);
  plan.weights = compile(pick.gains)?.weights ?? plan.weights;
  return plan;
}

// ---- everything the planner tab shows, in one call (runs in a worker) --------

export interface PlanJob {
  input: PlanInput; // casts 0 = automatic: one fewer than what kills 9 in 10 now (a tenth fewer for tough monsters)
}

export interface PlanReport {
  plan: ScrollPlan;
  casts90Now: number; // casts that kill 9 in 10 now
  rows: Array<{ casts: number; now: number; after: number[] }>; // `after`: one number per level
}

/** The count to aim for when the reader names none: one fewer than today, a tenth fewer for tough monsters. */
export const autoCasts = (casts90Now: number): number => Math.max(1, Math.min(casts90Now - 1, Math.floor(casts90Now * 0.9)));

export function planReport({ input }: PlanJob, rs: Ruleset): PlanReport | null {
  const { char, monster, spec } = input;
  const hp = Math.max(1, monster.hp);
  const m = hitModel(char, monster, rs, spec);
  if (!m || m.hitRate <= 0) return null;
  const casts90Now = castsAtConfidence(m, hp, 0.9);
  const casts = input.casts > 0 ? input.casts : autoCasts(casts90Now);
  const plan = planScrolls({ ...input, casts }, rs)!;
  const step = Math.max(1, Math.round(casts * 0.03));
  const rows: PlanReport["rows"] = [];
  for (let n = casts - step; rows.length < 6; n += step) {
    if (n < 1) continue;
    const now = killChance(m, hp, n);
    rows.push({ casts: n, now, after: plan.levels.map((l) => (n === casts && input.objective !== "damage" ? l.chance : chanceAfter(l, char, monster, rs, spec, n))) });
    if (n > casts && now >= 0.99) break;
  }
  return { plan, rows, casts90Now };
}

// ---- "what would it take to kill in N casts?" --------------------------------

export interface NeedJob {
  input: PlanInput; // casts = the count the reader is looking at
  fresh: PlanItem[]; // the same gear with every slot still free
  main: StatName;
}

export interface NeedRow {
  casts: number;
  now: number; // chance now
  atk: number | null; // more W.ATK (M.ATK for spells) that reaches the goal; 0 = there already, null = beyond 999
  stat: number | null; // … or more main stat
  levels: number | null; // … or more levels, 5 AP each into the main stat; null = not by the level cap
  cost: number | null; // … or scrolls in the slots left: average meso; null = they do not get there
  top: number; // best average chance those scrolls reach …
  luck: boolean; // … or, when true, the most they reach even if every scroll works
}

export interface NeedReport { rows: NeedRow[]; fresh: ({ casts: number } & Pick<NeedRow, "cost" | "top" | "luck">) | null }

/** Smallest x in 0..max with f(x), for a condition that stays true once it is; null if even max fails. */
function smallest(max: number, f: (x: number) => boolean): number | null {
  if (f(0)) return 0;
  if (max < 1 || !f(max)) return null;
  let lo = 0;
  let hi = max;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (f(mid)) hi = mid; else lo = mid; }
  return hi;
}

export function needReport({ input, fresh, main }: NeedJob, rs: Ruleset): NeedReport | null {
  const { char, monster, spec, goal } = input;
  const hp = Math.max(1, monster.hp);
  const m = hitModel(char, monster, rs, spec);
  if (!m || m.hitRate <= 0) return null;
  const axis = axisOf(spec);
  const mainKey = `inc${main}` as GainKey;
  const reach = castsAtConfidence(m, hp, goal);
  // Every count up to the one that already works; for tough monsters 1, the halfway mark and the last steps.
  const counts = reach <= 5 ? Array.from({ length: reach }, (_, i) => i + 1) : [1, Math.ceil(reach / 2), reach - 1, reach];
  if (input.casts > 0) counts.push(input.casts);
  const scrolls = (casts: number, items: PlanItem[], now: number) => {
    const p = planScrolls({ ...input, items, casts, budget: null, objective: "kill", spend: "worth", onlyIfReachable: true }, rs)!;
    const at = p.levels[p.goalAt];
    const luck = !p.levels.length && p.ceiling > now;
    return { cost: at ? at.cost.mean : null, top: luck ? p.ceiling : Math.max(now, ...p.levels.map((l) => l.chance)), luck };
  };
  const rows = [...new Set(counts)].sort((a, b) => a - b).map((casts): NeedRow => {
    const ok = (c: CharacterInput) => { const x = hitModel(c, monster, rs, spec); return !!x && killChance(x, hp, casts) >= goal - 5e-4; };
    const now = killChance(m, hp, casts);
    if (now >= goal - 5e-4) return { casts, now, atk: 0, stat: 0, levels: 0, cost: 0, top: now, luck: false };
    return {
      casts, now,
      atk: smallest(999, (x) => ok(applyGain(char, axis, x))),
      stat: smallest(2000, (x) => ok(applyGain(char, mainKey, x))),
      levels: smallest(LEVEL_CAP - char.level, (x) => ok(levelUp(char, x, main))),
      ...scrolls(casts, input.items, now),
    };
  });
  const seen = rows.find((r) => r.casts === input.casts);
  return { rows, fresh: seen && seen.cost !== 0 ? { casts: seen.casts, ...scrolls(seen.casts, fresh, seen.now) } : null };
}
