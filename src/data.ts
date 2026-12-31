// Loads the slim data files written by scripts/sync-osms.mjs.

import type { MarketFile, ScrollInfo, SkillInfo, WeaponType } from "./engine";

export interface Monster {
  id: number; name: string; level: number; hp: number; mp: number; exp: number;
  isBoss: boolean; undead: boolean; wdef: number; mdef: number; acc: number; eva: number; watk: number;
  elements: Record<string, "Weak" | "Strong" | "Immune">; icon: string | null; img?: string | null; maps: string[]; duplicateName: boolean;
}

/**
 * Monsters you do not meet on an ordinary map: copies made for party quests and
 * special maps, summoned bosses, event and test monsters. In the client they sit
 * at id 800000 and up; a special-map copy of a field boss follows the original.
 */
export function specialMonsterIds(monsters: Pick<Monster, "id" | "name">[]): Set<number> {
  const special = new Set<number>();
  const names = new Set<string>();
  for (const m of [...monsters].sort((a, b) => a.id - b.id)) {
    if (m.id >= 800000 || names.has(m.name)) special.add(m.id);
    names.add(m.name);
  }
  return special;
}

export interface SkillData extends SkillInfo {
  jobTier: string | null; mechanics: string | null; passive: boolean; maxLevel: number;
  attack: boolean; icon: string | null; img?: string | null;
  levels: Array<SkillInfo["levels"][number] & { crtX?: number; crdX?: number; x?: number; indiePad?: number; indieMad?: number; time?: number }>;
}

export interface Weapon {
  id: number; name: string; type: WeaponType; reqLevel: number; req: Record<string, number>;
  watk: number; matk: number; slots: number; attackSpeed: number | null; classes: string[]; icon: string | null; img?: string | null;
}

export interface ScrollData extends ScrollInfo {
  icon: string | null; img?: string | null;
}

export interface Meta {
  clientBuild: string; dataUpdatedAt: string; syncedAt: string; source: string; sourceUrl: string; credit: string;
  counts: Record<string, number>;
}

export interface PatchIndexEntry {
  id: string; label: string; kind: string; phase: string | null; date: string;
  beforeVersion: string | null; afterVersion: string | null;
}

export interface PatchEntry {
  id: string; name: string; image?: string; badges?: string[]; group?: string;
  description?: string;
  meta?: Array<{ label: string; value?: string; items?: Array<{ name: string; image?: string }> }>;
  fields?: Array<{ field: string; label: string; before?: string; after?: string; long?: boolean }>;
}

export interface PatchSection {
  key: string; label: string; counts: { added: number; removed: number; changed: number };
  note: string | null; added: PatchEntry[]; removed: PatchEntry[]; changed: PatchEntry[];
}

export interface PatchDiff {
  before: { label: string; date: string; version?: string };
  after: { label: string; date: string; version?: string };
  totals: { added: number; removed: number; changed: number };
  sections: PatchSection[];
}

/** A consumable that raises attack for a while (from the client data). */
export interface BuffItem {
  id: number; name: string; pad: number; mad: number; acc: number;
  timeSec: number | null; stacks: boolean; event: boolean; icon: string | null; img: string | null;
}

/** Arrows and throwing stars; their W.ATK adds to the weapon's when shooting. */
export interface Ammo { id: number; name: string; for: "bow" | "crossbow" | "claw"; watk: number; reqLevel: number; icon: string | null; img: string | null }

export interface GameData {
  meta: Meta; monsters: Monster[]; skills: SkillData[]; weapons: Weapon[]; scrolls: ScrollData[]; patches: PatchIndexEntry[];
  market: MarketFile | null; // automatic Free Market prices; null when the file is missing
  buffItems: BuffItem[];
  ammo: Ammo[];
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Không tải được ${path} (HTTP ${res.status})`);
  return res.json() as Promise<T>;
}

/** Loads every data file; `onProgress(done, total)` fires as each one arrives (for the loading bar). */
export async function loadData(onProgress?: (done: number, total: number) => void): Promise<GameData> {
  let done = 0;
  const TOTAL = 9;
  const tick = <T>(p: Promise<T>): Promise<T> => p.finally(() => onProgress?.(++done, TOTAL));
  const [meta, monsters, skills, weapons, idx, scrolls, market, buffItems, ammo] = await Promise.all([
    tick(getJson<Meta>("./data/meta.json")),
    tick(getJson<Monster[]>("./data/monsters.json")),
    tick(getJson<SkillData[]>("./data/skills.json")),
    tick(getJson<Weapon[]>("./data/weapons.json")),
    tick(getJson<{ diffs: PatchIndexEntry[] }>("./data/patches/index.json")),
    tick(getJson<ScrollData[]>("./data/scrolls.json").catch(() => [] as ScrollData[])),
    tick(getJson<MarketFile>("./data/market.json").catch(() => null)),
    tick(getJson<BuffItem[]>("./data/buffs.json").catch(() => [] as BuffItem[])),
    tick(getJson<Ammo[]>("./data/ammo.json").catch(() => [] as Ammo[])),
  ]);
  return { meta, monsters, skills, weapons, scrolls, patches: idx.diffs, market, buffItems, ammo };
}

const patchCache = new Map<string, Promise<PatchDiff>>();
export function loadPatch(id: string): Promise<PatchDiff> {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) return Promise.reject(new Error("Bad patch id"));
  let p = patchCache.get(id);
  if (!p) {
    p = getJson<PatchDiff>(`./data/patches/${id}.json`);
    patchCache.set(id, p);
    p.catch(() => patchCache.delete(id));
  }
  return p;
}
