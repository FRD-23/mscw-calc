// Formula rulesets, one per patch. Never edit an old ruleset in place: add a
// new one, so old golden tests keep passing against the patch they were taken in.
//
// Sources
// - MeowDB damage formulas: https://meowdb.com/msclassic/formulas/damage
// - MeowDB patch analysis 2026-12-09: https://meowdb.com/msclassic/patch-notes/2026-12-09
// - OSMS formulas (read from the v3.0.0 client): https://osmsdataexplorer.com — same
//   multipliers, mastery, swing odds, Lucky Seven 3.0 / 0.5, Iron Arrow 0.8^n, divisors
// - henesys.gg formulas (launch client + Dec 9): https://henesys.gg/guides/formulas — same
// - In-game screenshots (crossbow 2.5 -> 2.7): see tests/golden/

import { T } from "./text";
import type { Ruleset, SourcedValue, WeaponRule, WeaponType } from "./types";

const MEOWDB_DMG = "https://meowdb.com/msclassic/formulas/damage";
const MEOWDB_PATCH_1209 = "https://meowdb.com/msclassic/patch-notes/2026-12-09";
const MEOWDB_GUIDE = "https://meowdb.com/msclassic/guides/explaining-the-damage-formula";

const pub = (value: number, url = MEOWDB_DMG): SourcedValue<number>[] => [
  { value, source: "MeowDB", url, confidence: "published" },
];

type MultTable = Record<WeaponType, WeaponRule["mult"]>;

const STAT_BY_WEAPON: Record<WeaponType, Pick<WeaponRule, "label" | "primary" | "secondary">> = {
  sword1h: { label: "1H Sword", primary: "STR", secondary: ["DEX"] },
  sword2h: { label: "2H Sword", primary: "STR", secondary: ["DEX"] },
  axe1h: { label: "1H Axe", primary: "STR", secondary: ["DEX"] },
  axe2h: { label: "2H Axe", primary: "STR", secondary: ["DEX"] },
  blunt1h: { label: "1H Blunt Weapon", primary: "STR", secondary: ["DEX"] },
  blunt2h: { label: "2H Blunt Weapon", primary: "STR", secondary: ["DEX"] },
  spear: { label: "Spear", primary: "STR", secondary: ["DEX"] },
  polearm: { label: "Polearm", primary: "STR", secondary: ["DEX"] },
  dagger: { label: "Dagger", primary: "LUK", secondary: ["STR", "DEX"] },
  claw: { label: "Claw", primary: "LUK", secondary: ["STR", "DEX"] },
  bow: { label: "Bow", primary: "DEX", secondary: ["STR"] },
  crossbow: { label: "Crossbow", primary: "DEX", secondary: ["STR"] },
  wand: { label: "Wand", primary: "STR", secondary: ["DEX"] },
  staff: { label: "Staff", primary: "STR", secondary: ["DEX"] },
  barehand: { label: "Barehanded", primary: "STR", secondary: ["DEX"] },
};

function buildWeapons(mult: MultTable): Record<WeaponType, WeaponRule> {
  const out = {} as Record<WeaponType, WeaponRule>;
  for (const key of Object.keys(STAT_BY_WEAPON) as WeaponType[]) {
    out[key] = { ...STAT_BY_WEAPON[key], mult: mult[key] };
  }
  return out;
}

const ranged = (shoot: SourcedValue<number>[]) => ({
  swing: pub(1.0),
  stab: pub(1.0),
  mixed: pub(1.0),
  shoot,
});

