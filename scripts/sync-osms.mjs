#!/usr/bin/env node
// Sync game data from OSMS Data Explorer (CC BY 4.0) into public/data/.
//
// Safe by design ("fail closed"):
//   1. Fetch meta.json (≈2 KB). Stop if schema_version is not 1 (v2 = needs review).
//   2. Download only files whose sha256 changed since the last run (data/osms-state.json).
//   3. Verify sha256 + byte size of every download, then validate the records.
//   4. Sanity checks (record counts must not collapse, core fields present).
//   5. Build the slim files the site uses into a temp folder.
//   6. Only if every step passed: swap the temp folder in and update the state.
// Any failure exits with code 1 and leaves public/data untouched, so the live
// site keeps the last good data.
//
// Patch diffs (data/current/patch_notes*) are not part of OSMS's stable v1
// contract, so a problem there is reported as a warning and does not block
// the main data update.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile, cp } from "node:fs/promises";
import { acceptAnything, dataProblems } from "./check-data.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATE_FILE = path.join(ROOT, "data", "osms-state.json");
const RAW_DIR = path.join(ROOT, "data", "osms-raw");
const OUT_DIR = path.join(ROOT, "public", "data");
const REPORT_FILE = path.join(ROOT, "data", "sync-report.md");

// Both bases serve the same official dataset: osmsdataexplorer.com is the
// GitHub Pages site of the ohmi69/osms_datamine_dashboard repository.
const BASES = [
  process.env.OSMS_BASE,
  "https://osmsdataexplorer.com/data",
  "https://raw.githubusercontent.com/ohmi69/osms_datamine_dashboard/main/data",
].filter(Boolean);
const PUBLIC_BASE = "https://osmsdataexplorer.com/data";
const FILES = ["monsters.json", "skills.json", "items.json", "maps.json"];
const USER_AGENT = "mscw-calc-sync/0.1 (personal, non-commercial; credits OSMS Data Explorer)";
const CREDIT = "Data from OSMS Data Explorer (https://osmsdataexplorer.com), CC BY 4.0";

const log = (...a) => console.log("[sync]", ...a);
const warnings = [];
const warn = (msg) => { warnings.push(msg); console.warn("[sync] WARN", msg); };

// ---------- network ----------
async function fetchWithRetry(url, { tries = 3, timeoutMs = 30000 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429 || res.status >= 500) {
        const wait = Number(res.headers.get("retry-after")) * 1000 || 2000 * 2 ** i;
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        await new Promise((r) => setTimeout(r, Math.min(wait, 60000)));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i));
    }
  }
  throw lastErr;
}

/** Try each base in order; return the first that serves the path. */
async function fetchFromBases(relPath, opts) {
  const errors = [];
  for (const base of BASES) {
    try {
      const buf = await fetchWithRetry(`${base}/${relPath}`, opts);
      return { buf, base };
    } catch (e) {
      errors.push(`${base}: ${e.message}`);
    }
  }
  throw new Error(`Could not fetch ${relPath}\n  ${errors.join("\n  ")}`);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// ---------- schemas (loose: unknown fields are kept, core fields are required) ----------
const MetaSchema = z.object({
  schema_version: z.number(),
  client_build: z.string().min(6),
  data_updated_at: z.string(),
  files: z.record(z.object({ sha256: z.string().length(64), bytes: z.number().int().positive(), records: z.number().int().nonnegative() }).passthrough()),
}).passthrough();

const MonsterSchema = z.object({
  id: z.number().int(),
  name: z.string(), // a few unused client entries have an empty name
  level: z.number().int().nonnegative(),
  hp: z.number().nonnegative(),
  exp: z.number().nonnegative().optional(),
  stats: z.object({ PDDamage: z.number().optional(), MDDamage: z.number().optional(), acc: z.number().optional(), eva: z.number().optional() }).passthrough().optional(),
  elements: z.record(z.enum(["Weak", "Strong", "Immune"])).optional(),
  spawns: z.array(z.object({ map_id: z.number().int() }).passthrough()).optional(),
}).passthrough();

const SkillSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  job_id: z.number().int(),
  levels: z.array(z.record(z.any())).optional(),
}).passthrough();

