import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buffSkillDefs, buffTotals, skillBuffAt, toggleItem } from "../src/buffs";
import type { BuffItem, SkillData } from "../src/data";

// Fixed records: a balance patch must not turn these tests red (tests/data checks the live files).
const { skills, items } = JSON.parse(readFileSync(new URL("./fixtures/buffs.json", import.meta.url), "utf8")) as { skills: SkillData[]; items: BuffItem[] };
const item = (name: string) => items.find((x) => x.name === name)!;

describe("buffs from the client data", () => {
  it("party buffs: Rage and one Meditation for both wizards; Steal only for Bandits", () => {
    const crossbow = buffSkillDefs(skills, [300, 320]);
    expect(crossbow.map((d) => d.skill.name).sort()).toEqual(["Meditation", "Rage"]);
    expect(crossbow.find((d) => d.skill.name === "Meditation")!.classes.sort()).toEqual(["F/P Wizard", "I/L Wizard"]);
    expect(buffSkillDefs(skills, [400, 420]).some((d) => d.skill.name === "Steal" && d.self)).toBe(true);
  });

  it("Rage gives +10 at level 1 and +40 at level 30", () => {
    const rage = skills.find((s) => s.name === "Rage")!;
    expect(skillBuffAt(rage, 1).pad).toBe(10);
    expect(skillBuffAt(rage, 30).pad).toBe(40);
    expect(skillBuffAt(rage, 99).pad).toBe(40);
  });

  it("potions share one slot; Inkwell's Blessing stacks", () => {
    const wp = item("Warrior Potion"), cider = item("Cider"), ink = item("Inkwell's Blessing");
    let chosen = toggleItem([], wp, items);
    chosen = toggleItem(chosen, ink, items);
    chosen = toggleItem(chosen, cider, items);
    expect(chosen.sort()).toEqual([cider.id, ink.id].sort());
    const defs = buffSkillDefs(skills, [300, 320]);
    const rage = defs.find((d) => d.skill.name === "Rage")!;
    const t = buffTotals(defs, items, { [rage.key]: 30 }, chosen);
    expect(t.pad).toBe(40 + 15 + 50);
    expect(toggleItem(chosen, cider, items)).toEqual([ink.id]);
  });
});