// ---- v3.0.0 (Dec 9, 2026 "Hearth and Hollow") ---------------------------------
const MULT_V3: MultTable = {
  sword1h: { swing: pub(2.0, MEOWDB_PATCH_1209), stab: pub(2.0, MEOWDB_PATCH_1209), mixed: pub(2.0, MEOWDB_PATCH_1209) },
  sword2h: { swing: pub(2.5), stab: pub(2.5), mixed: pub(2.5) },
  axe1h: { swing: pub(2.6, MEOWDB_PATCH_1209), stab: pub(1.4, MEOWDB_PATCH_1209), mixed: pub(2.0) },
  blunt1h: { swing: pub(2.6, MEOWDB_PATCH_1209), stab: pub(1.4, MEOWDB_PATCH_1209), mixed: pub(2.0) },
  axe2h: { swing: pub(3.0), stab: pub(2.0), mixed: pub(2.5) },
  blunt2h: { swing: pub(3.0), stab: pub(2.0), mixed: pub(2.5) },
  spear: { swing: pub(1.5), stab: pub(3.5), mixed: pub(2.5) },
  polearm: { swing: pub(3.5), stab: pub(1.5), mixed: pub(2.5) },
  dagger: { swing: pub(1.0), stab: pub(2.0), mixed: pub(1.5) },
  claw: ranged(pub(2.5)),
  bow: ranged(pub(2.5)),
  crossbow: ranged([
    {
      value: 2.7,
      source: "In-game ATTACK range (lv61 DEX 312 STR 40 W.ATK 83 -> 637-815)",
      confidence: "verified",
      note: "Also published by MeowDB",
    },
  ]),
  wand: { swing: pub(2.0, MEOWDB_PATCH_1209), stab: pub(2.0, MEOWDB_PATCH_1209), mixed: pub(2.0, MEOWDB_PATCH_1209) },
  staff: { swing: pub(2.0, MEOWDB_PATCH_1209), stab: pub(2.0, MEOWDB_PATCH_1209), mixed: pub(2.0, MEOWDB_PATCH_1209) },
  barehand: { stab: pub(1.0), mixed: pub(1.0) },
};

const BASE_CONSTANTS: Ruleset["constants"] = {
  minBase: 0.8,
  maxBase: 1.0,
  statDiv: { normal: 100, close: 300 },
  apDiv: { normal: 50, closeSwing: 150, closeStab: 50 },
  mastery: { scale: 0.7, offset: 0.1, div: 10 },
  magicIntDiv: 125,
  swingOdds: 0.6, // NiaDB: an ordinary melee attack swings 60% of the time, stabs 40%
  crit: { baseRate: 0.05, baseDamage: 0.2 },
  levelGap: { quadK: 0.005, linK: 0.05, quadMaxGap: 9 },
  elements: { Immune: 0, Strong: 0.75, Neutral: 1, Weak: 1.25 },
  cap: { min: 1, max: 99999 },
  pierceFalloff: [
    { value: "compound08", source: "MeowDB", url: "https://meowdb.com/msclassic/guides/crossbowman-class-guide", confidence: "published", note: "0.8^i" },
  ],
};

const PROC = T(
  "Final Attack không bấm được ngay: mỗi lần đánh skill có 25% cơ hội mở nó trong 60 giây.",
  "Final Attack is not always ready: each attack skill has a 25% chance to unlock it for 60 seconds.",
);
const SKILL_OVERRIDES: Ruleset["skillOverrides"] = {
  "3001003": {
    action: "close",
    alwaysCrit: true,
    note: T(
      "Power Knockback luôn crit (mô tả skill) và dùng đòn đánh cận của vũ khí tầm xa (NiaDB).",
      "Power Knockback always crits (skill text) and uses the ranged weapon's close-range hit (NiaDB).",
    ),
  },
  "4001002": { action: "stab" }, // Double Stab
  "4201003": { action: "stab" }, // Savage Blow
  "4201002": {
    action: "swing",
    note: T(
      "Steal: tính theo kiểu chém (×1) như NiaDB ghi. Client không khoá kiểu đánh của skill này nên chưa chắc.",
      "Steal: counted as a swing (×1), as NiaDB lists it. The client does not fix this skill's action, so this is not certain.",
    ),
  },
  "1101005": { action: "mixed" }, "1201005": { action: "mixed" }, "1301005": { action: "mixed" }, // Rush
  "1101000": { note: PROC }, "1201000": { note: PROC }, "3101000": { note: PROC }, "3201000": { note: PROC },
  "1101001": { action: "swing", note: PROC }, "1201001": { action: "swing", note: PROC },
  "1301001": { action: "swing", note: PROC }, "1301000": { action: "stab", note: PROC },
  "4001003": { action: "shoot", weaponMult: 3.0, fixedMastery: 0.5, note: T("Lucky Seven: W = 3.0, M = 0.5 (MeowDB).", "Lucky Seven: W = 3.0, M = 0.5 (MeowDB).") },
  "4101002": { action: "shoot", weaponMult: 2.5, note: T("Drain: W = 2.5 (MeowDB).", "Drain: W = 2.5 (MeowDB).") },
  "3201004": {
    pierce: true,
    note: T(
      "Iron Arrow: các mục tiêu phía sau nhận ít damage hơn. Chọn 'Mục tiêu thứ' để xem.",
      "Iron Arrow: targets further back take less damage. Use 'Target number' to see them.",
    ),
  },
  "3101004": {
    weaponMult: 2.5,
    mobCount: 6,
    note: T(
      "Arrow Bomb: đây là damage của vụ nổ, trúng tới 6 con (NiaDB). Mũi tên có gây thêm damage cho con đầu hay không thì chưa rõ.",
      "Arrow Bomb: this is the explosion, which hits up to 6 monsters (NiaDB). Whether the arrow itself also damages the first one is not known.",
    ),
  },
  "1000": { unsupported: T("Three Snails gây damage cố định.", "Three Snails deals fixed damage.") },
  "2101003": { element: "Fire" },
  "2101004": { element: "Poison" },
  "2201003": { element: "Ice" },
  "2201004": { element: "Lightning" },
  "2301004": { element: "Holy" },
};