const ItemSchema = z.object({ id: z.number().int(), name: z.string() }).passthrough();
const MapSchema = z.object({ id: z.number().int(), name: z.string() }).passthrough();
const SCHEMAS = { "monsters.json": MonsterSchema, "skills.json": SkillSchema, "items.json": ItemSchema, "maps.json": MapSchema };

function validateArray(file, data) {
  if (!Array.isArray(data)) throw new Error(`${file}: expected a JSON array`);
  const schema = SCHEMAS[file];
  const bad = [];
  data.forEach((rec, i) => {
    const r = schema.safeParse(rec);
    if (!r.success) bad.push(`#${i} id=${rec?.id}: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`);
  });
  if (bad.length) throw new Error(`${file}: ${bad.length} invalid records, e.g.\n  ${bad.slice(0, 5).join("\n  ")}`);
}

// ---------- transforms (pure; unit-tested in tests/sync.test.ts) ----------
export function buildMonsters(monsters, maps) {
  const mapName = new Map(maps.map((m) => [m.id, m.street_name ? `${m.street_name}: ${m.name}` : m.name]));
  const nameCount = new Map();
  for (const m of monsters) nameCount.set(m.name, (nameCount.get(m.name) ?? 0) + 1);
  return monsters.map((m) => ({
    id: m.id,
    name: m.name || `Monster #${m.id}`,
    level: m.level,
    hp: m.hp,
    mp: m.mp ?? 0,
    exp: m.exp ?? 0,
    isBoss: !!m.is_boss,
    undead: !!m.undead,
    wdef: m.stats?.PDDamage ?? 0,
    mdef: m.stats?.MDDamage ?? 0,
    acc: m.stats?.acc ?? 0,
    eva: m.stats?.eva ?? 0,
    watk: m.stats?.PADamage ?? 0,
    elements: m.elements ?? {},
    icon: m.icon_url ?? null,
    maps: [...new Set((m.spawns ?? []).map((s) => mapName.get(s.map_id)).filter(Boolean))],
    duplicateName: (nameCount.get(m.name) ?? 0) > 1,
  }));
}

const SKILL_KEYS = ["damage", "mad", "mastery", "mobCount", "attackCount", "bulletCount", "mpCon", "prop", "crtX", "crdX", "x", "indiePad", "indieMad", "time", "dot", "dotTime"];
const ATTACKS = new Set(["attack", "action_hitbox", "weapon_projectile", "magic_projectile"]);
/** Arrow Bomb and Poison Breath leave their damage out of the number fields: read it from the level text. */
function damageFromText(skill, levels) {
  if (!ATTACKS.has(skill.mechanics) || levels.some((l) => (l.damage ?? 0) > 0 || (l.mad ?? 0) > 0)) return levels;
  const texts = skill.level_descriptions ?? [];
  if (texts.length !== levels.length) return levels;
  const num = (re, i) => { const m = re.exec(texts[i] ?? ""); return m ? Number(m[1]) : undefined; };
  return levels.map((lv, i) => {
    const got = {
      damage: num(/(?:^|[;,]\s*)damage (\d+)%/i, i),
      mad: num(/(?:^|[;,]\s*)Basic Attack (\d+)/i, i),
      mastery: num(/Mastery level (\d+)/i, i),
      dot: num(/deals (\d+) Basic Attack over/i, i),
      dotTime: num(/Basic Attack over (\d+) sec/i, i),
      prop: num(/(\d+)% success rate/i, i),
    };
    if (got.damage === undefined && got.mad === undefined) return lv;
    return { ...lv, ...Object.fromEntries(Object.entries(got).filter(([, v]) => v !== undefined)) };
  });
}

