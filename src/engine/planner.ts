// Goal-based scroll planner.
//
// 1. requirement(): how much more attack (W.ATK, or M.ATK for spells) the build
//    needs so that `casts` casts kill the monster with probability `conf`, and
//    what +1 of every other stat is worth in attack points for that same goal
//    (finite differences of the kill threshold, measured halfway to the goal).
// 2. planScrolls(): every upgrade slot gets one scroll attempt; a failed scroll
//    still uses the slot. Items are scrolled one after another; for a fixed
//    item order an exact dynamic programme over (slot, progress) picks the
//    scroll for every slot given the progress so far (adaptive), and every
//    item order is tried (≤ 5 items → ≤ 120 orders).
//      safe   = highest chance to reach the goal, then lowest expected meso
//      cheap  = lowest expected meso with chance ≥ target (Lagrange multiplier)
//      budget = highest chance to reach the goal without spending more than
//               the budget (budget is part of the DP state)
//    A seeded Monte Carlo of each policy gives the cost spread and how many
//    scrolls to buy. Chaos-type scrolls (can destroy the item) are left out:
//    a destroyed item loses the progress already made on it.

import { hitModel, type AttackSpec } from "./attack";
import { castsAtConfidence, damageQuantile, killChance } from "./killchance";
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

export interface Requirement {
  casts: number;
  conf: number;
  hp: number;
  axis: "incWAT" | "incMAD";
  castsNow: number; // casts needed now at this confidence
  pNow: number; // P(kill within `casts`) now
  damageNow: number; // total damage of `casts` casts reached with probability conf
  need: number; // extra attack points needed: 0 = already met, Infinity = out of reach
  weights: Partial<Record<GainKey, number>>; // attack points per +1 of each gain
}

function stepFor(key: GainKey, c: CharacterInput): number {
  const stat = STAT[key];
  if (stat === "INT") return Math.max(2, 2 * Math.round(c.stats.INT * 0.02));
  if (stat) return Math.max(2, Math.round(c.stats[stat] * 0.04));
  if (key === "incCRT") return Math.max(1, Math.min(4, 100 - c.critRatePct));
  if (key === "incCRD") return 10;
  if (key === "incWAT") return Math.max(1, Math.round(c.totalWatk * 0.04));
  return Math.max(1, Math.round((c.totalMatk + Math.floor(c.stats.INT / 2)) * 0.04));
}

export function requirement(
  char: CharacterInput, monster: MonsterInput, rs: Ruleset, spec: AttackSpec,
  casts: number, conf: number, keys: GainKey[],
): Requirement | null {
  const m0 = hitModel(char, monster, rs, spec);
  if (!m0) return null;
  const hp = Math.max(1, monster.hp);
  const magic = spec.skill?.kind === "magic";
  const axis: Requirement["axis"] = magic ? "incMAD" : "incWAT";
  const D = (c: CharacterInput): number => {
    const m = hitModel(c, monster, rs, spec);
    return m ? damageQuantile(m, casts, conf) : 0;
  };
  const damageNow = damageQuantile(m0, casts, conf);
  const pNow = killChance(m0, hp, casts);
  const castsNow = castsAtConfidence(m0, hp, conf);

  // Damage is (almost exactly) proportional to W.ATK, or to floor(INT/2) + M.ATK
  // for spells, so a few proportional corrections land on the threshold.
  const axisBase = magic ? Math.floor(char.stats.INT / 2) + char.totalMatk : char.totalWatk;
  let need = 0;
  if (damageNow < hp) {
    if (damageNow <= 0 || axisBase <= 0) need = Infinity;
    else {
      let x = axisBase * (hp / damageNow - 1);
      for (let i = 0; i < 5 && Number.isFinite(x); i++) {
        const dx = D(applyGain(char, axis, x));
        if (dx <= 0) { x = Infinity; break; }
        if (Math.abs(dx - hp) <= Math.max(0.5, hp * 1e-6)) break;
        x = (axisBase + x) * (hp / dx) - axisBase;
        if (x > axisBase * 50) x = Infinity;
      }
      need = Math.max(0, x);
    }
  }

  const mid = applyGain(char, axis, Number.isFinite(need) ? need / 2 : 0);
  const dMid = D(mid);
  const sAxis = stepFor(axis, mid);
  const dAxis = (D(applyGain(mid, axis, sAxis)) - dMid) / sAxis;
  const weights: Requirement["weights"] = { [axis]: 1 };
  for (const k of keys) {
    if (k === axis || weights[k] !== undefined) continue;
    const s = stepFor(k, mid);
    const dk = (D(applyGain(mid, k, s)) - dMid) / s;
    weights[k] = dAxis > 0 ? Math.max(0, dk / dAxis) : 0;
  }
  return { casts, conf, hp, axis, castsNow, pNow, damageNow, need, weights };
}

