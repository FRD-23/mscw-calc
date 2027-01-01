import type { AccuracyRule, WeaponType } from "./engine";
import type { SkillData } from "./data";

export interface JobDef {
  id: number;
  label: string;
  line: number[]; // job ids whose skills this job can use
  weapons: WeaponType[];
}

export const JOBS: JobDef[] = [
  { id: 100, label: "Warrior (job 1)", line: [100], weapons: ["sword1h", "sword2h", "axe1h", "axe2h", "blunt1h", "blunt2h", "spear", "polearm"] },
  { id: 110, label: "Fighter", line: [100, 110], weapons: ["sword1h", "sword2h", "axe1h", "axe2h"] },
  { id: 120, label: "Page", line: [100, 120], weapons: ["sword1h", "sword2h", "blunt1h", "blunt2h"] },
  { id: 130, label: "Spearman", line: [100, 130], weapons: ["spear", "polearm"] },
  { id: 200, label: "Magician (job 1)", line: [200], weapons: ["wand", "staff"] },
  { id: 210, label: "F/P Wizard", line: [200, 210], weapons: ["wand", "staff"] },
  { id: 220, label: "I/L Wizard", line: [200, 220], weapons: ["wand", "staff"] },
  { id: 230, label: "Cleric", line: [200, 230], weapons: ["wand", "staff"] },
  { id: 300, label: "Archer (job 1)", line: [300], weapons: ["bow", "crossbow"] },
  { id: 310, label: "Hunter", line: [300, 310], weapons: ["bow"] },
  { id: 320, label: "Crossbowman", line: [300, 320], weapons: ["crossbow"] },
  { id: 400, label: "Rogue (job 1)", line: [400], weapons: ["claw", "dagger"] },
  { id: 410, label: "Assassin", line: [400, 410], weapons: ["claw"] },
  { id: 420, label: "Bandit", line: [400, 420], weapons: ["dagger"] },
];

const MASTERY_KEYWORD: Partial<Record<WeaponType, string>> = {
  sword1h: "Sword", sword2h: "Sword", axe1h: "Axe", axe2h: "Axe", blunt1h: "Blunt", blunt2h: "Blunt",
  spear: "Spear", polearm: "Polearm", bow: "Bow", crossbow: "Crossbow", claw: "Claw", dagger: "Dagger",
};

/** The weapon mastery skill this job uses for this weapon, if any. */
export function findMasterySkill(job: JobDef, weapon: WeaponType, skills: SkillData[]): SkillData | undefined {
  const kw = MASTERY_KEYWORD[weapon];
  if (!kw) return undefined;
  const re = new RegExp(`^${kw}( Weapon)? Mastery$`);
  return skills.find((s) => job.line.includes(s.jobId) && re.test(s.name) && s.levels.some((l) => typeof l.mastery === "number"));
}

/** Mastery level (0–10 formula scale) for a mastery skill level (0 = not learned). */
export function masteryLevelFor(skill: SkillData | undefined, skillLevel: number): number {
  if (!skill || skillLevel <= 0) return 0;
  const lv = skill.levels[Math.min(skill.levels.length, skillLevel) - 1];
  return lv?.mastery ?? 0;
}

/** Attack Power a weapon mastery adds on its own (Claw Mastery: +20 at level 20). */
export function masteryAttackPower(skill: SkillData | undefined, skillLevel: number): number {
  if (skill?.name !== "Claw Mastery" || skillLevel <= 0) return 0;
  return skill.levels[Math.min(skill.levels.length, skillLevel) - 1]?.x ?? 0;
}

const SWORDS: WeaponType[] = ["sword1h", "sword2h"];
const AXES: WeaponType[] = ["axe1h", "axe2h"];
const BLUNTS: WeaponType[] = ["blunt1h", "blunt2h"];
/** Skills whose client text names the weapon they need. */
const SKILL_WEAPONS: Record<string, WeaponType[]> = {
  "Final Attack: Sword": SWORDS, "Final Attack: Axe": AXES, "Final Attack: Blunt Weapon": BLUNTS,
  "Final Attack: Spear": ["spear"], "Final Attack: Polearm": ["polearm"],
  "Final Attack: Bow": ["bow"], "Final Attack: Crossbow": ["crossbow"],
  "Double Stab": ["dagger"], "Savage Blow": ["dagger"], "Lucky Seven": ["claw"],
};
const SHOOTS: WeaponType[] = ["bow", "crossbow", "claw"];

export function skillFitsWeapon(s: SkillData, weapon: WeaponType): boolean {
  const list = SKILL_WEAPONS[s.name] ?? (s.kind === "weapon" && s.projectile ? SHOOTS : null);
  return !list || list.includes(weapon);
}

/** The attack skills this job can use with this weapon. */
export function attackSkillsFor(job: JobDef, skills: SkillData[], weapon: WeaponType): SkillData[] {
  return skills.filter((s) => s.attack && job.line.includes(s.jobId) && skillFitsWeapon(s, weapon));
}

/** How a class turns level and stats into Accuracy (NiaDB formulas). */
export function accuracyRule(job: JobDef): Pick<AccuracyRule, "main" | "div" | "add"> {
  if (job.id >= 400) return { main: "DEX", div: 4, add: 15 };
  if (job.id >= 300) return { main: "DEX", div: 4.8, add: 20 };
  if (job.id >= 200) return { main: "INT", div: 5.1, add: 20 };
  return { main: "DEX", div: 2.5, add: 10 };
}

/** The stat a class puts its points in. */
export function mainStat(job: JobDef): "STR" | "DEX" | "INT" | "LUK" {
  return job.id >= 400 ? "LUK" : job.id >= 300 ? "DEX" : job.id >= 200 ? "INT" : "STR";
}

export const isMage = (job: JobDef): boolean => job.id >= 200 && job.id < 300;

const MAIN_SPELL: Record<number, number> = { 200: 2001002, 210: 2101003, 220: 2201003, 230: 2301004 };
/** The spell a mage starts on; undefined for other jobs, which start on the basic attack. */
export function mainSpell(job: JobDef, skills: SkillData[]): SkillData | undefined {
  return skills.find((s) => s.id === MAIN_SPELL[job.id]) ?? (isMage(job) ? skills.find((s) => s.kind === "magic" && s.attack && job.line.includes(s.jobId)) : undefined);
}
