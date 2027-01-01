// Exact-ish probability maths for "hits to kill".
//
// One hit (before truncation) is Y = mod · (base + a·U1 + b·U2), times critHit
// on a crit (chance c); an ordinary melee attack first rolls a swing or a stab,
// each with its own base, a and b. U1, U2 are independent uniforms on [0, 1], so
// each non-crit part has a trapezoid distribution with a closed-form CDF. The game
// truncates every hit and clamps it to [cap.min, cap.max]; because the bin
// edges below are integers, P(floor(Y) < t) = P(Y < t) and the bin masses are
// exact for the truncated hit. The sum of n hits is the n-fold convolution of
// that histogram. A miss is a hit of 0. Bin width h ≥ 1 is chosen so the work stays near 1 million
// multiply-adds; past ~75 hits a normal approximation takes over (bosses).

import type { HitModel } from "./attack";
import { wholeDamage } from "./formulas";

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

/** P(Y < y) for one landed hit before truncation (crit mixture included). */
export function hitCdf(m: HitModel, y: number): number {
  if (m.mod <= 0) return y > 0 ? 1 : 0;
  let out = 0;
  for (const { p, base, a, b } of m.parts) {
    if (m.critRate < 1) out += p * (1 - m.critRate) * sumUniformCdf(y / m.mod - base, a, b);
    if (m.critRate > 0) out += p * m.critRate * sumUniformCdf(y / (m.mod * m.critHit) - base, a, b);
  }
  return out;
}

/** P(truncated, clamped landed hit < t) for an integer t. */
function hitBelow(m: HitModel, t: number): number {
  if (t <= m.cap.min) return 0;
  if (t > m.cap.max) return 1;
  return hitCdf(m, t);
}

const inCap = (m: HitModel, y: number) => wholeDamage(Math.max(m.cap.min, Math.min(m.cap.max, y)));

/** Smallest possible landed hit, as the game shows it (a crit only if every hit crits). */
export function minHit(m: HitModel): number {
  return inCap(m, m.mod * Math.min(...m.parts.map((x) => x.base)) * (m.critRate >= 1 ? m.critHit : 1));
}

function maxHit(m: HitModel): number {
  return inCap(m, m.mod * Math.max(...m.parts.map((x) => x.base + x.a + x.b)) * (m.critRate > 0 ? m.critHit : 1));
}

/** Distribution of the total damage of n hits. */
type SumDist =
  | { kind: "grid"; n: number; h: number; shift: number; mass: Float64Array }
  | { kind: "normal"; n: number; mean: number; sd: number };

const WORK = 1600; // bins × hits budget: cost ≈ WORK² / 2 multiply-adds
const MAX_EXACT_HITS = 75;

/** One landed hit as bins of width h. */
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

/** The same with misses mixed in, at 0. */
function withMisses(m: HitModel, mass: Float64Array): Float64Array {
  if (m.hitRate >= 1) return mass;
  const out = mass.map((x) => x * m.hitRate);
  out[0]! += 1 - m.hitRate;
  return out;
}
/** Middle of a bin of totals: a landed hit sits (h − 1) / 2 above its bin's start, a miss does not. */
const shiftOf = (m: HitModel, n: number, h: number) => (n * m.hitRate * (h - 1)) / 2;
const sureTotal = (m: HitModel, n: number) => (m.hitRate >= 1 ? minHit(m) * n : 0);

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

const moments = new WeakMap<HitModel, { mean: number; variance: number }>();
/** Mean and variance of one truncated hit (misses included), from a fine histogram. */
function hitMoments(m: HitModel): { mean: number; variance: number } {
  const known = moments.get(m);
  if (known) return known;
  const { h, mass } = histogram(m, 2000);
  let s1 = 0;
  let s2 = 0;
  for (let j = 0; j < mass.length; j++) {
    const v = j * h + (h - 1) / 2;
    s1 += mass[j]! * v;
    s2 += mass[j]! * v * v;
  }
  const mean = s1 * m.hitRate;
  const out = { mean, variance: Math.max(0, s2 * m.hitRate - mean * mean) };
  moments.set(m, out);
  return out;
}