/** Attack points a scroll adds on success, under these weights. */
export function gainEq(gain: Record<string, number>, weights: Requirement["weights"]): number {
  let s = 0;
  for (const [k, v] of Object.entries(gain)) s += (weights[k as GainKey] ?? 0) * v;
  return s;
}

// ---- planner -------------------------------------------------------------

export interface PlanOption {
  id: number;
  name: string;
  p: number; // success chance 0..1
  eq: number; // attack points on success
  price: number; // meso per scroll
  gain?: Record<string, number>; // raw stat gain on success (for checking the result exactly)
}

export interface PlanItem {
  key: string;
  slots: number;
  options: PlanOption[];
}

interface Compiled {
  items: PlanItem[];
  units: number[][]; // progress units per option
  L: number; // goal in units
  u: number; // attack points per unit
}

const MAX_LEVELS = 300;
const TIE = 1e-12;

function compile(items: PlanItem[], need: number): Compiled {
  const u = need / MAX_LEVELS;
  const kept: PlanItem[] = [];
  const units: number[][] = [];
  for (const it of items) {
    if (it.slots <= 0) continue;
    const opts: PlanOption[] = [];
    const us: number[] = [];
    for (const o of it.options) {
      const g = Math.round(o.eq / u);
      if (g < 1 || !(o.price >= 0) || !(o.p > 0)) continue;
      opts.push(o);
      us.push(g);
    }
    if (!opts.length) continue;
    kept.push({ ...it, slots: Math.floor(it.slots), options: opts });
    units.push(us);
  }
  return { items: kept, units, L: MAX_LEVELS, u };
}

interface SeqPolicy {
  order: number[];
  seq: number[];
  act: Int8Array; // [k·(L+1) + l] = option index, −1 = leave the slot unused
  P: number; // chance to reach the goal
  C: number; // expected meso spent (failed runs included)
}

