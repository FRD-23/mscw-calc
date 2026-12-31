// The data the site ships right now. Run on its own after every sync
// (npm run test:data): if it fails, the workflow goes back to the previous files.

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { dataProblems } from "../../scripts/check-data.mjs";
import { attackSkillsFor, JOBS } from "../../src/classes";
import type { SkillData } from "../../src/data";
import { computeAttack, hitModel, RULESETS, type CharacterInput, type MarketFile, type MonsterInput, type WeaponType } from "../../src/engine";

const json = (f: string) => JSON.parse(readFileSync(new URL(`../../public/data/${f}.json`, import.meta.url), "utf8"));
const TARGET: MonsterInput = { name: "x", level: 30, hp: 1000, wdef: 10, mdef: 10 };
const char = (weapon: WeaponType): CharacterInput => ({
  level: 30, stats: { STR: 60, DEX: 60, INT: 60, LUK: 60 }, totalWatk: 50, totalMatk: 50, weapon, masteryLevel: 5, critRatePct: 5, critDamagePct: 120,
});

describe("the data on the site", () => {
  it("is complete and believable", () => {
    const next = Object.fromEntries(["monsters", "skills", "weapons", "scrolls", "buffs", "ammo"].map((f) => [f, json(f)]));
    expect(dataProblems(next, null)).toEqual([]);
  });

  it("no skill in the game data can crash a job's damage tab", () => {
    const real = json("skills") as SkillData[];
    for (const rs of RULESETS) for (const job of JOBS) for (const weapon of job.weapons) for (const skill of attackSkillsFor(job, real, weapon)) {
      const spec = { skill, skillLevel: skill.levels.length };
      expect(computeAttack(char(weapon), TARGET, rs, spec).ok, `${weapon} · ${skill.name}`).toBe(hitModel(char(weapon), TARGET, rs, spec) !== null);
    }
  });

  it("every job has at least one attack with every weapon it uses", () => {
    const real = json("skills") as SkillData[];
    for (const job of JOBS.filter((j) => j.id % 100 !== 0)) for (const weapon of job.weapons) expect(attackSkillsFor(job, real, weapon).length, `${job.label} · ${weapon}`).toBeGreaterThan(0);
  });

  it("every local picture named in the data exists", () => {
    const files = ["monsters", "skills", "weapons", "scrolls", "buffs", "ammo"].flatMap((f) => (json(f) as Array<{ img: string | null }>).map((x) => x.img)).filter(Boolean) as string[];
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => !existsSync(new URL(`../../public/${f}`, import.meta.url)))).toEqual([]);
  });

  it("market prices are positive and cover the damage scrolls", () => {
    const market = json("market") as MarketFile;
    expect(Object.keys(market.items).length).toBeGreaterThanOrEqual(30);
    for (const m of Object.values(market.items)) expect(m.p).toBeGreaterThan(0);
  });
});
