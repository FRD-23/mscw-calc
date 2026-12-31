// The saved build and which attacks it may hold. Made-up skills, so a game patch
// cannot break these; only the first test walks the real data, looking for crashes.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { attackSkillsFor, JOBS, mainSpell } from "../src/classes";
import { specialMonsterIds, type Ammo, type GameData, type SkillData } from "../src/data";
import { computeAttack, hitModel, RULESETS, type CharacterInput, type MonsterInput, type WeaponType } from "../src/engine";
import { buildReady, currentSkill, missingFields, repairBuild, setState, state, toCharacter } from "../src/ui/calc";

const RS = RULESETS[0]!;
const TARGET: MonsterInput = { name: "x", level: 30, hp: 1000, wdef: 10, mdef: 10 };
const char = (weapon: WeaponType): CharacterInput => ({
  level: 30, stats: { STR: 60, DEX: 60, INT: 60, LUK: 60 }, totalWatk: 50, totalMatk: 50, weapon, masteryLevel: 5, critRatePct: 5, critDamagePct: 120,
});
const make = (id: number, name: string, jobId: number, over: Partial<SkillData> = {}): SkillData => ({
  id, name, jobId, className: "", jobTier: null, mechanics: null, passive: false, maxLevel: 2, kind: "weapon", attack: true, projectile: false,
  icon: null, levels: [{ damage: 100 }, { damage: 120 }], ...over,
});
const spell = (id: number, name: string, jobId: number) => make(id, name, jobId, { kind: "magic", levels: [{ mad: 50 }, { mad: 60 }] });
const LUCKY_SEVEN = make(4001003, "Lucky Seven", 400, { projectile: true });
const skills = [
  make(1001001, "Power Strike", 100), make(1101000, "Final Attack: Sword", 110), make(1101001, "Final Attack: Axe", 110),
  spell(2001002, "Energy Bolt", 200), spell(2101003, "Fire Arrow", 210), spell(2201003, "Cold Beam", 220), spell(2301004, "Holy Arrow", 230),
  make(4001002, "Double Stab", 400), LUCKY_SEVEN, make(4001000, "Disorder", 400), make(4201003, "Savage Blow", 420),
  make(1101006, "Rage", 110, { attack: false, mechanics: "party_support", levels: [{ indiePad: 10 }, { indiePad: 40 }] }),
];
const arrow: Ammo = { id: 1, name: "Arrow", for: "crossbow", watk: 4, reqLevel: 0, icon: null, img: null };
const data = { skills, buffItems: [], ammo: [arrow], monsters: [] } as unknown as GameData;

describe("attack skills and weapons", () => {
  it("no skill in the game data can crash a job's damage tab", () => {
    const real = JSON.parse(readFileSync(new URL("../public/data/skills.json", import.meta.url), "utf8")) as SkillData[];
    for (const rs of RULESETS) for (const job of JOBS) for (const weapon of job.weapons) for (const skill of attackSkillsFor(job, real, weapon)) {
      const spec = { skill, skillLevel: skill.levels.length, simulate: false };
      expect(computeAttack(char(weapon), TARGET, rs, spec).ok, `${weapon} · ${skill.name}`).toBe(hitModel(char(weapon), TARGET, rs, spec) !== null);
    }
  });

  it("skills that name a weapon are only offered with it", () => {
    const offered = (jobId: number, weapon: WeaponType) => attackSkillsFor(JOBS.find((j) => j.id === jobId)!, skills, weapon).map((s) => s.name);
    expect(offered(400, "dagger")).toEqual(["Double Stab", "Disorder"]);
    expect(offered(400, "claw")).toEqual(["Lucky Seven", "Disorder"]);
    expect(offered(420, "dagger")).toEqual(["Double Stab", "Disorder", "Savage Blow"]);
    expect(offered(110, "axe2h")).toEqual(["Power Strike", "Final Attack: Axe"]);
  });

  it("a skill the weapon cannot use gives a reason instead of an exception", () => {
    const spec = { skill: LUCKY_SEVEN, skillLevel: 1 };
    expect(computeAttack(char("dagger"), TARGET, RS, spec)).toMatchObject({ ok: false, reason: { en: "Lucky Seven cannot be used with Dagger." } });
    expect(hitModel(char("dagger"), TARGET, RS, spec)).toBeNull();
    expect(computeAttack(char("claw"), TARGET, RS, spec).ok).toBe(true);
  });
});

describe("the saved build", () => {
  const typed = { level: 35, STR: 4, DEX: 4, INT: 140, LUK: 45, watk: null, matk: 70, critRate: 5, critDamage: 120, buffs: {}, items: [], ammoId: 0, skillLevel: 1 };

  it("mages start on a spell and then only need M.ATK", () => {
    for (const job of JOBS.filter((j) => j.id >= 200 && j.id < 300)) {
      setState({ ...typed, jobId: job.id, weapon: "staff", skillId: 0 });
      expect(missingFields()).toHaveLength(1); // the wand hit runs on W.ATK
      repairBuild(data);
      expect(currentSkill(data)).toBe(mainSpell(job, skills));
      expect(state.skillLevel).toBe(2);
      expect(buildReady()).toBe(true);
    }
    expect(mainSpell(JOBS[0]!, skills)).toBeUndefined();
  });

  it("a mage who typed a W.ATK keeps the basic attack", () => {
    setState({ ...typed, jobId: 230, weapon: "wand", watk: 40, skillId: 0 });
    repairBuild(data);
    expect(state.skillId).toBe(0);
    expect(buildReady()).toBe(true);
  });

  it("a saved Lucky Seven with a dagger falls back to the basic attack; a skill that fits stays", () => {
    setState({ ...typed, jobId: 420, weapon: "dagger", watk: 60, skillId: LUCKY_SEVEN.id, skillLevel: 2 });
    expect(currentSkill(data)).toBeUndefined();
    repairBuild(data);
    expect(state).toMatchObject({ skillId: 0, skillLevel: 1 });
    setState({ skillId: 4201003, skillLevel: 2 });
    repairBuild(data);
    expect(currentSkill(data)?.name).toBe("Savage Blow");
  });

  it("buffs add Attack Power, ammo adds W.ATK", () => {
    setState({ ...typed, jobId: 320, weapon: "crossbow", watk: 83, skillId: 0, ammoId: arrow.id, buffs: { 1101006: 2 } });
    expect(toCharacter(data)).toMatchObject({ totalWatk: 87, attackPower: 40 });
    expect(toCharacter(data, false)).toMatchObject({ totalWatk: 83, attackPower: 0 });
  });
});

describe("special monsters", () => {
  it("field monsters stay; copies, summons, event and test monsters do not", () => {
    const list = [
      { id: 800032, name: "Myewood" }, { id: 61, name: "Myewood" }, { id: 700009, name: "King Clang" }, { id: 700010, name: "King Clang" },
      { id: 700001, name: "Jr. Balrog" }, { id: 810005, name: "Jr. Balrog" }, { id: 900001, name: "Turkey" }, { id: 9990001, name: "Test(Fire)" },
    ];
    expect([...specialMonsterIds(list)].sort((a, b) => a - b)).toEqual([700010, 800032, 810005, 900001, 9990001]);
  });
});