export function buildSkills(skills) {
  return skills
    .filter((s) => s.class_name && Array.isArray(s.levels) && s.levels.length > 0)
    .map((s) => {
      const levels = damageFromText(s, s.levels.map((lv) => Object.fromEntries(SKILL_KEYS.filter((k) => typeof lv[k] === "number").map((k) => [k, lv[k]]))));
      const hasMad = levels.some((l) => (l.mad ?? 0) > 0);
      const hasDmg = levels.some((l) => (l.damage ?? 0) > 0);
      return {
        id: s.id,
        name: s.name,
        className: s.class_name,
        jobId: s.job_id,
        jobTier: s.job_tier ?? null,
        mechanics: s.mechanics ?? null,
        passive: !!s.passive,
        maxLevel: s.max_level ?? levels.length,
        kind: hasMad ? "magic" : "weapon",
        attack: hasMad || hasDmg,
        projectile: s.mechanics === "weapon_projectile" || s.mechanics === "magic_projectile",
        icon: s.icon_url ?? null,
        levels,
      };
    });
}

const WEAPON_TYPE = {
  "1H Sword": "sword1h", "2H Sword": "sword2h", "1H Axe": "axe1h", "2H Axe": "axe2h",
  "1H Blunt Weapon": "blunt1h", "2H Blunt Weapon": "blunt2h", Spear: "spear", Polearm: "polearm",
  Dagger: "dagger", Claw: "claw", Bow: "bow", Crossbow: "crossbow", Wand: "wand", Staff: "staff",
};
export function buildWeapons(items) {
  const unknown = new Set();
  const out = [];
  for (const it of items) {
    if (!it.weapon) continue;
    const type = WEAPON_TYPE[it.weapon.type];
    if (!type) { unknown.add(it.weapon.type); continue; }
    const st = it.stats ?? {};
    out.push({
      id: it.id, name: it.name, type,
      reqLevel: st.reqLevel ?? 0,
      req: { STR: st.reqSTR ?? 0, DEX: st.reqDEX ?? 0, INT: st.reqINT ?? 0, LUK: st.reqLUK ?? 0 },
      watk: st.incWAT ?? st.incPAD ?? 0,
      matk: st.incMAD ?? 0,
      slots: st.tuc ?? 0,
      attackSpeed: st.attackSpeed ?? null,
      classes: it.req_classes ?? [],
      icon: it.icon_url ?? null,
    });
  }
  return { weapons: out, unknownTypes: [...unknown] };
}

/** Make a patch diff safe to publish: drop local paths, make image links absolute. */
export function sanitizePatch(diff) {
  const absolutize = (img) => {
    if (typeof img !== "string" || !img) return img;
    if (/^https?:\/\//.test(img)) return img;
    if (img.startsWith("./data/")) return `${PUBLIC_BASE}/${img.slice("./data/".length)}`;
    if (img.startsWith("data/")) return `${PUBLIC_BASE}/${img.slice("data/".length)}`;
    return `${PUBLIC_BASE}/current/${img.replace(/^\.\//, "")}`;
  };
  const clone = structuredClone(diff);
  for (const side of ["before", "after"]) if (clone[side]) delete clone[side].path;
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "image") node[k] = absolutize(v);
      else walk(v);
    }
  };
  walk(clone.sections);
  return clone;
}

const SCROLL_KEYS = ["incWAT", "incMAD", "incSTR", "incDEX", "incINT", "incLUK", "incCRT", "incCRD"];
/** Scrolls that change damage (attack, magic attack, main stats, crit). */
export function buildScrolls(items) {
  const out = [];
  for (const it of items) {
    const sc = it.scroll;
    if (!sc || typeof sc.success_rate !== "number") continue;
    const gain = Object.fromEntries(Object.entries(sc.stats ?? {}).filter(([k, v]) => SCROLL_KEYS.includes(k) && typeof v === "number"));
    if (!Object.keys(gain).length) continue;
    out.push({
      id: it.id,
      name: it.name,
      slot: sc.slot,
      tier: sc.tier ?? null,
      successRate: sc.success_rate,
      destroyRate: sc.destroy_rate ?? 0,
      gain,
      accountShared: !!sc.stats?.accountSharable,
      icon: it.icon_url ?? null,
    });
  }
  return out;
}