/** Exact DP for one item order. lambda = null → max chance, then min cost. */
function solveSeq(cp: Compiled, order: number[], lambda: number | null): SeqPolicy {
  const seq: number[] = [];
  for (const i of order) for (let s = 0; s < cp.items[i]!.slots; s++) seq.push(i);
  const L = cp.L;
  const W = L + 1;
  let P = new Float64Array(W);
  let C = new Float64Array(W);
  let nP = new Float64Array(W);
  let nC = new Float64Array(W);
  P[L] = 1;
  const act = new Int8Array(seq.length * W).fill(-1);
  for (let k = seq.length - 1; k >= 0; k--) {
    const it = cp.items[seq[k]!]!;
    const g = cp.units[seq[k]!]!;
    nP[L] = 1;
    nC[L] = 0;
    for (let l = 0; l < L; l++) {
      let bp = P[l]!;
      let bc = C[l]!;
      let ba = -1;
      for (let j = 0; j < it.options.length; j++) {
        const o = it.options[j]!;
        const lj = Math.min(L, l + g[j]!);
        const p = o.p * P[lj]! + (1 - o.p) * P[l]!;
        const c = o.price + o.p * C[lj]! + (1 - o.p) * C[l]!;
        const better = lambda === null
          ? p > bp + TIE || (Math.abs(p - bp) <= TIE && c < bc - 1e-6)
          : c + lambda * (1 - p) < bc + lambda * (1 - bp) - 1e-6;
        if (better) { bp = p; bc = c; ba = j; }
      }
      nP[l] = bp;
      nC[l] = bc;
      act[k * W + l] = ba;
    }
    [P, nP] = [nP, P];
    [C, nC] = [nC, C];
  }
  return { order, seq, act, P: P[0]!, C: C[0]! };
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

function bestSafe(cp: Compiled, orders: number[][]): SeqPolicy {
  let best: SeqPolicy | null = null;
  for (const o of orders) {
    const r = solveSeq(cp, o, null);
    if (!best || r.P > best.P + TIE || (Math.abs(r.P - best.P) <= TIE && r.C < best.C - 1e-6)) best = r;
  }
  return best!;
}

/** Cheapest policy whose chance is at least `target` (target ≤ the safe chance). */
function bestCheap(cp: Compiled, orders: number[][], safe: SeqPolicy, target: number): SeqPolicy {
  const order = safe.order;
  let lo = 0;
  let hi = 1;
  const maxPrice = Math.max(1, ...cp.items.flatMap((it) => it.options.map((o) => o.price)));
  hi = maxPrice * 1e6;
  let chosen = solveSeq(cp, order, hi);
  if (chosen.P < target - 1e-9) chosen = safe;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(Math.max(1, lo) * hi);
    const r = solveSeq(cp, order, mid);
    if (r.P >= target - 1e-9) { hi = mid; if (r.C <= chosen.C || chosen.P < target - 1e-9) chosen = r; } else lo = mid;
    if (hi / Math.max(1, lo) < 1.0005) break;
  }
  // Same multiplier, other item orders: keep the cheapest that still meets the target.
  for (const o of orders) {
    if (o === order) continue;
    const r = solveSeq(cp, o, hi);
    if (r.P >= target - 1e-9 && r.C < chosen.C - 1e-6) chosen = r;
  }
  return chosen;
}

interface BudgetPolicy {
  order: number[];
  seq: number[];
  act: Int8Array; // [(k·(L+1) + l)·(B+1) + b]
  B: number;
  unit: number;
  cu: number[][]; // price in budget units
  P: number;
  C: number;
}

/** Highest chance to reach the goal while never spending more than the budget. */
function solveBudget(cp: Compiled, order: number[], budget: number, B = 200): BudgetPolicy {
  const seq: number[] = [];
  for (const i of order) for (let s = 0; s < cp.items[i]!.slots; s++) seq.push(i);
  const L = cp.L;
  const W = L + 1;
  const B1 = B + 1;
  const unit = budget / B;
  const cu = cp.items.map((it) => it.options.map((o) => Math.ceil(o.price / unit - 1e-9)));
  let P = new Float64Array(W * B1);
  let C = new Float64Array(W * B1);
  let nP = new Float64Array(W * B1);
  let nC = new Float64Array(W * B1);
  for (let b = 0; b < B1; b++) P[L * B1 + b] = 1;
  const act = new Int8Array(seq.length * W * B1).fill(-1);
  for (let k = seq.length - 1; k >= 0; k--) {
    const it = cp.items[seq[k]!]!;
    const g = cp.units[seq[k]!]!;
    const costs = cu[seq[k]!]!;
    for (let b = 0; b < B1; b++) { nP[L * B1 + b] = 1; nC[L * B1 + b] = 0; }
    for (let l = 0; l < L; l++) {
      const row = l * B1;
      for (let b = 0; b < B1; b++) {
        let bp = P[row + b]!;
        let bc = C[row + b]!;
        let ba = -1;
        for (let j = 0; j < it.options.length; j++) {
          const cj = costs[j]!;
          if (cj > b) continue;
          const o = it.options[j]!;
          const lj = Math.min(L, l + g[j]!) * B1 + b - cj;
          const lf = row + b - cj;
          const p = o.p * P[lj]! + (1 - o.p) * P[lf]!;
          const c = o.price + o.p * C[lj]! + (1 - o.p) * C[lf]!;
          if (p > bp + TIE || (Math.abs(p - bp) <= TIE && c < bc - 1e-6)) { bp = p; bc = c; ba = j; }
        }
        nP[row + b] = bp;
        nC[row + b] = bc;
        act[(k * W + l) * B1 + b] = ba;
      }
    }
    [P, nP] = [nP, P];
    [C, nC] = [nC, C];
  }
  return { order, seq, act, B, unit, cu, P: P[B]!, C: C[B]! };
}

