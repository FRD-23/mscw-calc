import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { buildMonsters, buildSkills, buildWeapons, sanitizePatch } from "../scripts/sync-osms.mjs";

// Fixed records: a balance patch must not turn these tests red (tests/data checks the live files).
const raw = JSON.parse(readFileSync(new URL("./fixtures/osms.json", import.meta.url), "utf8"));

describe("sync transforms on real OSMS records", () => {
  const monsters = buildMonsters(raw.monsters, raw.maps);
  const skills = buildSkills(raw.skills);
  const { weapons, unknownTypes } = buildWeapons(raw.items);

  it("Myewood keeps its client stats", () => {
    const m = monsters.find((x: { id: number }) => x.id === 61);
    expect(m).toMatchObject({ name: "Myewood", level: 54, hp: 3924, wdef: 20, mdef: 10, exp: 160 });
    expect(m.elements).toEqual({ Fire: "Weak", Lightning: "Strong" });
  });

  it("Arrow Bomb and Poison Breath get their damage from the level text", () => {
    for (const id of [3101004, 2101004]) {
      const s = skills.find((x: { id: number }) => x.id === id);
      expect((s.levels.at(-1).damage ?? 0) + (s.levels.at(-1).mad ?? 0)).toBeGreaterThan(50);
    }
  });

  it("maps are named by street and place; bosses keep their flag", () => {
    expect(monsters.find((x: { id: number }) => x.id === 62).maps[0]).toMatch(/.+: .+/);
    expect(monsters.find((x: { id: number }) => x.id === 700001).isBoss).toBe(true);
  });

  it("Crossbow Mastery lv20 maps to mastery level 10 (matches M = 0.77)", () => {
    const s = skills.find((x: { id: number }) => x.id === 3200000);
    expect(s.levels[19].mastery).toBe(10);
  });

  it("Iron Arrow is a weapon projectile with 180% at max", () => {
    const s = skills.find((x: { id: number }) => x.id === 3201004);
    expect(s).toMatchObject({ kind: "weapon", projectile: true, attack: true });
    expect(s.levels.at(-1).damage).toBe(180);
  });

  it("Cold Beam is magic with its own mastery", () => {
    const s = skills.find((x: { id: number }) => x.id === 2201003);
    expect(s.kind).toBe("magic");
    expect(s.levels.at(-1)).toMatchObject({ mad: 180, mastery: 10 });
  });

  it("Rower is a crossbow with 72 W.ATK", () => {
    expect(unknownTypes).toEqual([]);
    expect(weapons.find((w: { name: string }) => w.name === "Rower")).toMatchObject({ type: "crossbow", watk: 72, reqLevel: 50 });
  });

  it("sanitizePatch removes local paths and makes images absolute", () => {
    const out = sanitizePatch({
      before: { path: "C:/Users/x" }, after: { path: "C:/y" },
      sections: [{ key: "monsters", changed: [{ image: "./data/images/monsters/a.png" }], added: [{ image: "images/skills/1.png" }], removed: [] }],
    });
    expect(out.before.path).toBeUndefined();
    expect(out.sections[0].changed[0].image).toBe("https://osmsdataexplorer.com/data/images/monsters/a.png");
    expect(out.sections[0].added[0].image).toBe("https://osmsdataexplorer.com/data/current/images/skills/1.png");
  });
});