/**
 * Consumables that raise attack for a while (Warrior Potion, Cider, event food...).
 * In the client these use the same buff slot, so a newer one replaces an older
 * one, unless the item says it stacks ("Stacks with other boost effects").
 */
export function buildBuffItems(items) {
  const out = [];
  for (const it of items) {
    if (it.category !== "Consumable") continue;
    const sp = it.spec ?? {};
    const pad = typeof sp.pad === "number" ? sp.pad : 0;
    const mad = typeof sp.mad === "number" ? sp.mad : 0;
    if (pad <= 0 && mad <= 0) continue;
    out.push({
      id: it.id,
      name: it.name,
      pad,
      mad,
      acc: typeof sp.acc === "number" ? sp.acc : 0,
      timeSec: typeof sp.time === "number" ? Math.round(sp.time / 1000) : null,
      stacks: /stacks with other/i.test(it.description ?? ""),
      event: !!it.stats?.timeLimited || it.price === 1 || it.price == null,
      icon: it.icon_url ?? null,
    });
  }
  return out.sort((a, b) => (b.pad + b.mad) - (a.pad + a.mad));
}

/**
 * Arrows and throwing stars. Their attack is only in the item text
 * ("Weapon Attack +2"), so it is read from there. NiaDB: bow W.ATK and arrow
 * W.ATK add together; claws work the same way with stars.
 */
export function buildAmmo(items) {
  const out = [];
  for (const it of items) {
    if (it.category !== "Consumable" || typeof it.name !== "string") continue;
    const m = /Arrows for (Bows|Crossbows)$/.exec(it.name);
    const star = /Throwing (Stars|Knives)$/.test(it.name);
    if (!m && !star) continue;
    const text = it.description ?? "";
    const atk = /Weapon Attack \+(\d+)/i.exec(text);
    const req = /Level Required:\s*(\d+)/i.exec(text);
    out.push({
      id: it.id,
      name: it.name,
      for: star ? "claw" : m[1] === "Bows" ? "bow" : "crossbow",
      watk: atk ? Number(atk[1]) : 0,
      reqLevel: req ? Number(req[1]) : 0,
      icon: it.icon_url ?? null,
    });
  }
  return out.sort((a, b) => a.for.localeCompare(b.for) || a.watk - b.watk || a.id - b.id);
}

const RAW_DATA_BASE = "https://raw.githubusercontent.com/ohmi69/osms_datamine_dashboard/main/data";
/** Alternative URLs for one OSMS image (site first, then the same path in the GitHub repo). */
export function imageCandidates(url) {
  if (typeof url !== "string" || !url.startsWith(`${PUBLIC_BASE}/`)) return [];
  return [url, `${RAW_DATA_BASE}/${url.slice(PUBLIC_BASE.length + 1)}`];
}

const isPng = (buf) => buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
const isWebp = (buf) => buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";

/**
 * Copy small icons into the site so pages do not depend on another host
 * (and still show them where remote images are blocked). Best effort:
 * a failed image keeps the remote URL and only produces a warning.
 */
async function mirrorImages(jobs, outDir, prevImages) {
  const done = {};
  let failed = 0;
  let fetched = 0;
  const queue = [...jobs];
  async function worker() {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const rel = `img/${job.key}.${job.ext}`;
      const dest = path.join(outDir, rel);
      if (prevImages[job.key] === job.url && existsSync(dest)) { done[job.key] = rel; continue; }
      let ok = false;
      for (const candidate of imageCandidates(job.url)) {
        try {
          const buf = await fetchWithRetry(candidate, { tries: 1, timeoutMs: 15000 });
          if (buf.length > 300_000 || !(isPng(buf) || isWebp(buf))) continue;
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, buf);
          ok = true;
          fetched++;
          break;
        } catch { /* try the next candidate */ }
      }
      if (ok) done[job.key] = rel; else failed++;
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const urls = Object.fromEntries(jobs.filter((j) => done[j.key]).map((j) => [j.key, j.url]));
  return { done, urls, failed, fetched };
}

// ---------- main ----------
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}