// ---- Monte Carlo of a policy --------------------------------------------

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

export interface Usage {
  item: string;
  id: number;
  name: string;
  price: number;
  p: number;
  mean: number; // average scrolls used per attempt at the goal
  p90: number; // buy this many to run short only 1 time in 10
}

export interface SimSummary {
  runs: number;
  pSuccess: number;
  pWithinBudget: number | null;
  cost: { mean: number; p50: number; p75: number; p90: number; min: number; max: number }; // successful runs
  costAll: { mean: number; p90: number };
  usage: Usage[];
  hist: { lo: number; hi: number; counts: number[] };
  curve: Array<{ cost: number; p: number }>; // P(goal reached having spent ≤ cost), all runs
  meanGain: Record<string, number>; // average raw stat gain of the successful runs
}

function percentile(sorted: Float64Array | number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i]!;
}

function simulate(
  cp: Compiled, seq: number[], pick: (k: number, l: number, spent: number) => number,
  runs: number, seed: number, budget: number | null,
): SimSummary {
  const rand = mulberry32(seed);
  const L = cp.L;
  // Dense index per (item, option) and a fixed gain-key list: no Maps or
  // object allocation inside the hot loop.
  const base: number[] = [];
  let nOpts = 0;
  for (const it of cp.items) { base.push(nOpts); nOpts += it.options.length; }
  const gainKeys = [...new Set(cp.items.flatMap((it) => it.options.flatMap((o) => Object.keys(o.gain ?? {}))))];
  const K = gainKeys.length;
  const gainVec = new Float64Array(nOpts * K);
  cp.items.forEach((it, i) => it.options.forEach((o, j) => {
    gainKeys.forEach((g, gi) => { gainVec[(base[i]! + j) * K + gi] = o.gain?.[g] ?? 0; });
  }));
  const counts: Array<Uint16Array | null> = new Array(nOpts).fill(null);
  const used = new Uint16Array(nOpts);
  const touched = new Int32Array(nOpts);
  const runGain = new Float64Array(K);
  const gainSum = new Float64Array(K);
  const okCosts: number[] = [];
  const allCosts = new Float64Array(runs);
  let ok = 0;
  let within = 0;
  for (let r = 0; r < runs; r++) {
    let l = 0;
    let cost = 0;
    let nTouched = 0;
    runGain.fill(0);
    for (let k = 0; k < seq.length && l < L; k++) {
      const j = pick(k, l, 0);
      if (j < 0) continue;
      const i = seq[k]!;
      const o = cp.items[i]!.options[j]!;
      const idx = base[i]! + j;
      cost += o.price;
      if (used[idx] === 0) touched[nTouched++] = idx;
      used[idx]!++;
      if (rand() < o.p) {
        l = Math.min(L, l + cp.units[i]![j]!);
        for (let g = 0; g < K; g++) runGain[g]! += gainVec[idx * K + g]!;
      }
    }
    for (let t = 0; t < nTouched; t++) {
      const idx = touched[t]!;
      let arr = counts[idx];
      if (!arr) { arr = new Uint16Array(runs); counts[idx] = arr; }
      arr[r] = used[idx]!;
      used[idx] = 0;
    }
    allCosts[r] = cost;
    if (l >= L) {
      ok++;
      okCosts.push(cost);
      for (let g = 0; g < K; g++) gainSum[g]! += runGain[g]!;
      if (budget === null || cost <= budget + 1e-6) within++;
    }
  }
  okCosts.sort((a, b) => a - b);
  const sortedAll = Float64Array.from(allCosts).sort();
  const usage: Usage[] = [];
  cp.items.forEach((it, i) => it.options.forEach((o, j) => {
    const arr = counts[base[i]! + j];
    if (!arr) return;
    let sum = 0;
    for (let r = 0; r < runs; r++) sum += arr[r]!;
    const sorted = Uint16Array.from(arr).sort();
    usage.push({ item: it.key, id: o.id, name: o.name, price: o.price, p: o.p, mean: sum / runs, p90: sorted[Math.min(runs - 1, Math.ceil(0.9 * runs) - 1)]! });
  }));
  usage.sort((a, b) => b.mean * b.price - a.mean * a.price);
  const lo = okCosts[0] ?? 0;
  const hi = percentile(okCosts, 0.99);
  const nb = 16;
  const histCounts = new Array<number>(nb).fill(0);
  if (okCosts.length && hi > lo) {
    for (const c of okCosts) histCounts[Math.min(nb - 1, Math.floor(((Math.min(c, hi) - lo) / (hi - lo)) * nb))]!++;
  } else if (okCosts.length) histCounts[0] = okCosts.length;
  const mean = okCosts.length ? okCosts.reduce((t, x) => t + x, 0) / okCosts.length : 0;
  // S-curve: chance of having reached the goal by the time `cost` was spent.
  const curve: Array<{ cost: number; p: number }> = [];
  const steps = 48;
  const top = okCosts[okCosts.length - 1] ?? 0;
  let n = 0;
  for (let i = 0; i <= steps && okCosts.length; i++) {
    const c = (top * i) / steps;
    while (n < okCosts.length && okCosts[n]! <= c + 1e-6) n++;
    curve.push({ cost: c, p: n / runs });
  }
  const meanGain: Record<string, number> = {};
  gainKeys.forEach((g, gi) => { meanGain[g] = ok ? gainSum[gi]! / ok : 0; });
  return {
    runs,
    pSuccess: ok / runs,
    pWithinBudget: budget === null ? null : within / runs,
    cost: { mean, p50: percentile(okCosts, 0.5), p75: percentile(okCosts, 0.75), p90: percentile(okCosts, 0.9), min: lo, max: okCosts[okCosts.length - 1] ?? 0 },
    costAll: { mean: allCosts.reduce((t, x) => t + x, 0) / runs, p90: percentile(sortedAll, 0.9) },
    usage,
    hist: { lo, hi, counts: histCounts },
    curve,
    meanGain,
  };
}

