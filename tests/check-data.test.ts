import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { dataProblems, priceProblems } from "../scripts/check-data.mjs";

const mob = (id: number, over = {}) => ({ id, name: `m${id}`, level: 10, hp: 100 + id, exp: 5, wdef: 1, mdef: 1, eva: 1, isBoss: id % 5 === 0, undead: id % 4 === 0, maps: ["a"], elements: id % 3 ? {} : { Fire: "Weak" }, ...over });
const good = () => ({
  monsters: Array.from({ length: 40 }, (_, i) => mob(i + 1)),
  skills: Array.from({ length: 20 }, (_, i) => ({ id: i, kind: i % 2 ? "magic" : "weapon", levels: [{ damage: i % 2 ? 0 : 150, mad: i % 2 ? 60 : 0, mastery: 5 }] })),
  weapons: Array.from({ length: 30 }, (_, i) => ({ id: i, watk: 40 + i, matk: 0 })),
  scrolls: Array.from({ length: 30 }, (_, i) => ({ id: i, name: `s${i}`, successRate: 60, gain: { incWAT: 2 } })),
  buffs: [{ id: 1 }], ammo: [{ id: 1 }],
});
type Data = ReturnType<typeof good>;
const after = (change: (d: Data) => void) => { const d = good(); change(d); return dataProblems(d, good()) as string[]; };

describe("new game data is refused when it does not look right", () => {
  it("the same data, or an ordinary balance patch, is fine", () => {
    expect(dataProblems(good(), null)).toEqual([]);
    expect(after(() => {})).toEqual([]);
    expect(after((d) => { d.monsters.forEach((m) => { m.hp *= 1.3; }); d.monsters.push(mob(99)); d.skills[0]!.levels[0]!.damage = 400; })).toEqual([]);
  });

  it.each<[string, (d: Data) => void, RegExp]>([
    ["boss flag gone", (d) => d.monsters.forEach((m) => { m.isBoss = false; }), /boss/],
    ["maps gone", (d) => d.monsters.forEach((m) => { m.maps = []; }), /map/],
    ["half the monsters gone", (d) => { d.monsters.length = 20; }, /monsters: 40 → 20/],
    ["HP in other units", (d) => d.monsters.forEach((m) => { m.hp *= 1000; }), /monster HP/],
    ["HP missing on one", (d) => { (d.monsters[3] as { exp: unknown }).exp = null; }, /missing or negative/],
    ["skill damage renamed", (d) => d.skills.forEach((s) => { s.levels = [{ damage: 0, mad: 0, mastery: 5 }]; }), /damage/],
    ["success rate as a fraction over 100", (d) => { d.scrolls[0]!.successRate = 600; }, /success rate/],
    ["no ammo", (d) => { d.ammo = []; }, /no ammo/],
  ])("%s", (_name, change, why) => {
    expect(after(change).join("\n")).toMatch(why);
  });
});

describe("new prices are refused when they do not look right", () => {
  const file = (updatedAt: string, f: (p: number, i: number) => number = (p) => p, n = 40) => ({ updatedAt, items: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { p: f(1000 * (i + 1), i) }])) });
  const prev = file("2026-12-29T12:00:00Z");
  it("normal days pass, a few wild prices included", () => {
    expect(priceProblems(file("2026-12-30T12:00:00Z", (p, i) => (i < 5 ? p * 8 : p * 1.2)), prev)).toEqual([]);
    expect(priceProblems(prev, null)).toEqual([]);
  });
  it("other units, missing rows, older or future files do not", () => {
    expect(priceProblems(file("2026-12-30T12:00:00Z", (p) => p / 1000), prev).join()).toMatch(/more than 3×/);
    expect(priceProblems(file("2026-12-30T12:00:00Z", undefined, 12), prev).join()).toMatch(/still have a price/);
    expect(priceProblems(file("2026-12-20T12:00:00Z"), prev).join()).toMatch(/older/);
    expect(priceProblems(file("2126-12-20T12:00:00Z"), prev).join()).toMatch(/future/);
    expect(priceProblems(file("soon"), prev).join()).toMatch(/unreadable/);
  });
  it("after two weeks without prices there is nothing to compare with", () => {
    expect(priceProblems(file("2027-01-20T12:00:00Z", (p) => p * 5), prev).filter((x: string) => !x.includes("future"))).toEqual([]);
  });
});