export const RULESET_V3_0_0: Ruleset = {
  id: "v3.0.0",
  patch: T("v3.0.0 Hearth and Hollow", "v3.0.0 Hearth and Hollow"),
  effectiveFrom: "2026-12-09",
  notes: T(
    "Nỏ 2.5→2.7, kiếm 1 tay 1.8→2.0, rìu/chùy 1 tay 2.4/1.2→2.6/1.4, đũa/gậy 1.8→2.0 (theo phân tích của MeowDB; Nexon không công bố số).",
    "Crossbow 2.5→2.7, 1H sword 1.8→2.0, 1H axe/blunt 2.4/1.2→2.6/1.4, wand/staff 1.8→2.0 (MeowDB analysis; Nexon did not publish numbers).",
  ),
  constants: BASE_CONSTANTS,
  weapons: buildWeapons(MULT_V3),
  skillOverrides: SKILL_OVERRIDES,
};

// ---- v2.1.0 (Nov 23 – Dec 8, 2026) ---------------------------------------------
const MULT_V2: MultTable = {
  ...MULT_V3,
  sword1h: { swing: pub(1.8, MEOWDB_GUIDE), stab: pub(1.8, MEOWDB_GUIDE), mixed: pub(1.8, MEOWDB_GUIDE) },
  axe1h: { swing: pub(2.4, MEOWDB_GUIDE), stab: pub(1.2, MEOWDB_GUIDE), mixed: pub(1.8, MEOWDB_GUIDE) },
  blunt1h: { swing: pub(2.4, MEOWDB_GUIDE), stab: pub(1.2, MEOWDB_GUIDE), mixed: pub(1.8, MEOWDB_GUIDE) },
  crossbow: ranged([
    { value: 2.5, source: "In-game ATTACK range (DEX 304 STR 40 W.ATK 83 -> 585-747)", confidence: "verified" },
  ]),
  wand: { swing: pub(1.8, MEOWDB_GUIDE), stab: pub(1.8, MEOWDB_GUIDE), mixed: pub(1.8, MEOWDB_GUIDE) },
  staff: { swing: pub(1.8, MEOWDB_GUIDE), stab: pub(1.8, MEOWDB_GUIDE), mixed: pub(1.8, MEOWDB_GUIDE) },
};

export const RULESET_V2_1_0: Ruleset = {
  id: "v2.1.0",
  patch: T("v2.1.0 (trước Hearth and Hollow)", "v2.1.0 (before Hearth and Hollow)"),
  effectiveFrom: "2026-11-23",
  notes: T("Hệ số vũ khí trước 9/12, theo guide ngày 21/10 của MeowDB. % damage của skill vẫn là số hiện tại.", "Weapon multipliers before Dec 9, from MeowDB's Oct 21 guide. Skill damage % is still today's."),
  constants: BASE_CONSTANTS,
  weapons: buildWeapons(MULT_V2),
  // Before Dec 9, Final Attack with these weapons used the midpoint of swing and stab.
  skillOverrides: { ...SKILL_OVERRIDES, ...Object.fromEntries(["1101001", "1201001", "1301000", "1301001"].map((id) => [id, { action: "mixed" as const, note: PROC }])) },
};

export const RULESETS: Ruleset[] = [RULESET_V3_0_0, RULESET_V2_1_0];
export const DEFAULT_RULESET = RULESET_V3_0_0;

/** Saved builds hold LATEST unless the reader picked an older patch, so they move on with a new ruleset. */
export const LATEST = "latest";
export function getRuleset(id: string): Ruleset {
  return RULESETS.find((x) => x.id === id) ?? DEFAULT_RULESET;
}