async function main() {
  const state = await readJson(STATE_FILE, { files: {}, patches: [] });
  const prevMeta = await readJson(path.join(OUT_DIR, "meta.json"), null);

  // 1. meta.json
  const { buf: metaBuf, base } = await fetchFromBases("api/v1/meta.json");
  const meta = MetaSchema.parse(JSON.parse(metaBuf.toString("utf8")));
  if (meta.schema_version !== 1) {
    throw new Error(`OSMS schema_version is ${meta.schema_version}; v1 sync stops here. Review the new format before upgrading.`);
  }
  log(`build ${meta.client_build.slice(0, 8)} (data ${meta.data_updated_at}) via ${base}`);

  // 2–3. changed files only
  await mkdir(RAW_DIR, { recursive: true });
  const changed = [];
  const data = {};
  for (const file of FILES) {
    const info = meta.files[file];
    if (!info) throw new Error(`meta.json has no entry for ${file}`);
    const rawPath = path.join(RAW_DIR, file);
    const haveSame = state.files[file]?.sha256 === info.sha256 && existsSync(rawPath);
    let buf;
    if (haveSame) {
      buf = await readFile(rawPath);
      if (sha256(buf) !== info.sha256) throw new Error(`Local copy of ${file} is corrupted (sha256 mismatch); delete data/osms-raw and re-run.`);
    } else {
      ({ buf } = await fetchFromBases(`api/v1/${file}`, { timeoutMs: 60000 }));
      const got = sha256(buf);
      if (got !== info.sha256) throw new Error(`${file}: sha256 mismatch (got ${got.slice(0, 12)}, meta says ${info.sha256.slice(0, 12)}). Possibly mid-deploy; try again later.`);
      if (buf.length !== info.bytes) throw new Error(`${file}: size ${buf.length} != ${info.bytes}`);
      changed.push(file);
    }
    const parsed = JSON.parse(buf.toString("utf8"));
    validateArray(file, parsed);
    if (parsed.length !== info.records) throw new Error(`${file}: ${parsed.length} records but meta says ${info.records}`);
    const prevCount = state.files[file]?.records;
    if (prevCount && parsed.length < prevCount * 0.8) throw new Error(`${file}: record count dropped from ${prevCount} to ${parsed.length} (>20%). Needs review.`);
    data[file] = { buf, parsed, info };
  }

  // 4. build slim output into a temp folder
  const monsters = buildMonsters(data["monsters.json"].parsed, data["maps.json"].parsed);
  const skills = buildSkills(data["skills.json"].parsed);
  const { weapons, unknownTypes } = buildWeapons(data["items.json"].parsed);
  const scrolls = buildScrolls(data["items.json"].parsed);
  const buffItems = buildBuffItems(data["items.json"].parsed);
  const ammo = buildAmmo(data["items.json"].parsed);
  if (!scrolls.some((x) => x.gain.incWAT)) throw new Error("No attack scrolls found after transform.");
  if (unknownTypes.length) warn(`Unknown weapon types skipped: ${unknownTypes.join(", ")} (add them to the engine).`);
  if (monsters.some((m) => m.level <= 0 || m.hp <= 0)) warn("Some monsters have level 0 or HP 0 (probably unused entries).");
  if (!skills.some((s) => s.attack)) throw new Error("No attack skills found after transform.");

  const prevData = {};
  for (const f of ["monsters", "skills", "weapons", "scrolls"]) prevData[f] = await readJson(path.join(OUT_DIR, `${f}.json`), null);
  const problems = dataProblems({ monsters, skills, weapons, scrolls, buffs: buffItems, ammo }, Object.values(prevData).every(Boolean) ? prevData : null);
  if (problems.length && !acceptAnything()) throw new Error(`The new data does not look right:\n- ${problems.join("\n- ")}`);
  if (problems.length) warn(`Accepted by hand: ${problems.join("; ")}`);

  const TMP = `${OUT_DIR}.tmp`;
  await rm(TMP, { recursive: true, force: true });
  await mkdir(path.join(TMP, "patches"), { recursive: true });
  if (existsSync(path.join(OUT_DIR, "patches"))) await cp(path.join(OUT_DIR, "patches"), path.join(TMP, "patches"), { recursive: true });
  if (existsSync(path.join(OUT_DIR, "img"))) await cp(path.join(OUT_DIR, "img"), path.join(TMP, "img"), { recursive: true });
  // Files other scripts own (market prices) live in the same folder: keep them.
  for (const f of ["market.json"]) if (existsSync(path.join(OUT_DIR, f))) await cp(path.join(OUT_DIR, f), path.join(TMP, f));

  // icons: monsters, attack + mastery skills, damage scrolls
  const extOf = (u) => (/\.webp($|\?)/.test(u) ? "webp" : "png");
  const jobs = [
    ...monsters.filter((m) => m.icon && m.hp > 0).map((m) => ({ key: `mob/${m.id}`, url: m.icon, ext: extOf(m.icon) })),
    ...skills.filter((x) => x.icon && (x.attack || x.levels.some((l) => typeof l.mastery === "number" || typeof l.indiePad === "number" || typeof l.indieMad === "number" || typeof l.crtX === "number"))).map((x) => ({ key: `skill/${x.id}`, url: x.icon, ext: extOf(x.icon) })),
    ...buffItems.filter((x) => x.icon).map((x) => ({ key: `item/${x.id}`, url: x.icon, ext: extOf(x.icon) })),
    ...ammo.filter((x) => x.icon).map((x) => ({ key: `item/${x.id}`, url: x.icon, ext: extOf(x.icon) })),
    ...scrolls.filter((x) => x.icon).map((x) => ({ key: `item/${x.id}`, url: x.icon, ext: extOf(x.icon) })),
    ...weapons.filter((x) => x.icon).map((x) => ({ key: `item/${x.id}`, url: x.icon, ext: extOf(x.icon) })),
  ];
  const img = await mirrorImages(jobs, TMP, state.images ?? {});
  if (img.failed) warn(`${img.failed}/${jobs.length} icons could not be copied (the site falls back to the remote URL).`);
  log(`icons: ${Object.keys(img.done).length}/${jobs.length} available, ${img.fetched} downloaded`);
  const withImg = (prefix) => (rec) => ({ ...rec, img: img.done[`${prefix}/${rec.id}`] ? `data/${img.done[`${prefix}/${rec.id}`]}` : null });
  const monstersOut = monsters.map(withImg("mob"));
  const skillsOut = skills.map(withImg("skill"));
  const scrollsOut = scrolls.map(withImg("item"));
  const weaponsOut = weapons.map(withImg("item"));
  const buffItemsOut = buffItems.map(withImg("item"));
  const ammoOut = ammo.map(withImg("item"));

  // 5. patch diffs (best effort)
  let patchIndex = await readJson(path.join(OUT_DIR, "patches", "index.json"), { diffs: [] });
  try {
    const { buf } = await fetchFromBases("current/patch_notes_index.json");
    const idx = JSON.parse(buf.toString("utf8"));
    if (!Array.isArray(idx?.diffs)) throw new Error("patch_notes_index.json has no diffs[]");
    const have = new Set(patchIndex.diffs.filter((d) => existsSync(path.join(TMP, "patches", `${d.id}.json`))).map((d) => d.id));
    const next = [];
    for (const d of idx.diffs) {
      if (!d?.id || !d?.file) continue;
      const safeId = String(d.id).replace(/[^a-zA-Z0-9._-]/g, "_");
      const entry = { id: safeId, label: d.label, kind: d.kind, phase: d.phase ?? null, date: d.date, beforeVersion: d.before_version ?? null, afterVersion: d.after_version ?? null };
      if (!have.has(safeId)) {
        const { buf: pbuf } = await fetchFromBases(`current/${d.file}`);
        const diff = JSON.parse(pbuf.toString("utf8"));
        if (!Array.isArray(diff?.sections)) throw new Error(`${d.file}: no sections[]`);
        await writeFile(path.join(TMP, "patches", `${safeId}.json`), JSON.stringify(sanitizePatch(diff)));
        log(`patch diff added: ${d.label}`);
      }
      next.push(entry);
    }
    patchIndex = { diffs: next };
  } catch (e) {
    warn(`Patch diffs not updated (kept previous): ${e.message}`);
  }
  await writeFile(path.join(TMP, "patches", "index.json"), JSON.stringify(patchIndex, null, 1));

  const now = new Date().toISOString();
  const patchesChanged = JSON.stringify(patchIndex) !== JSON.stringify(await readJson(path.join(OUT_DIR, "patches", "index.json"), null));
  const dataChanged = changed.length > 0 || patchesChanged || img.fetched > 0 || prevMeta?.clientBuild !== meta.client_build;
  const outMeta = {
    clientBuild: meta.client_build,
    dataUpdatedAt: meta.data_updated_at,
    // Only move this when the data really changed, so a run with nothing new
    // leaves the committed files untouched (no noise commits).
    syncedAt: dataChanged || !prevMeta?.syncedAt ? now : prevMeta.syncedAt,
    source: "OSMS Data Explorer",
    sourceUrl: "https://osmsdataexplorer.com",
    credit: CREDIT,
    counts: { buffItems: buffItems.length, monsters: monsters.length, skills: skills.length, weapons: weapons.length, scrolls: scrolls.length, icons: Object.keys(img.done).length, patches: patchIndex.diffs.length },
  };
  await writeFile(path.join(TMP, "monsters.json"), JSON.stringify(monstersOut));
  await writeFile(path.join(TMP, "skills.json"), JSON.stringify(skillsOut));
  await writeFile(path.join(TMP, "scrolls.json"), JSON.stringify(scrollsOut));
  await writeFile(path.join(TMP, "weapons.json"), JSON.stringify(weaponsOut));
  await writeFile(path.join(TMP, "buffs.json"), JSON.stringify(buffItemsOut));
  await writeFile(path.join(TMP, "ammo.json"), JSON.stringify(ammoOut));
  await writeFile(path.join(TMP, "meta.json"), JSON.stringify(outMeta, null, 1));
  // Not committed (.gitignore): tells the site when the data was last checked.
  await writeFile(path.join(TMP, "status.json"), JSON.stringify({ checkedAt: now, clientBuild: meta.client_build }));

  // 6. commit: raw files, output folder, state
  for (const file of changed) await writeFile(path.join(RAW_DIR, file), data[file].buf);
  await rm(OUT_DIR, { recursive: true, force: true });
  await rename(TMP, OUT_DIR);
  const newState = {
    clientBuild: meta.client_build,
    dataUpdatedAt: meta.data_updated_at,
    lastChange: outMeta.syncedAt,
    files: Object.fromEntries(FILES.map((f) => [f, { sha256: data[f].info.sha256, records: data[f].info.records }])),
    images: img.urls,
  };
  await writeFile(STATE_FILE, JSON.stringify(newState, null, 2) + "\n");

  const buildChanged = prevMeta?.clientBuild !== meta.client_build;
  const report = [
    `## Sync OSMS ${buildChanged ? "(new build!)" : "(no new build)"}`,
    `- Build: \`${meta.client_build.slice(0, 8)}\` · data ${meta.data_updated_at}`,
    `- Downloaded: ${changed.length ? changed.join(", ") : "nothing (all up to date)"}`,
    `- Monsters ${monsters.length} · skills ${skills.length} · weapons ${weapons.length} · scrolls ${scrolls.length} · icons ${Object.keys(img.done).length}/${jobs.length} · patch diffs ${patchIndex.diffs.length}`,
    ...(warnings.length ? ["- Warnings:", ...warnings.map((w) => `  - ${w}`)] : []),
  ].join("\n");
  await writeFile(REPORT_FILE, report + "\n");
  log("done.\n" + report);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(async (e) => {
    console.error("[sync] FAILED:", e.message);
    await rm(`${OUT_DIR}.tmp`, { recursive: true, force: true }).catch(() => {});
    await writeFile(REPORT_FILE, `## Sync OSMS FAILED\n\n\`\`\`\n${e.message}\n\`\`\`\nLive data was not changed.\n`).catch(() => {});
    process.exit(1);
  });
}