function sumDist(m: HitModel, n: number): SumDist {
  if (n > MAX_EXACT_HITS) {
    const { mean, variance } = hitMoments(m);
    return { kind: "normal", n, mean: n * mean, sd: Math.sqrt(n * variance) };
  }
  const bins = Math.max(32, Math.min(256, Math.floor(WORK / Math.max(1, n))));
  const { h, mass: landed } = histogram(m, bins);
  const mass = withMisses(m, landed);
  // n-fold convolution by repeated squaring
  let acc: Float64Array | null = null;
  for (let k = n, power = mass; ; power = convolve(power, power)) {
    if (k & 1) acc = acc ? convolve(acc, power) : power;
    k >>= 1;
    if (!k) break;
  }
  return { kind: "grid", n, h, shift: shiftOf(m, n, h), mass: acc! };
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
// Grid index j holds totals around rep(j) = j·h + shift; its mass is
// treated as spread evenly over [rep − h/2, rep + h/2] so the answers move
// smoothly with the stats. Totals are whole numbers, so "total ≥ HP" is cut at
// HP − 0.5: with h = 1 that is exact.

function tail(d: SumDist, total: number): number {
  const hp = total - 0.5;
  if (d.kind === "normal") return d.sd <= 0 ? (d.mean >= hp ? 1 : 0) : 1 - normCdf((hp - d.mean) / d.sd);
  const { h, shift, mass } = d;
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
  if (d.kind === "normal") return Math.max(0, d.mean + d.sd * normInv(1 - conf) + 0.5);
  const { h, shift, mass } = d;
  let cum = 0;
  for (let j = mass.length - 1; j >= 0; j--) {
    const mj = mass[j]!;
    if (cum + mj >= conf && mj > 0) {
      const rep = j * h + shift;
      return rep + h / 2 - ((conf - cum) / mj) * h + 0.5;
    }
    cum += mj;
  }
  return 0;
}

// ---- public API ----------------------------------------------------------

/** Bounds on casts to kill: `best` if every hit is the largest, `worst` if every hit is the smallest (no such bound when hits can miss). */
function castBounds(m: HitModel, hp: number): { best: number; worst: number } {
  const per = (hit: number) => Math.max(1, Math.ceil(hp / Math.max(1, hit * m.hitsPerCast)));
  return { best: per(maxHit(m)), worst: m.hitRate >= 1 ? per(minHit(m)) : Infinity };
}

/** P(the monster dies within `casts` casts). */
export function killChance(m: HitModel, hp: number, casts: number): number {
  if (casts <= 0) return 0;
  if (m.hitRate <= 0) return 0;
  const n = casts * m.hitsPerCast;
  if (sureTotal(m, n) >= hp) return 1;
  if (maxHit(m) * n < hp) return 0;
  return tail(sumDist(m, n), hp);
}

/** killChance for the same attack with all damage multiplied by k: k → P(kill). One convolution for every k. */
export function killChanceByScale(m: HitModel, hp: number, casts: number): (k: number) => number {
  if (m.hitRate <= 0) return () => 0;
  const n = casts * m.hitsPerCast;
  const d = sumDist(m, n);
  const [lo, hi] = [sureTotal(m, n), maxHit(m) * n];
  return (k) => (k <= 0 || hi * k < hp ? 0 : lo * k >= hp ? 1 : tail(d, hp / k));
}

/**
 * Total damage of `casts` casts that is reached with probability `conf`
 * (conf = 1 uses the smallest possible hits, exactly as the game rolls them).
 */
export function damageQuantile(m: HitModel, casts: number, conf: number): number {
  const n = casts * m.hitsPerCast;
  if (m.hitRate <= 0) return 0;
  if (conf >= 0.99995) return sureTotal(m, n);
  return quantile(sumDist(m, n), conf);
}

/** Smallest number of casts that kills with at least probability `conf`; Infinity if no number does. */
export function castsAtConfidence(m: HitModel, hp: number, conf: number): number {
  if (m.hitRate <= 0) return Infinity;
  const { best, worst } = castBounds(m, hp);
  if (conf >= 0.99995 || best >= worst) return worst;
  // The chance only grows with the casts: start near the normal estimate, then close in.
  const { mean, variance } = hitMoments(m);
  const z = normInv(conf);
  const root = (z * Math.sqrt(variance) + Math.sqrt(z * z * variance + 4 * mean * hp)) / (2 * mean);
  let k = Math.max(best, Math.min(worst, Math.ceil((root * root) / m.hitsPerCast)));
  while (k > best && killChance(m, hp, k - 1) >= conf) k--;
  while (k < worst && killChance(m, hp, k) < conf) k++;
  return k;
}

/** Average number of casts per kill: 1 + the chances of still being alive after 1, 2, … casts. */
export function meanCasts(m: HitModel, hp: number): number {
  if (m.hitRate <= 0) return Infinity;
  const { best, worst } = castBounds(m, hp);
  if (best >= worst) return worst;
  const hpc = m.hitsPerCast;
  const top = castsAtConfidence(m, hp, 0.9999);
  if (top * hpc > MAX_EXACT_HITS) {
    // Many hits: average hits to pass the HP (renewal theory), rounded up to whole casts on average.
    const { mean, variance } = hitMoments(m);
    const hits = hp / mean + (variance + mean * mean) / (2 * mean * mean);
    return Math.max(best, Math.min(worst, hits / hpc + (hpc - 1) / (2 * hpc)));
  }
  let mean = best;
  const { h, mass: landed } = histogram(m, Math.max(32, Math.min(256, Math.floor(WORK / (top * hpc)))));
  const mass = withMisses(m, landed);
  let acc = mass;
  let hits = 1;
  for (let k = 1; k < top; k++) {
    while (hits < k * hpc) { acc = convolve(acc, mass); hits++; }
    if (k >= best) mean += 1 - tail({ kind: "grid", n: hits, h, shift: shiftOf(m, hits, h), mass: acc }, hp);
  }
  return mean;
}

export interface KillCurve {
  casts: number[];
  p: number[]; // p[i] = P(kill within casts[i])
}

/**
 * P(kill within N casts), from the luckiest N until it is (almost) certain.
 * When that takes more than `maxRows` casts, evenly spaced counts around the
 * 90% one, so tough monsters still show the part where the chance moves.
 */
export function killCurve(m: HitModel, hp: number, maxRows = 12): KillCurve {
  if (m.hitRate <= 0) return { casts: [], p: [] };
  const { best, worst } = castBounds(m, hp);
  const last = castsAtConfidence(m, hp, 0.9999);
  let casts: number[];
  if (last - best < maxRows) casts = Array.from({ length: last - best + 1 }, (_, i) => best + i);
  else {
    const first = castsAtConfidence(m, hp, 0.005);
    const at90 = castsAtConfidence(m, hp, 0.9);
    const step = Math.max(1, Math.ceil((last - first) / (maxRows - 1)));
    const from = at90 - step * Math.floor((at90 - first) / step);
    casts = [];
    for (let k = from; casts.length < maxRows && k < last + step; k += step) casts.push(Math.min(k, worst));
  }
  return { casts, p: casts.map((k) => killChance(m, hp, k)) };
}
