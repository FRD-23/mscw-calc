// Exact-ish probability maths for "hits to kill".
//
// One hit (before truncation) is Y = mod · (base + a·U1 + b·U2), times critHit
// on a crit (chance c). U1, U2 are independent uniforms on [0, 1], so the
// non-crit part has a trapezoid distribution with a closed-form CDF. The game
// truncates every hit and clamps it to [cap.min, cap.max]; because the bin
// edges below are integers, P(floor(Y) < t) = P(Y < t) and the bin masses are
// exact for the truncated hit. The sum of n hits is the n-fold convolution of
// that histogram. Bin width h ≥ 1 is chosen so the work stays near 3 million
// multiply-adds; past ~75 hits a normal approximation takes over (bosses).

import type { HitModel } from "./attack";

/** CDF of a·U1 + b·U2 with U1, U2 independent uniform on [0, 1], a, b ≥ 0. */
export function sumUniformCdf(x: number, a: number, b: number): number {
  let lo = Math.max(0, a);
  let hi = Math.max(0, b);
  if (lo > hi) [lo, hi] = [hi, lo];
  if (x <= 0) return 0;
  if (x >= lo + hi) return 1;
  if (hi <= 1e-12) return 1;
  if (lo <= 1e-9 * hi) return Math.min(1, x / hi);
  if (x <= lo) return (x * x) / (2 * lo * hi);
  if (x <= hi) return (2 * x - lo) / (2 * hi);
  const r = lo + hi - x;
  return 1 - (r * r) / (2 * lo * hi);
}

/** P(Y < y) for one hit before truncation (crit mixture included). */
export function hitCdf(m: HitModel, y: number): number {
  if (m.mod <= 0) return y > 0 ? 1 : 0;
  const nc = sumUniformCdf(y / m.mod - m.base, m.a, m.b);
  if (m.critRate <= 0) return nc;
  const cr = sumUniformCdf(y / (m.mod * m.critHit) - m.base, m.a, m.b);
  return (1 - m.critRate) * nc + m.critRate * cr;
}

/** P(truncated, clamped hit < t) for an integer t. */
function hitBelow(m: HitModel, t: number): number {
  if (t <= m.cap.min) return 0;
  if (t > m.cap.max) return 1;
  return hitCdf(m, t);
}

/** Smallest possible hit (no crit), as the game shows it. */
export function minHit(m: HitModel): number {
  return Math.trunc(Math.max(m.cap.min, Math.min(m.cap.max, m.mod * m.base)));
}

function maxHit(m: HitModel): number {
  const top = m.mod * (m.base + m.a + m.b) * (m.critRate > 0 ? m.critHit : 1);
  return Math.trunc(Math.max(m.cap.min, Math.min(m.cap.max, top)));
}

/** Distribution of the total damage of n hits. */
type SumDist =
  | { kind: "grid"; n: number; h: number; mass: Float64Array }
  | { kind: "normal"; n: number; mean: number; sd: number };

const WORK = 2400; // bins × hits budget: cost ≈ WORK² / 2 multiply-adds
const MAX_EXACT_HITS = 75;

function histogram(m: HitModel, bins: number): { h: number; mass: Float64Array } {
  const vmax = maxHit(m);
  const h = Math.max(1, Math.ceil((vmax + 1) / bins));
  const nb = Math.ceil((vmax + 1) / h);
  const mass = new Float64Array(nb);
  let prev = hitBelow(m, 0);
  for (let j = 0; j < nb; j++) {
    const next = hitBelow(m, (j + 1) * h);
    mass[j] = Math.max(0, next - prev);
    prev = next;
  }
  return { h, mass };
}

function convolve(acc: Float64Array, pmf: Float64Array): Float64Array {
  // Trim negligible tails first: keeps arrays short without moving the result.
  let lo = 0;
  let hi = acc.length - 1;
  while (lo < hi && acc[lo]! < 1e-15) lo++;
  while (hi > lo && acc[hi]! < 1e-15) hi--;
  const out = new Float64Array(acc.length + pmf.length - 1);
  for (let i = lo; i <= hi; i++) {
    const ai = acc[i]!;
    if (ai === 0) continue;
    for (let j = 0; j < pmf.length; j++) out[i + j]! += ai * pmf[j]!;
  }
  return out;
}

/** Mean and variance of one truncated hit, from a fine histogram. */
function hitMoments(m: HitModel): { mean: number; variance: number } {
  const { h, mass } = histogram(m, 2000);
  let s1 = 0;
  let s2 = 0;
  for (let j = 0; j < mass.length; j++) {
    const v = j * h + (h - 1) / 2;
    s1 += mass[j]! * v;
    s2 += mass[j]! * v * v;
  }
  return { mean: s1, variance: Math.max(0, s2 - s1 * s1) };
}

function sumDist(m: HitModel, n: number): SumDist {
  if (n > MAX_EXACT_HITS) {
    const { mean, variance } = hitMoments(m);
    return { kind: "normal", n, mean: n * mean, sd: Math.sqrt(n * variance) };
  }
  const bins = Math.max(32, Math.min(256, Math.floor(WORK / Math.max(1, n))));
  const { h, mass } = histogram(m, bins);
  let acc = mass;
  for (let i = 1; i < n; i++) acc = convolve(acc, mass);
  return { kind: "grid", n, h, mass: acc };
}

// ---- normal helpers ------------------------------------------------------