export interface Strategy {
  key: "cheap" | "safe" | "budget";
  order: string[]; // item keys in the order they are scrolled
  p: number; // exact chance to reach the goal
  cost: number; // exact expected meso spent (failed runs included)
  sim: SimSummary;
}

export interface PlanResult {
  need: number;
  feasible: boolean; // enough slots if every scroll worked
  maxEq: number; // attack points if every slot got its best scroll and every scroll worked
  strategies: Strategy[];
  target: number;
}

export interface PlanOptions {
  budget?: number | null;
  target?: number; // chance the "cheap" plan must reach (default 0.9)
  runs?: number;
  seed?: number;
}

export function planScrolls(items: PlanItem[], need: number, opt: PlanOptions = {}): PlanResult {
  const target = opt.target ?? 0.9;
  const runs = opt.runs ?? 20000;
  const seed = opt.seed ?? 20261231;
  const budget = opt.budget && opt.budget > 0 ? opt.budget : null;
  const maxEq = items.reduce((s, it) => s + Math.max(0, it.slots) * Math.max(0, ...it.options.map((o) => o.eq)), 0);
  if (!(need > 0) || !Number.isFinite(need)) {
    return { need, feasible: need <= 0, maxEq, strategies: [], target };
  }
  const cp = compile(items, need);
  const feasible = cp.items.reduce((s, it, i) => s + it.slots * Math.max(...cp.units[i]!), 0) >= cp.L;
  if (!cp.items.length || !feasible) return { need, feasible: false, maxEq, strategies: [], target };

  const orders = permutations(cp.items.length);
  const keys = (o: number[]) => o.map((i) => cp.items[i]!.key);
  const W = cp.L + 1;
  const seqPick = (pol: SeqPolicy) => (k: number, l: number) => pol.act[k * W + l]!;

  const safe = bestSafe(cp, orders);
  const cheapTarget = Math.min(target, safe.P - 1e-9);
  const cheap = bestCheap(cp, orders, safe, cheapTarget);
  const strategies: Strategy[] = [];
  strategies.push({ key: "cheap", order: keys(cheap.order), p: cheap.P, cost: cheap.C, sim: simulate(cp, cheap.seq, seqPick(cheap), runs, seed, budget) });
  strategies.push({ key: "safe", order: keys(safe.order), p: safe.P, cost: safe.C, sim: simulate(cp, safe.seq, seqPick(safe), runs, seed + 1, budget) });

  if (budget !== null) {
    // If even the most expensive run cannot pass the budget, it never binds:
    // the budget plan is the safe plan.
    const worstSpend = cp.items.reduce((t, it) => t + it.slots * Math.max(...it.options.map((o) => o.price)), 0);
    if (budget >= worstSpend) {
      const safeS = strategies[1]!;
      strategies.push({ ...safeS, key: "budget" });
      return { need, feasible, maxEq, strategies, target };
    }
    const pol = solveBudget(cp, safe.order, budget, 120);
    const B1 = pol.B + 1;
    // The picker tracks budget units itself, mirroring the DP state.
    let left = pol.B;
    let lastK = -1;
    const pick = (k: number, l: number): number => {
      if (k <= lastK) left = pol.B; // a new run started
      lastK = k;
      const j = pol.act[(k * W + l) * B1 + left]!;
      if (j >= 0) left -= pol.cu[pol.seq[k]!]![j]!;
      return j;
    };
    strategies.push({ key: "budget", order: keys(pol.order), p: pol.P, cost: pol.C, sim: simulate(cp, pol.seq, pick, runs, seed + 2, budget) });
  }
  return { need, feasible, maxEq, strategies, target };
}

/** Fast summary without simulation, for comparing several goals. */
export function quickPlan(items: PlanItem[], need: number, budget: number | null, target = 0.9): { p: number; cheapCost: number; cheapP: number; budgetP: number | null } | null {
  if (!(need > 0) || !Number.isFinite(need)) return null;
  const cp = compile(items, need);
  const reach = cp.items.reduce((s, it, i) => s + it.slots * Math.max(...cp.units[i]!), 0);
  if (!cp.items.length || reach < cp.L) return { p: 0, cheapCost: 0, cheapP: 0, budgetP: budget ? 0 : null };
  const orders = permutations(cp.items.length);
  const safe = bestSafe(cp, orders);
  if (safe.P <= 0) return { p: 0, cheapCost: 0, cheapP: 0, budgetP: budget ? 0 : null };
  const cheap = bestCheap(cp, orders, safe, Math.min(target, safe.P - 1e-9));
  const budgetP = budget && budget > 0 ? solveBudget(cp, safe.order, budget, 120).P : null;
  return { p: safe.P, cheapCost: cheap.C, cheapP: cheap.P, budgetP };
}
