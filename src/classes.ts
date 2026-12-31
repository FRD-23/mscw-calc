import type { WeaponType } from "./engine";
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

export function attackSkillsFor(job: JobDef, skills: SkillData[]): SkillData[] {
  return skills.filter((s) => s.attack && job.line.includes(s.jobId));
}
