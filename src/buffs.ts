// Attack buffs on top of the stat window: other classes' party skills (Rage,
// Meditation), your own class's attack-buff skills (Steal), and consumables.
//
// Stacking, as the client data and item texts describe it:
// - skill buffs ("indie" stats) add on top of everything;
// - consumables share one buff slot: a newer one replaces the older one,
//   except items whose text says "Stacks with other boost effects".

import type { BuffItem, SkillData } from "./data";

export interface BuffSkillDef {
  key: string; // skill id as a string (the key in the saved build)
  skill: SkillData;
  classes: string[]; // who can cast it (Meditation: F/P and I/L)
  self: boolean; // only your own class (Steal), not a party buff
}

const gives = (s: SkillData) => s.levels.some((l) => (l.indiePad ?? 0) > 0 || (l.indieMad ?? 0) > 0);

export function buffSkillDefs(skills: SkillData[], jobLine: number[]): BuffSkillDef[] {
  const byName = new Map<string, BuffSkillDef>();
  for (const s of skills) {
    if (s.mechanics !== "party_support" || !gives(s)) continue;
    const d = byName.get(s.name);
    if (d) d.classes.push(s.className);
    else byName.set(s.name, { key: String(s.id), skill: s, classes: [s.className], self: false });
  }
  const out = [...byName.values()];
  for (const s of skills) {
    if (s.mechanics === "party_support" || !gives(s) || !jobLine.includes(s.jobId)) continue;
    out.push({ key: String(s.id), skill: s, classes: [s.className], self: true });
  }
  return out;
}

export function skillBuffAt(s: SkillData, level: number): { pad: number; mad: number } {
  const lv = s.levels[Math.min(Math.max(1, Math.round(level)), s.levels.length) - 1];
  return { pad: lv?.indiePad ?? 0, mad: lv?.indieMad ?? 0 };
}

export interface BuffTotals { pad: number; mad: number; acc: number; parts: Array<{ name: string; pad: number; mad: number }> }

export function buffTotals(defs: BuffSkillDef[], items: BuffItem[], chosenSkills: Record<string, number>, chosenItems: number[]): BuffTotals {
  const parts: BuffTotals["parts"] = [];
  for (const d of defs) {
    const lv = chosenSkills[d.key] ?? 0;
    if (lv <= 0) continue;
    const b = skillBuffAt(d.skill, lv);
    if (b.pad || b.mad) parts.push({ name: d.skill.name, ...b });
  }
  // one shared slot for ordinary consumables: the last one chosen counts
  let slot: BuffItem | undefined;
  let acc = 0;
  for (const id of chosenItems) {
    const it = items.find((x) => x.id === id);
    if (!it) continue;
    if (it.stacks) { parts.push({ name: it.name, pad: it.pad, mad: it.mad }); acc += it.acc; }
    else slot = it;
  }
  if (slot) { parts.push({ name: slot.name, pad: slot.pad, mad: slot.mad }); acc += slot.acc; }
  return { acc, pad: parts.reduce((t, p) => t + p.pad, 0), mad: parts.reduce((t, p) => t + p.mad, 0), parts };
}

/** Pick or unpick an item; picking an ordinary consumable drops the other ordinary one. */
export function toggleItem(chosen: number[], item: BuffItem, items: BuffItem[]): number[] {
  if (chosen.includes(item.id)) return chosen.filter((id) => id !== item.id);
  const keep = item.stacks ? chosen : chosen.filter((id) => items.find((x) => x.id === id)?.stacks);
  return [...keep, item.id];
}