function normCdf(z: number): number {
  // Abramowitz–Stegun 7.1.26 on erf, |error| < 1.5e-7.
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

function normInv(p: number): number {
  // Acklam's rational approximation, relative error < 1.2e-9.
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const q = Math.min(1 - 1e-12, Math.max(1e-12, p));
  if (q < 0.02425) {
    const r = Math.sqrt(-2 * Math.log(q));
    return (((((c[0]! * r + c[1]!) * r + c[2]!) * r + c[3]!) * r + c[4]!) * r + c[5]!) / ((((d[0]! * r + d[1]!) * r + d[2]!) * r + d[3]!) * r + 1);
  }
  if (q > 1 - 0.02425) {
    const r = Math.sqrt(-2 * Math.log(1 - q));
    return -(((((c[0]! * r + c[1]!) * r + c[2]!) * r + c[3]!) * r + c[4]!) * r + c[5]!) / ((((d[0]! * r + d[1]!) * r + d[2]!) * r + d[3]!) * r + 1);
  }
  const r = q - 0.5;
  const s = r * r;
  return (((((a[0]! * s + a[1]!) * s + a[2]!) * s + a[3]!) * s + a[4]!) * s + a[5]!) * r / (((((b[0]! * s + b[1]!) * s + b[2]!) * s + b[3]!) * s + b[4]!) * s + 1);
}

// ---- queries on a sum distribution --------------------------------------
// Grid index j holds totals around rep(j) = j·h + n·(h − 1)/2; its mass is
// treated as spread evenly over [rep − h/2, rep + h/2] so the answers move
// smoothly with the stats (h = 1 makes this exact up to ±0.5 damage).

function tail(d: SumDist, hp: number): number {
  if (d.kind === "normal") return d.sd <= 0 ? (d.mean >= hp ? 1 : 0) : 1 - normCdf((hp - d.mean) / d.sd);
  const { n, h, mass } = d;
  const shift = (n * (h - 1)) / 2;
  let p = 0;
  for (let j = mass.length - 1; j >= 0; j--) {
    const rep = j * h + shift;
    if (rep - h / 2 >= hp) { p += mass[j]!; continue; }
    if (rep + h / 2 <= hp) break;
    p += mass[j]! * ((rep + h / 2 - hp) / h);
  }
  return Math.min(1, Math.max(0, p));
}

function quantile(d: SumDist, conf: number): number {
  if (d.kind === "normal") return Math.max(0, d.mean + d.sd * normInv(1 - conf));
  const { n, h, mass } = d;
  const shift = (n * (h - 1)) / 2;
  let cum = 0;
  for (let j = mass.length - 1; j >= 0; j--) {
    const mj = mass[j]!;
    if (cum + mj >= conf && mj > 0) {
      const rep = j * h + shift;
      return rep + h / 2 - ((conf - cum) / mj) * h;
    }
    cum += mj;
  }
  return 0;
}

// ---- public API ----------------------------------------------------------

/** P(the monster dies within `casts` casts). */
export function killChance(m: HitModel, hp: number, casts: number): number {
  if (casts <= 0) return 0;
  const n = casts * m.hitsPerCast;
  if (minHit(m) * n >= hp) return 1;
  if (maxHit(m) * n < hp) return 0;
  return tail(sumDist(m, n), hp);
}

/**
 * Total damage of `casts` casts that is reached with probability `conf`
 * (conf = 1 uses the smallest possible hits, exactly as the game rolls them).
 */
export function damageQuantile(m: HitModel, casts: number, conf: number): number {
  const n = casts * m.hitsPerCast;
  if (conf >= 0.99995) return minHit(m) * n;
  return quantile(sumDist(m, n), conf);
}

export interface KillCurve {
  casts: number[];
  p: number[]; // p[i] = P(kill within casts[i])
}

/** P(kill within N casts) for N = 1, 2, … until it is (almost) certain. */
export function killCurve(m: HitModel, hp: number, maxRows = 12): KillCurve {
  const hpc = m.hitsPerCast;
  const worst = Math.ceil(hp / Math.max(1, minHit(m) * hpc));
  const best = Math.max(1, Math.ceil(hp / Math.max(1, maxHit(m) * hpc)));
  const last = Math.min(worst, best + maxRows - 1);
  const casts: number[] = [];
  const p: number[] = [];
  if (last * hpc > MAX_EXACT_HITS) {
    for (let k = best; k <= last; k++) { casts.push(k); p.push(killChance(m, hp, k)); }
    return { casts, p };
  }
  const bins = Math.max(32, Math.min(256, Math.floor(WORK / Math.max(1, last * hpc))));
  const { h, mass } = histogram(m, bins);
  let acc = mass;
  let hits = 1;
  for (let k = 1; k <= last; k++) {
    while (hits < k * hpc) { acc = convolve(acc, mass); hits++; }
    if (k < best) continue;
    const v = k === worst ? 1 : tail({ kind: "grid", n: hits, h, mass: acc }, hp);
    casts.push(k);
    p.push(v);
    if (v >= 0.99995) break;
  }
  return { casts, p };
}

/** Smallest number of casts that kills with at least probability `conf`. */
export function castsAtConfidence(m: HitModel, hp: number, conf: number): number {
  const hpc = m.hitsPerCast;
  const worst = Math.ceil(hp / Math.max(1, minHit(m) * hpc));
  if (conf >= 0.99995) return worst;
  const best = Math.max(1, Math.ceil(hp / Math.max(1, maxHit(m) * hpc)));
  for (let k = best; k < worst; k++) if (killChance(m, hp, k) >= conf) return k;
  return worst;
}
