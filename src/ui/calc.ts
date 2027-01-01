import {
  accuracyFor, applyUpgrade, baseAccuracy, castsAtConfidence, compareUpgrades, computeAttack, defenseMultiplier, displayAttackRange, getRuleset, hitModel,
  DEFAULT_RULESET, inferWatkFromDisplay, killChance, killCurve, LATEST, meanCasts, primaryPerWatk, resolveOverride, RULESETS, totalAccuracy,
  type Action, type AttackNumbers, type AttackSpec, type CharacterInput, type MonsterInput, type Ruleset, type Upgrade, type WeaponType,
} from "../engine";
import { buffSkillDefs, buffTotals, skillBuffAt, toggleItem, type BuffTotals } from "../buffs";
import { accuracyRule, attackSkillsFor, findMasterySkill, JOBS, mainSpell, mainStat, masteryAttackPower, masteryLevelFor, skillFitsWeapon, type JobDef } from "../classes";
import type { Ammo, GameData, Monster, SkillData } from "../data";
import { tr, tx } from "../i18n";
import { $, delta, elementTag, esc, iconOf, n0, n1, n2, pct, prob, signed, storage } from "./dom";
import { addCharacter, characters, removeCharacter, switchCharacter } from "./chars";
import { levelCard } from "./level";
import { on, paint } from "./paint";
import { swapCard, wireSwap } from "./swap";

export interface BuildState {
  name: string; // optional, the reader's own
  ruleset: string;
  jobId: number;
  weapon: WeaponType;
  level: number | null;
  STR: number; DEX: number; INT: number; LUK: number;
  watk: number | null; matk: number | null;
  masterySkillLevel: number;
  critRate: number | null; critDamage: number | null;
  observedMin: number | null; observedMax: number | null;
  skillId: number; // 0 = basic attack
  skillLevel: number;
  meleeAction: Action;
  monsterId: number;
  targetIndex: number;
  buffs: Record<string, number>; // buff skill id -> level (0 or missing = off)
  items: number[]; // consumables in use
  ammoId: number; // arrows / throwing stars in use (0 = none picked)
  apLeft: number | null; // AP not spent yet
  // weapon swap: which weapon is held and which is wanted (0 = the page's suggestion), with their W.ATK after scrolling
  heldId: number; heldAtk: number | null; wantId: number; wantAtk: number | null;
  acc: number | null; // ACCURACY from the stat window; null = estimated from level and stats, without gear
}

// Neutral start: no class, no numbers of anyone in particular. Stats start at
// the game's minimum (4); the rest is typed in from the CHARACTER STAT window.
const DEFAULT: BuildState = {
  name: "", ruleset: LATEST, jobId: 0, weapon: "sword1h", level: null,
  STR: 4, DEX: 4, INT: 4, LUK: 4, watk: null, matk: null, masterySkillLevel: 0,
  critRate: null, critDamage: null, observedMin: null, observedMax: null,
  skillId: 0, skillLevel: 1, meleeAction: "natural", monsterId: 0, targetIndex: 0,
  buffs: {}, items: [], ammoId: 0, apLeft: null, acc: null, heldId: 0, heldAtk: null, wantId: 0, wantAtk: null,
};

const KEY = "mscw-calc.build.v1";
export let state: BuildState = storage.get(KEY, DEFAULT);
globalThis.addEventListener?.("storage", (e) => { // edited in another browser tab
  if (e.key !== KEY) return;
  state = storage.get(KEY, DEFAULT);
  notify();
});
const listeners: Array<() => void> = [];
export function onStateChange(fn: () => void): void { listeners.push(fn); }
const notify = () => listeners.forEach((f) => f());
export function setState(patch: Partial<BuildState>): void {
  state = { ...state, ...patch };
  storage.set(KEY, state);
  notify();
}

export function currentJob(): JobDef {
  return JOBS.find((j) => j.id === state.jobId) ?? JOBS[0]!;
}

/** What a job attacks with until the reader picks something: a spell for mages, else the basic attack. */
function startingAttack(job: JobDef, data: GameData): Pick<BuildState, "skillId" | "skillLevel"> {
  const spell = mainSpell(job, data.skills);
  return { skillId: spell?.id ?? 0, skillLevel: spell?.levels.length ?? 1 };
}

/** Clear the numbers but keep the job, weapon, patch and monster (for a class change). */
export function resetStats(data: GameData): void {
  setState({
    level: null, STR: 4, DEX: 4, INT: 4, LUK: 4, watk: null, matk: null, masterySkillLevel: 0,
    critRate: null, critDamage: null, observedMin: null, observedMax: null,
    ...(jobChosen() ? startingAttack(currentJob(), data) : { skillId: 0, skillLevel: 1 }), buffs: {}, items: [], ammoId: 0, apLeft: null, acc: null, heldId: 0, heldAtk: null, wantId: 0, wantAtk: null,
  });
}

/**
 * Bring a build saved by an older version up to date: it may name the ruleset
 * that was newest then, or the old default swing type, or hold an attack that
 * never computes (a skill the weapon cannot use, a mage's basic attack without
 * W.ATK).
 */
export function repairBuild(data: GameData): void {
  const ruleset = RULESETS.some((r) => r.id === state.ruleset && r !== DEFAULT_RULESET) ? state.ruleset : LATEST;
  const meleeAction: Action = state.meleeAction === "swing" || state.meleeAction === "stab" ? state.meleeAction : "natural";
  if (ruleset !== state.ruleset || meleeAction !== state.meleeAction) setState({ ruleset, meleeAction });
  if (!jobChosen()) return;
  const stuck = state.skillId ? !currentSkill(data) : isMagicJob() && !state.watk;
  if (stuck) setState(startingAttack(currentJob(), data));
}

let branchChanged = false; // shows a reset hint right after switching to another class branch

// "Reset stats" asks for a second click within four seconds.
const RESET_MS = 4000;
let resetAskedAt = 0;
let removeAskedAt = 0;
const removeLabel = () => (Date.now() - removeAskedAt < RESET_MS ? tr("Bấm lần nữa để xoá", "Click again to delete") : tr("Xoá nhân vật", "Delete"));
const resetAsked = () => Date.now() - resetAskedAt < RESET_MS;
const resetLabel = () => (resetAsked() ? tr("Bấm lần nữa để xoá", "Click again to clear") : tr("Đặt lại chỉ số", "Reset stats"));

export const newBuild = (): BuildState => ({ ...DEFAULT });
/** "AKR" or, without a name, "Crossbowman · lv 64". */
export function characterName(): string {
  return state.name.trim() || (jobChosen() ? `${currentJob().label}${state.level ? ` · lv ${state.level}` : ""}` : tr("Nhân vật mới", "New character"));
}

export function jobChosen(): boolean {
  return JOBS.some((j) => j.id === state.jobId);
}

/** The class group weapons are marked with. */
const jobGroup = () => ["Warrior", "Magician", "Bowman", "Thief"][Math.floor(state.jobId / 100) - 1] ?? "";
const isMagicJob = () => state.jobId >= 200 && state.jobId < 300;
/** Spells run on M.ATK; everything else, a mage's wand hits included, on W.ATK. */
const usesMatk = () => isMagicJob() && state.skillId !== 0;

/** What still has to be typed in before anything can be computed (labels for the reader). */
export function missingFields(): string[] {
  const miss: string[] = [];
  if (!jobChosen()) miss.push(tr("Nghề", "Job"));
  if (!state.level) miss.push("Level");
  if (usesMatk() ? state.matk === null : state.watk === null) miss.push(usesMatk() ? tr("Tổng M.ATK", "Total M.ATK") : tr("Tổng W.ATK", "Total W.ATK"));
  if (state.critRate === null) miss.push("CRIT. RATE");
  if (state.critDamage === null) miss.push("CRIT. DAMAGE");
  else if (state.critDamage < 100) miss.push(tr("CRIT. DAMAGE từ 100 trở lên", "CRIT. DAMAGE of 100 or more"));
  for (const k of ["STR", "DEX", "INT", "LUK"] as const) if (state[k] === null) miss.push(k);
  return miss;
}

export function buildReady(): boolean { return missingFields().length === 0; }

export function currentBuffs(data: GameData): BuffTotals {
  return buffTotals(buffSkillDefs(data.skills, currentJob().line), data.buffItems, state.buffs ?? {}, state.items ?? []);
}

const RANGED_WEAPONS = ["bow", "crossbow", "claw"];

/** The arrows or stars in use, if this attack shoots them. */
export function currentAmmo(data: GameData): Ammo | undefined {
  if (!RANGED_WEAPONS.includes(state.weapon)) return undefined;
  const skill = currentSkill(data);
  if (skill && (skill.kind === "magic" || !skill.projectile)) return undefined;
  return data.ammo.find((a) => a.id === state.ammoId && a.for === state.weapon);
}

/**
 * The character as the formulas see it. `buffsOn` (default) adds the buffs; off,
 * it is what the stat window shows. Arrows and stars count in both: in game a
 * crossbow of 81 with arrows of +2 shows the ATTACK of 83.
 */
export function toCharacter(data: GameData, buffsOn = true): CharacterInput {
  const job = currentJob();
  const masterySkill = findMasterySkill(job, state.weapon, data.skills);
  const b = buffsOn ? currentBuffs(data) : { pad: 0, mad: 0, acc: 0 };
  const ammo = currentAmmo(data)?.watk ?? 0;
  const level = state.level ?? 1;
  const stats = { STR: state.STR, DEX: state.DEX, INT: state.INT, LUK: state.LUK };
  const rule = accuracyRule(job);
  return {
    level,
    stats,
    // What the stat window shows above the formula is gear and passives; it stays when stats or level change.
    accuracy: { ...rule, bonus: (state.acc === null ? 0 : state.acc - baseAccuracy(level, stats, rule)) + b.acc },
    // NiaDB: buffs like Rage and Warrior Potion give "Attack Power", a separate
    // term inside the bracket (AP / APDiv), not W.ATK. Arrows and stars are W.ATK.
    // Claw Mastery's own Attack Power is always there, the stat window included.
    totalWatk: (state.watk ?? 0) + ammo,
    attackPower: b.pad + masteryAttackPower(masterySkill, state.masterySkillLevel),
    totalMatk: (state.matk ?? 0) + b.mad,
    weapon: state.weapon,
    masteryLevel: masteryLevelFor(masterySkill, state.masterySkillLevel),
    critRatePct: state.critRate ?? 0,
    critDamagePct: state.critDamage ?? 100,
  };
}

export function toMonster(m: Monster): MonsterInput {
  return { name: m.name, level: m.level, hp: m.hp, wdef: m.wdef, mdef: m.mdef, eva: m.eva, elements: m.elements };
}

export function currentSkill(data: GameData): SkillData | undefined {
  if (!state.skillId) return undefined;
  const s = data.skills.find((x) => x.id === state.skillId);
  return s && currentJob().line.includes(s.jobId) && skillFitsWeapon(s, state.weapon) ? s : undefined;
}

export function currentSpec(data: GameData, extra: Partial<AttackSpec> = {}): AttackSpec {
  return {
    skill: currentSkill(data),
    skillLevel: state.skillLevel,
    meleeAction: state.meleeAction,
    targetIndex: state.targetIndex,
    ...extra,
  };
}

export function currentMonster(data: GameData): Monster {
  return data.monsters.find((m) => m.id === state.monsterId && m.hp > 0)
    ?? [...data.monsters].filter((m) => m.hp > 0).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name))[0]!;
}

export function monsterOptions(data: GameData): string {
  const monsters = [...data.monsters].filter((m) => m.hp > 0).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  const cur = currentMonster(data).id;
  return monsters.map((m) => `<option value="${m.id}" ${m.id === cur ? "selected" : ""}>${esc(`${m.name} (Lv ${m.level}${m.duplicateName ? ` · HP ${n0(m.hp)}` : ""})`)}</option>`).join("");
}

/** One line of monster facts, shared by the damage tab and the planner. */
export function monsterFacts(m: Monster): string {
  const el = Object.entries(m.elements);
  return `<span>Lv <b>${m.level}</b></span><span>HP <b>${n0(m.hp)}</b></span><span>WDEF <b>${m.wdef}</b></span><span>MDEF <b>${m.mdef}</b></span><span>AVOID <b>${m.eva}</b></span>${el.length
    ? `<span>${el.map(([k, v]) => elementTag(k, v)).join(" ")}</span>` : ""}`;
}

let clamped: { key: string; text: string } | null = null; // a typed number that was out of range

function numInput(id: keyof BuildState, label: string, [min, max]: [number, number], required = false, hint = ""): string {
  const v = state[id];
  const low = id === "critDamage" && typeof v === "number" && v < 100;
  const bad = low || (required && (v === null || v === undefined || v === ""));
  const help = low
    ? `<span class="help bad">${tr("Bảng nhân vật ghi dạng 157%.", "The stat window shows it like 157%.")} <button type="button" class="btn-link" id="fix-crit" data-v="${v + 100}">${tr(`Dùng ${v + 100}`, `Use ${v + 100}`)}</button></span>`
    : clamped?.key === id ? `<span class="help bad" role="status">${esc(clamped.text)}</span>` : "";
  return `<label class="field${bad ? " need" : ""}"><span>${esc(label)}${required ? ` <span class="req" aria-hidden="true">*</span>` : ""}</span><input type="number" inputmode="numeric" data-k="${id}" value="${v ?? ""}" min="${min}" max="${max}"${hint ? ` placeholder="${esc(hint)}"` : ""}${required ? " required" : ""}${bad ? ' aria-invalid="true"' : ""}>${help}</label>`;
}

// What-if inputs on the damage tab (not saved).
const whatIf = { watk: 1, primary: 10, crit: 0, critDmg: 0 };

export function renderCalc(root: HTMLElement, data: GameData, goPlanner: () => void): void {
  const job = currentJob();
  if (!job.weapons.includes(state.weapon)) { state.weapon = job.weapons[0]!; storage.set(KEY, state); }
  const rs = getRuleset(state.ruleset);
  const skills = attackSkillsFor(job, data.skills, state.weapon);
  const skill = currentSkill(data);
  const masterySkill = findMasterySkill(job, state.weapon, data.skills);
  const isMagic = skill?.kind === "magic";
  const ranged = ["bow", "crossbow", "claw"].includes(state.weapon);
  const ov = resolveOverride(rs, skill);
  const chosen = jobChosen();
  const roster = characters();
  const needMatk = usesMatk();
  const accGuess = chosen && state.level ? baseAccuracy(state.level, { STR: state.STR, DEX: state.DEX, INT: state.INT, LUK: state.LUK }, accuracyRule(job)) : null;
  const rule = rs.weapons[state.weapon];
  const odds = rule.mult.swing && rule.mult.stab && rule.mult.swing[0]!.value !== rule.mult.stab[0]!.value; // swinging or stabbing matters
  const actionLabel = (a: Action) => ({ natural: tr("Tự nhiên (60% chém, 40% đâm)", "Natural (60% swing, 40% stab)"), swing: tr("Luôn chém", "Always swing"), stab: tr("Luôn đâm", "Always stab") } as Record<string, string>)[a] ?? a;

  if (!root.querySelector("#calc-form")) root.innerHTML = `<div class="layout"><aside class="card" id="calc-form"></aside><div class="stack" id="results"></div></div>`;
  const form = $("#calc-form", root);
  form.setAttribute("aria-label", tr("Thông số nhân vật", "Character input"));
  paint(form, `
      <form autocomplete="off" onsubmit="return false">
        <div class="form-group">
          <div class="group-head"><div class="eyebrow">${tr("Nhân vật", "Character")}</div>
            <span class="head-btns"><button type="button" class="btn small" id="char-add" data-tip="${esc(tr("Giữ nhân vật này, nhập thêm một nhân vật khác", "Keep this character and enter another one"))}">+ ${tr("Thêm", "Add")}</button><button type="button" class="btn small" id="reset-stats" data-tip="${esc(tr("Xoá chỉ số, giữ nghề và quái", "Clear the numbers, keep job and monster"))}">${esc(resetLabel())}</button></span></div>
          ${roster.length > 1 ? `<div class="roster"><label class="field"><span>${tr("Nhân vật đang xem", "Character shown")}</span><select id="char-pick">${roster.map((r) => `<option value="${r.id}" ${r.active ? "selected" : ""}>${esc(r.label)}</option>`).join("")}</select></label><button type="button" class="btn small" id="char-del">${esc(removeLabel())}</button></div>` : ""}
          ${branchChanged ? `<div class="notice warn small" style="margin:6px 0 10px"><span class="ic">!</span><p>${tr("Bạn vừa đổi sang nhánh nghề khác. Chỉ số cũ vẫn giữ; bấm <b>Đặt lại chỉ số</b> nếu muốn nhập mới.", "You switched to another class branch. The old numbers are kept; press <b>Reset stats</b> to start fresh.")}</p></div>` : ""}
          ${roster.length > 1 ? `<label class="field"><span>${tr("Tên (tuỳ chọn)", "Name (optional)")}</span><input type="text" data-k="name" maxlength="24" autocomplete="off" value="${esc(state.name)}" placeholder="${esc(tr("vd tên trong game", "e.g. in-game name"))}"></label>` : ""}
          <div class="row cols-2">
            <label class="field"><span>${tr("Nghề", "Job")}</span>
              <select data-k="jobId" data-num ${chosen ? "" : 'aria-invalid="true"'}>${chosen ? "" : `<option value="0" selected>${tr("— Chọn nghề —", "— Pick a job —")}</option>`}${JOBS.map((j) => `<option value="${j.id}" ${chosen && j.id === job.id ? "selected" : ""}>${esc(j.label)}</option>`).join("")}</select></label>
            <label class="field"><span>${tr("Loại vũ khí", "Weapon type")}</span>
              <select data-k="weapon" ${chosen ? "" : "disabled"}>${job.weapons.map((w) => `<option value="${w}" ${w === state.weapon ? "selected" : ""}>${esc(rs.weapons[w].label)}</option>`).join("")}</select></label>
          </div>
        </div>
        <div class="form-group">
          <div class="eyebrow">${tr("Đòn đánh và mục tiêu", "Attack and target")}</div>
          <label class="field"><span>Skill</span>
            <span class="with-ico">${skill ? iconOf(skill, 32) : `<span class="ico" style="--s:32px" data-l="·" aria-hidden="true"></span>`}
            <select data-k="skillId" data-num>
              <option value="0">${tr("Đánh thường", "Basic attack")}</option>
              ${skills.map((s) => `<option value="${s.id}" ${s.id === state.skillId ? "selected" : ""}>${esc(s.name)} · ${esc(s.className)}</option>`).join("")}
            </select></span></label>
          <div class="row cols-2">
            ${skill ? numInput("skillLevel", tr(`Cấp skill (1–${skill.levels.length})`, `Skill level (1–${skill.levels.length})`), [1, skill.levels.length]) : ""}
            ${ov.pierce ? numInput("targetIndex", tr("Mục tiêu thứ (0 = con đầu)", "Target number (0 = first)"), [0, 5]) : ""}
            ${odds && !isMagic && !skill?.projectile && !ov.action ? `
            <label class="field"><span>${tr("Kiểu đánh", "Swing or stab")}</span>
              <select data-k="meleeAction">${(["natural", "swing", "stab"] as Action[]).map((a) => `<option value="${a}" ${a === state.meleeAction ? "selected" : ""}>${esc(actionLabel(a))}</option>`).join("")}</select></label>` : ""}
          </div>
          <label class="field"><span>${tr("Quái mục tiêu", "Target monster")}</span>
            <select data-k="monsterId" data-num>${monsterOptions(data)}</select></label>
        </div>
        <div class="form-group">
          <div class="eyebrow">${tr("Chỉ số", "Stats")}</div>
          <div class="row cols-4">
            ${numInput("level", "Level", [1, 200], true)}${numInput("STR", "STR", [0, 9999])}${numInput("DEX", "DEX", [0, 9999])}${numInput("INT", "INT", [0, 9999])}
          </div>
          <div class="row cols-4">${numInput("LUK", "LUK", [0, 9999])}${numInput("acc", "ACC", [0, 9999], false, accGuess === null ? "" : `≈ ${accGuess}`)}${numInput("apLeft", tr("AP còn", "AP left"), [0, 999])}</div>
          <p class="hint">${tr("Gõ số lớn trong bảng CHARACTER STAT. Số đó <b>đã cộng sẵn stat từ đồ</b> (phần trong ngoặc là đồ), đừng cộng thêm. AP còn: số điểm chưa cộng, web cho biết cộng vào đâu lợi nhất. ACC: dòng Accuracy trong bảng, để tính đánh trượt; để trống thì web đoán từ level và chỉ số, chưa gồm đồ.", "Type the big number from the CHARACTER STAT window. It <b>already includes stats from gear</b> (the part in brackets is gear), so don't add it again. AP left: unspent points; the page shows where they help most. ACC: the Accuracy line in the window, for misses; left empty, the page estimates it from level and stats, without gear.")}</p>
          <div class="row cols-2">
            ${numInput("watk", tr("Tổng W.ATK", "Total W.ATK"), [0, 999], chosen && !needMatk)}
            ${numInput("matk", tr("Tổng M.ATK (phép)", "Total M.ATK (magic)"), [0, 1999], chosen && needMatk)}
          </div>
          ${ammoField(data)}
          <div class="row cols-2">
            ${masterySkill ? numInput("masterySkillLevel", tr(`Cấp ${masterySkill.name}`, `${masterySkill.name} level`), [0, masterySkill.maxLevel])
              : `<label class="field"><span>Mastery</span><input type="text" value="${esc(tr("Không có", "None"))}" disabled></label>`}
            <div class="readout"><span>${tr("Mastery trong công thức", "Mastery in the formula")}</span><b>${masteryLevelFor(masterySkill, state.masterySkillLevel)} / 10</b></div>
          </div>
          <div class="row cols-2">
            ${numInput("critRate", "CRIT. RATE (%)", [0, 100], true)}
            ${numInput("critDamage", "CRIT. DAMAGE (%)", [0, 999], true)}
          </div>
          <p class="hint"><span class="req" aria-hidden="true">*</span> ${tr("bắt buộc. Lấy đúng số trong bảng CHARACTER STAT; số trống thì chưa tính được.", "required. Copy the numbers from the CHARACTER STAT window; nothing is computed while one is empty.")}</p>
          <details class="disclose" ${state.observedMin || (!state.watk && !needMatk) ? "open" : ""}>
            <summary>${tr("Đối chiếu dải ATTACK trong game", "Check against the in-game ATTACK range")}</summary>
            <div class="row cols-2">
              ${numInput("observedMin", tr("ATTACK thấp nhất", "ATTACK min"), [0, 99999])}
              ${numInput("observedMax", tr("ATTACK cao nhất", "ATTACK max"), [0, 99999])}
            </div>
            <output id="watk-check" class="small" for="observedMin observedMax"></output>
          </details>
        </div>
        ${buffGroup(data, isMagic)}
        <div class="form-group">
          <label class="field"><span>${tr("Bản công thức (patch)", "Formula version (patch)")}</span>
            <select data-k="ruleset">${RULESETS.map((r) => `<option value="${r === DEFAULT_RULESET ? LATEST : r.id}" ${r === rs ? "selected" : ""}>${esc(tx(r.patch))}${r === DEFAULT_RULESET ? tr(" · mới nhất", " · latest") : ""}</option>`).join("")}</select></label>
        </div>
      </form>
`);

  form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-k]").forEach((el) => {
    on(el, "change", () => {
      const k = el.dataset.k as keyof BuildState;
      let v: unknown = el.value;
      if (el instanceof HTMLInputElement && el.type === "number") {
        const typed = el.value === "" ? null : Math.round(Number(el.value));
        v = typed === null ? null : Math.max(Number(el.min), Math.min(Number(el.max), typed));
        clamped = v !== typed ? { key: k, text: tr(`Chỉ nhận ${el.min}–${el.max}.`, `Only ${el.min}–${el.max}.`) } : null;
      }
      else if ("num" in el.dataset) v = Number(el.value);
      const patch: Partial<BuildState> = { [k]: v } as Partial<BuildState>;
      if (k === "skillId") {
        const s = data.skills.find((x) => x.id === v);
        patch.skillLevel = s ? s.levels.length : 1;
      }
      if (k === "jobId") {
        const j = JOBS.find((x) => x.id === v);
        branchChanged = jobChosen() && Math.floor(state.jobId / 100) !== Math.floor(Number(v) / 100);
        if (j && !j.weapons.includes(state.weapon)) patch.weapon = j.weapons[0]!;
        if (j) Object.assign(patch, startingAttack(j, data));
      }
      if (k === "weapon") {
        const s = currentSkill(data);
        if (s && !skillFitsWeapon(s, v as WeaponType)) Object.assign(patch, startingAttack(currentJob(), data));
      }
      setState(patch);
    });
  });

  wireBuffs(form, data);
  on(form.querySelector("#fix-crit"), "click", (e) => setState({ critDamage: Number((e.target as HTMLElement).dataset.v) }));
  on(form.querySelector("#char-add"), "click", () => { branchChanged = false; addCharacter(); });
  on(form.querySelector("#char-pick"), "change", (e) => { branchChanged = false; switchCharacter(Number((e.target as HTMLSelectElement).value)); });
  on(form.querySelector("#char-del"), "click", () => {
    if (Date.now() - removeAskedAt < RESET_MS) { removeAskedAt = 0; removeCharacter(); return; }
    removeAskedAt = Date.now();
    const relabel = () => { const b = document.getElementById("char-del"); if (b) b.textContent = removeLabel(); };
    relabel();
    setTimeout(relabel, RESET_MS + 50);
  });
  on($("#reset-stats", form), "click", () => {
    if (resetAsked()) {
      resetAskedAt = 0;
      branchChanged = false;
      resetStats(data);
      return;
    }
    resetAskedAt = Date.now();
    const relabel = () => { const b = document.getElementById("reset-stats"); if (b) b.textContent = resetLabel(); };
    relabel();
    setTimeout(relabel, RESET_MS + 50);
  });
  renderWatkCheck($("#watk-check", form), data, rs);
  const results = $("#results", root);
  try {
    if (buildReady()) renderResults(results, data, rs, goPlanner);
    else renderOnboarding(results, data);
  } catch (e) { // keep the form usable, so the reader can change what broke it
    console.error(e);
    paint(results, `<div class="notice bad"><span class="ic">!</span><p>${esc(tr("Không tính được", "Cannot compute"))}: ${esc((e as Error).message)}</p></div>`);
  }
}

function renderOnboarding(el: HTMLElement, data: GameData): void {
  const miss = missingFields();
  const monster = currentMonster(data);
  paint(el, `
    <div class="card onboard">
      <div class="card-head"><div><h2>${tr("Nhập nhân vật của bạn", "Enter your character")}</h2>
        <p class="desc">${tr("Mở bảng CHARACTER STAT trong game (phím S) rồi chép số vào form. Web lưu lại trên trình duyệt này, lần sau chỉ cần sửa số đã đổi.", "Open the CHARACTER STAT window in game (S key) and copy the numbers into the form. The page keeps them in this browser, so next time you only change what moved.")}</p></div></div>
      <ol class="steps-guide">
        <li class="${jobChosen() ? "done" : ""}"><b>${tr("Chọn nghề và loại vũ khí", "Pick your job and weapon type")}</b><span>${tr("Nghề quyết định chỉ số chính và skill.", "The job decides your main stat and skills.")}</span></li>
        <li class="${state.level && state.critRate !== null && state.critDamage !== null ? "done" : ""}"><b>${tr("Level, STR/DEX/INT/LUK, crit", "Level, STR/DEX/INT/LUK, crit")}</b><span>${tr("Lấy tổng chỉ số (đã gồm đồ), không phải số AP tự cộng.", "Use the totals (gear included), not just the AP you added.")}</span></li>
        <li class="${(usesMatk() ? state.matk : state.watk) !== null ? "done" : ""}"><b>${usesMatk() ? tr("Tổng M.ATK", "Total M.ATK") : tr("Tổng W.ATK", "Total W.ATK")}</b><span>${usesMatk() ? tr("Cộng M.ATK của vũ khí và đồ.", "Add up the M.ATK of your weapon and gear.") : tr("Không chắc? Nhập dải ATTACK trong mục “Đối chiếu dải ATTACK”, web sẽ tự suy ra W.ATK.", "Not sure? Enter the ATTACK range under “Check against the in-game ATTACK range” and the page works W.ATK out.")}</span></li>
        <li><b>${tr("Chọn skill và quái", "Pick a skill and a monster")}</b><span>${tr(`Đang chọn ${esc(monster.name)} (Lv ${monster.level}); đổi ở mục Quái mục tiêu.`, `${esc(monster.name)} (Lv ${monster.level}) for now; change it under Target monster.`)}</span></li>
      </ol>
      <p class="notice warn" style="margin-top:14px"><span class="ic">!</span><span>${tr("Còn thiếu", "Still missing")}: <b>${miss.map(esc).join(", ")}</b></span></p>
    </div>`);
}

/** Switches for party skills and attack potions; the Damage tab and the scroll planner show the same ones. */
export function buffControls(data: GameData, magic: boolean): { html: string; items: number } {
  const defs = buffSkillDefs(data.skills, currentJob().line).filter((d) => d.skill.levels.some((l) => (magic ? l.indieMad : l.indiePad) ?? 0));
  const val = (x: { pad: number; mad: number }) => (magic ? x.mad : x.pad);
  // everyday potions first (cheapest first), event food after
  const items = data.buffItems.filter((x) => val(x) > 0).sort((a, b) => Number(a.event) - Number(b.event) || val(a) - val(b));
  const axis = magic ? "M.ATK" : "Attack Power";
  const mins = (sec: number | null) => (sec ? (sec >= 3600 ? tr(`${sec / 3600} giờ`, `${sec / 3600} h`) : tr(`${Math.round(sec / 60)} phút`, `${Math.round(sec / 60)} min`)) : "");
  const html = `
          ${defs.length ? `<div class="buffs">${defs.map((d) => {
            const lv = state.buffs?.[d.key] ?? 0;
            const on = lv > 0;
            const showLv = on ? lv : d.skill.levels.length;
            const eff = skillBuffAt(d.skill, showLv);
            return `<div class="buff ${on ? "on" : ""}">
              <label class="check"><input type="checkbox" data-buff="${d.key}" ${on ? "checked" : ""}>${iconOf(d.skill, 28)}<span class="bname"><b>${esc(d.skill.name)}</b><span class="muted small">${esc(d.self ? tr("skill của bạn", "your skill") : d.classes.join(", "))}</span></span></label>
              <label class="lv"><span class="sr-only">${esc(tr(`Cấp ${d.skill.name}`, `${d.skill.name} level`))}</span><span aria-hidden="true">Lv</span><input type="number" inputmode="numeric" min="1" max="${d.skill.levels.length}" value="${showLv}" data-buff-lv="${d.key}" ${on ? "" : "disabled"}></label>
              <span class="eff">+${magic ? eff.mad : eff.pad}</span>
            </div>`;
          }).join("")}</div>` : ""}
          ${items.length ? `<div class="items" role="group" aria-label="${esc(tr("Thuốc và đồ ăn tăng ATK", "Attack potions and food"))}">${items.map((x) => {
            const on = (state.items ?? []).includes(x.id);
            const tip = `${x.name} · +${magic ? x.mad : x.pad} ${axis}${x.timeSec ? ` · ${mins(x.timeSec)}` : ""}${x.acc < 0 ? ` · ${tr("chính xác", "accuracy")} ${x.acc}` : ""}${x.stacks ? ` · ${tr("cộng dồn với thuốc khác", "stacks with other potions")}` : ""}${x.event ? ` · ${tr("đồ sự kiện", "event item")}` : ""}`;
            return `<button type="button" class="item-chip${x.event ? " event" : ""}" data-item="${x.id}" aria-pressed="${on}" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${iconOf(x, 28)}<span>+${magic ? x.mad : x.pad}</span></button>`;
          }).join("")}</div>` : ""}`;
  return { html, items: items.length };
}

/** "+40 Attack Power", or nothing while no buff is on. */
export function buffTag(data: GameData, magic: boolean): string {
  const tot = currentBuffs(data);
  const total = magic ? tot.mad : tot.pad;
  return total ? `<span class="tag brand">+${total} ${magic ? "M.ATK" : "Attack Power"}</span>` : "";
}

function buffGroup(data: GameData, magic: boolean): string {
  const axis = magic ? "M.ATK" : "Attack Power";
  const { html, items } = buffControls(data, magic);
  return `
        <div class="form-group">
          <div class="eyebrow">${tr("Buff và thuốc", "Buffs and potions")} ${buffTag(data, magic)}</div>${html}
          <p class="hint">${magic
            ? tr("Classic World hiện có tới nghề 2: buff tăng M.ATK cho party chỉ có Meditation (F/P, I/L Wizard).", "Classic World currently goes up to 2nd job: the only party buff that adds M.ATK is Meditation (F/P and I/L Wizard).")
            : tr("Buff và thuốc cộng <b>Attack Power</b>, khác W.ATK: theo NiaDB, +1 Attack Power ≈ +2 chỉ số phụ, nên Rage +40 ≈ +80 chỉ số phụ, yếu hơn +40 W.ATK nhiều. Classic World hiện có tới nghề 2: buff party tăng Attack Power chỉ có Rage (Fighter).", "Buffs and potions add <b>Attack Power</b>, not W.ATK: per NiaDB, +1 Attack Power ≈ +2 secondary stat, so Rage +40 ≈ +80 secondary stat, far less than +40 W.ATK. Classic World currently goes up to 2nd job: the only party buff adding Attack Power is Rage (Fighter).")}
            ${tr(`Thuốc: đủ ${items} món tăng ${axis} có trong dữ liệu game, gồm cả đồ sự kiện.`, `Potions: all ${items} items in the game data that add ${axis}, event ones included.`)}</p>
          <p class="hint">${tr("Buff skill cộng dồn với thuốc. Thuốc thì chỉ 1 loại có hiệu lực: chọn loại khác sẽ thay loại cũ (trừ loại ghi “cộng dồn”). Viền đứt: đồ sự kiện. Nếu lúc đọc bảng nhân vật bạn đang có buff, số trong bảng đã gồm buff đó, đừng bật lại ở đây.", "Skill buffs stack with potions. Only one potion works at a time: picking another replaces it (except ones marked “stacks”). Dashed border: event item. If a buff was on when you read the stat window, the window already includes it, so don't turn it on here too.")}</p>
        </div>`;
}

export function wireBuffs(root: HTMLElement, data: GameData): void {
  root.querySelectorAll<HTMLInputElement>("input[data-buff]").forEach((cb) => on(cb, "change", () => {
    const key = cb.dataset.buff!;
    const lvInput = root.querySelector<HTMLInputElement>(`input[data-buff-lv="${key}"]`);
    const lv = cb.checked ? Math.max(1, Number(lvInput?.value) || 1) : 0;
    setState({ buffs: { ...(state.buffs ?? {}), [key]: lv } });
  }));
  root.querySelectorAll<HTMLInputElement>("input[data-buff-lv]").forEach((inp) => on(inp, "change", () => {
    const key = inp.dataset.buffLv!;
    const max = Number(inp.max) || 1;
    const lv = Math.min(max, Math.max(1, Math.round(Number(inp.value) || 1)));
    setState({ buffs: { ...(state.buffs ?? {}), [key]: lv } });
  }));
  root.querySelectorAll<HTMLButtonElement>("button[data-item]").forEach((b) => on(b, "click", () => {
    const item = data.buffItems.find((x) => x.id === Number(b.dataset.item));
    if (item) setState({ items: toggleItem(state.items ?? [], item, data.buffItems) });
  }));
}

function ammoField(data: GameData): string {
  if (!jobChosen() || !RANGED_WEAPONS.includes(state.weapon)) return "";
  const list = data.ammo.filter((a) => a.for === state.weapon);
  if (!list.length) return "";
  const cur = list.find((a) => a.id === state.ammoId);
  const word = state.weapon === "claw" ? tr("Phi tiêu đang dùng", "Throwing stars in use") : tr("Mũi tên đang dùng", "Arrows in use");
  return `
          <label class="field"><span>${word}</span>
            <span class="with-ico">${cur ? iconOf(cur, 32) : `<span class="ico" style="--s:32px" data-l="·" aria-hidden="true"></span>`}
            <select data-k="ammoId" data-num>
              <option value="0">${tr("— Chưa chọn (không cộng) —", "— None picked (adds nothing) —")}</option>
              ${list.map((a) => `<option value="${a.id}" ${a.id === state.ammoId ? "selected" : ""}>${esc(a.name.replace(/ for (Bows|Crossbows)$/, ""))} · +${a.watk} W.ATK${a.reqLevel > 1 ? ` · Lv ${a.reqLevel}` : ""}</option>`).join("")}
            </select></span></label>
          <p class="hint">${tr("W.ATK của đạn cộng vào W.ATK vũ khí (theo NiaDB), dải ATTACK trong game cũng đã gồm đạn. Ô Tổng W.ATK ở trên nhập số chưa gồm đạn, ví dụ nỏ 81 với tên +2 thì nhập 81.", "The ammo's W.ATK adds to the weapon's (per NiaDB), and the ATTACK range in game includes it. Enter Total W.ATK above without the ammo: 81 for a crossbow of 81 with +2 arrows.")}</p>`;
}

function renderWatkCheck(el: HTMLElement, data: GameData, rs: Ruleset): void {
  if (!jobChosen() || isMagicJob()) { el.innerHTML = ""; return; }
  const c = toCharacter(data, false);
  const calc = displayAttackRange(c, rs);
  const ammo = RANGED_WEAPONS.includes(state.weapon) ? data.ammo.find((a) => a.id === state.ammoId && a.for === state.weapon && a.watk > 0) : undefined;
  if ((!state.observedMin || !state.observedMax) && state.watk === null) {
    el.innerHTML = `<p class="hint">${tr("Chưa biết W.ATK? Nhập dải ATTACK trong bảng nhân vật (lúc tắt buff), web sẽ tìm W.ATK khớp.", "Don't know your W.ATK? Enter the ATTACK range from the stat window (buffs off) and the page finds the W.ATK that fits.")}</p>`;
    return;
  }
  if (!state.observedMin || !state.observedMax) {
    el.innerHTML = `<p class="small">${tr(`Theo công thức, bảng nhân vật nên hiện <b class="tnum">${calc.min} – ${calc.max}</b> (${ammo ? `gồm ${ammo.name} +${ammo.watk}, ` : ""}chưa tính buff).`, `By the formula, the stat window should show <b class="tnum">${calc.min} – ${calc.max}</b> (${ammo ? `${ammo.name} +${ammo.watk} included, ` : ""}buffs off).`)}</p>
      <p class="hint">${tr("Nhập dải ATTACK game hiện để kiểm tra. Lệch thì web tìm W.ATK khớp.", "Enter the ATTACK range the game shows to check it. If it differs, the page finds the W.ATK that fits.")}</p>`;
    return;
  }
  const same = (r: { min: number; max: number }) => r.min === state.observedMin && r.max === state.observedMax;
  const ok = same(calc);
  const okBare = !ok && ammo ? same(displayAttackRange({ ...c, totalWatk: c.totalWatk - ammo.watk }, rs)) : false;
  const { totalWatk: _omit, ...rest } = c;
  // the W.ATK field holds the number without the ammo
  const fits = ok || okBare ? [] : inferWatkFromDisplay(rest, rs, { min: state.observedMin, max: state.observedMax }).map((w) => w - (ammo?.watk ?? 0));
  const good = ok || okBare;
  el.innerHTML = `
    <div class="notice ${good ? "good" : "warn"}"><span class="ic">${good ? "✓" : "!"}</span><div>
      <p>${good ? tr("Khớp", "Match") : tr("Lệch", "Mismatch")}: ${tr("công thức ra", "formula gives")} <b class="tnum">${calc.min} – ${calc.max}</b>, ${tr("game hiện", "game shows")} <b class="tnum">${state.observedMin} – ${state.observedMax}</b>.</p>
      ${okBare ? `<p class="small">${tr(`Khớp khi không có ${ammo!.name} (+${ammo!.watk}). Có thể lúc xem bảng bạn chưa gắn loại tên/đạn này, hoặc ô Tổng W.ATK đã gồm nó rồi: khi đó bỏ chọn đạn, nếu không sẽ bị cộng hai lần.`, `It matches without ${ammo!.name} (+${ammo!.watk}). Either it was not loaded when you read the window, or Total W.ATK already includes it: then deselect the ammo, or it counts twice.`)}</p>` : ""}
      ${!good ? (fits.length
        ? `<p>${tr("W.ATK khớp được", "W.ATK that fits")}: <b>${fits.join(", ")}</b>. <button type="button" class="btn-link" id="use-watk">${tr(`Dùng ${fits[0]}`, `Use ${fits[0]}`)}</button></p>`
        : `<p class="hint">${tr("Không có W.ATK nguyên nào khớp: kiểm tra lại chỉ số, cấp mastery, hoặc hệ số vũ khí của patch này.", "No whole W.ATK fits: check the stats, mastery level, or this patch's weapon multiplier.")}</p>`) : ""}
    </div></div>`;
  el.querySelector("#use-watk")?.addEventListener("click", () => setState({ watk: fits[0]! }));
}

/** Effects in the client data that change real fights but are not in the numbers, so the page says so. */
function uncounted(data: GameData, monster: Monster, skill: SkillData | undefined): string[] {
  const out: string[] = [];
  const magic = skill?.kind === "magic";
  const lv = skill?.levels[Math.min(skill.levels.length, state.skillLevel) - 1];
  if (magic && lv?.dot) {
    out.push(tr(`${skill!.name}: ${lv.prop ?? 100}% cơ hội gây thêm ${lv.dot} Basic Attack trong ${lv.dotTime} giây`, `${skill!.name}: ${lv.prop ?? 100}% chance of ${lv.dot} more Basic Attack over ${lv.dotTime} seconds`));
  }
  const job = currentJob();
  const mastery = findMasterySkill(job, state.weapon, data.skills);
  const ml = state.masterySkillLevel > 0 ? mastery?.levels[Math.min(mastery.levels.length, state.masterySkillLevel) - 1] : undefined;
  if (!magic && ml?.dot) out.push(tr(`${mastery!.name}: ${ml.prop}% số đòn làm chảy máu, thêm ${ml.dot}% damage trong ${ml.dotTime} giây`, `${mastery!.name}: ${ml.prop}% of attacks cause a bleed for ${ml.dot}% more damage over ${ml.dotTime} seconds`));
  if (!magic && mastery?.name === "Spear Mastery" && ml?.prop && monster.wdef > 0) {
    out.push(tr(`Spear Mastery: ${ml.prop}% số đòn bỏ qua WDEF, trung bình thêm khoảng ${n1(ml.prop * (1 / defenseMultiplier(monster.wdef) - 1))}% damage`, `Spear Mastery: ${ml.prop}% of attacks ignore WDEF, about ${n1(ml.prop * (1 / defenseMultiplier(monster.wdef) - 1))}% more damage on average`));
  }
  if (!magic && monster.wdef > 0) {
    const down = job.line.includes(120) ? ["Threaten", 10] as const : job.line.includes(400) ? ["Disorder", 5] as const : null;
    if (down) out.push(tr(`${down[0]}: giảm tới ${down[1]} WDEF của quái`, `${down[0]}: lowers the monster's WDEF by up to ${down[1]}`));
  }
  return out;
}

interface ExplainInput {
  a: AttackNumbers; c: CharacterInput; monster: Monster; magic: boolean; skillName: string; skill?: SkillData;
  disp: { min: number; max: number } | null; casts90: number; buffPts: number; ammo?: Ammo; axis: string;
  primary: string; secondary: string | null; rs: Ruleset; variants: AttackNumbers[];
}

/** "From your ATTACK to the number of casts", one step per line, in plain words. */
function explainCard(x: ExplainInput): string {
  const { a, c, monster, magic } = x;
  const t = a.terms;
  const S = t.S ?? 1;
  const r0 = { min: a.rangeBeforeMods.min / S, max: a.rangeBeforeMods.max / S };
  const rng = (r: { min: number; max: number }) => `${n0(Math.floor(r.min))} – ${n0(Math.floor(r.max))}`;
  const times = (r: { min: number; max: number }, k: number) => ({ min: r.min * k, max: r.max * k });
  type Step = { op: string; value: string; unit?: string; title: string; note: string; strong?: boolean };
  const steps: Step[] = [];
  const statsLine = magic
    ? `INT ${n0(c.stats.INT)} · M.ATK ${n0(c.totalMatk)}`
    : `${x.primary} ${n0(c.stats[x.primary as "STR"])}${x.secondary ? ` · ${x.secondary} ${n0(c.stats[x.secondary as "STR"])}` : ""} · W.ATK ${n0(c.totalWatk)}`;
  const sameAsWindow = x.disp && Math.abs(Math.floor(r0.min) - x.disp.min) <= 1 && Math.abs(Math.floor(r0.max) - x.disp.max) <= 1;
  steps.push({
    op: "",
    value: rng(r0),
    title: magic ? tr("Sức phép gốc", "Base magic range") : sameAsWindow ? tr("ATTACK của bạn", "Your ATTACK") : x.buffPts || x.ammo?.watk ? tr("ATTACK khi đánh", "ATTACK when attacking") : tr("Dải đánh gốc", "Base attack range"),
    note: `${statsLine}${x.ammo?.watk ? ` (${tr("gồm", "incl.")} ${x.ammo.name} +${x.ammo.watk})` : ""}${!magic && c.attackPower ? ` · Attack Power +${c.attackPower}` : ""}${!magic ? "" : x.buffPts ? ` (${tr("gồm", "incl.")} buff +${x.buffPts})` : ""}${magic ? "" : ` · ${x.rs.weapons[c.weapon].label} ×${n2(t.W ?? 1)} · mastery ${n0((t.M ?? 0) * 100)}%`}${sameAsWindow ? ` · ${tr("giống bảng nhân vật", "same as the stat window")}` : !magic && x.disp ? ` · ${tr(`bảng nhân vật hiện ${x.disp.min}–${x.disp.max}`, `the stat window shows ${x.disp.min}–${x.disp.max}`)}` : ""}`,
  });
  let cur = r0;
  if (Math.abs(S - 1) > 1e-9) {
    cur = a.rangeBeforeMods;
    steps.push({ op: `×${n0(S * 100)}%`, value: rng(cur), title: x.skillName, note: tr(`Skill đánh ${n0(S * 100)}% damage mỗi hit.`, `The skill deals ${n0(S * 100)}% damage per hit.`) });
  }
  const def = a.mods.defense;
  if (Math.abs(def - 1) > 1e-9) {
    cur = times(cur, def);
    steps.push({ op: `×${n0(def * 100)}%`, value: rng(cur), title: tr("Phòng thủ của quái", "Monster defense"), note: tr(`${magic ? "MDEF" : "WDEF"} ${magic ? monster.mdef : monster.wdef} của ${monster.name} chặn bớt, còn ${n0(def * 100)}%.`, `${monster.name}'s ${magic ? "MDEF" : "WDEF"} ${magic ? monster.mdef : monster.wdef} blocks some; ${n0(def * 100)}% gets through.`) });
  }
  if (Math.abs(a.mods.levelGap - 1) > 1e-9) {
    cur = times(cur, a.mods.levelGap);
    steps.push({ op: `×${n0(a.mods.levelGap * 100)}%`, value: rng(cur), title: tr("Chênh level", "Level gap"), note: tr(`Quái Lv ${monster.level}, bạn Lv ${c.level}: quái cao level hơn thì bạn đánh yếu đi.`, `Monster Lv ${monster.level}, you Lv ${c.level}: higher-level monsters take less.`) });
  }
  if (Math.abs(a.mods.element - 1) > 1e-9) {
    cur = times(cur, a.mods.element);
    steps.push({ op: `×${n0(a.mods.element * 100)}%`, value: rng(cur), title: tr("Nguyên tố", "Element"), note: a.mods.element > 1 ? tr("Quái yếu nguyên tố của skill.", "The monster is weak to the skill's element.") : tr("Quái kháng nguyên tố của skill.", "The monster resists the skill's element.") });
  }
  if (Math.abs(a.mods.pierce - 1) > 1e-9) {
    cur = times(cur, a.mods.pierce);
    steps.push({ op: `×${n0(a.mods.pierce * 100)}%`, value: rng(cur), title: tr("Xuyên mục tiêu", "Pierce"), note: tr("Mục tiêu sau nhận ít damage hơn.", "Later targets take less.") });
  }
  const hitRange = `${n0(a.perHit.min)} – ${n0(a.perHit.maxNoCrit)}`;
  const spread = tr("Đây là damage mỗi hit khi không crit: rơi ngẫu nhiên trong khoảng này, thường gần giữa hơn hai đầu.", "This is the damage per hit without a crit: it lands somewhere in this range, more often near the middle than the ends.");
  const last = steps[steps.length - 1]!;
  if (last.value === hitRange) last.note = `${last.note} ${spread}`;
  else steps.push({ op: "=", value: hitRange, title: tr("Mỗi hit, khi không crit", "Per hit, without a crit"), note: spread });
  if (c.critRatePct > 0) {
    steps.push({ op: tr("crit", "crit"), value: n0(a.perHit.expected), unit: tr("/hit trung bình", "/hit on average"), strong: true, title: tr(`${n0(c.critRatePct)}% số hit crit, mỗi lần ×${n2(a.mods.critHit)}`, `${n0(c.critRatePct)}% of hits crit, ×${n2(a.mods.critHit)} each`), note: tr(`Tính cả crit, trung bình mỗi hit ${n0(a.perHit.expected)}. Hit crit cao nhất ${n0(a.perHit.maxCrit)}.`, `With crits, a hit averages ${n0(a.perHit.expected)}. The biggest crit is ${n0(a.perHit.maxCrit)}.`) });
  } else {
    steps.push({ op: "≈", value: n0(a.perHit.expected), unit: tr("/hit trung bình", "/hit on average"), strong: true, title: tr("Không có crit", "No crit"), note: tr("CRIT. RATE đang là 0.", "CRIT. RATE is 0.") });
  }
  if (a.hitsPerCast > 1) {
    steps.push({ op: `×${a.hitsPerCast}`, value: n0(a.perHit.expected * a.hitsPerCast), unit: tr("/lần dùng", "/cast"), strong: true, title: tr(`${a.hitsPerCast} hit mỗi lần dùng skill`, `${a.hitsPerCast} hits per cast`), note: tr("Damage trung bình mỗi lần bấm skill.", "Average damage per press of the skill.") });
  }
  const castWord = (n: number) => tr(`${n} lần`, n === 1 ? "1 cast" : `${n} casts`);
  if (a.hitRate < 1) {
    steps.push({ op: `×${prob(a.hitRate)}`, value: n0(a.perCast.expected), unit: tr("/lần dùng", "/cast"), strong: true, title: tr("Tỉ lệ đánh trúng", "Chance to hit"), note: tr(`ACC ${n0(totalAccuracy(c) ?? 0)} của bạn so với AVOID ${monster.eva} của quái${monster.level > c.level ? `, quái hơn ${monster.level - c.level} level nên ACC bị giảm` : ""}. Phần trượt tính là 0.`, `Your ACC ${n0(totalAccuracy(c) ?? 0)} against the monster's AVOID ${monster.eva}${monster.level > c.level ? `; it is ${monster.level - c.level} levels above you, which cuts your ACC` : ""}. Misses count as 0.`) });
  }
  steps.push({
    op: `HP ${n0(monster.hp)}`, value: castWord(x.casts90), strong: true,
    title: tr("Số lần để hạ (9/10 con)", "Casts to kill (9 in 10)"),
    note: a.hitRate >= 1 && a.castsToKill.best === a.castsToKill.worst
      ? tr(`Luôn đúng ${castWord(a.castsToKill.best)}.`, `Always exactly ${castWord(a.castsToKill.best)}.`)
      : a.hitRate < 1 ? tr(`May nhất ${castWord(a.castsToKill.best)}. Có thể trượt nên không có số lần chắc chắn.`, `Luckiest ${castWord(a.castsToKill.best)}. Hits can miss, so no number of casts is certain.`)
      : tr(`May nhất ${castWord(a.castsToKill.best)}, xui nhất ${castWord(a.castsToKill.worst)}. Chi tiết ở thẻ xác suất phía trên.`, `Luckiest ${castWord(a.castsToKill.best)}, unluckiest ${castWord(a.castsToKill.worst)}. Details in the chance card above.`),
  });

  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Từ chỉ số ra số lần đánh", "From your stats to casts per kill")}</h2>
        <p class="desc">${tr("Đọc từ trên xuống: mỗi dòng lấy số của dòng trên rồi nhân thêm một yếu tố.", "Read top to bottom: each line takes the number above and applies one more factor.")}</p></div></div>
      <ol class="chain">
        ${steps.map((st) => `<li class="${st.strong ? "strong" : ""}">
          <span class="op" aria-hidden="${st.op ? "false" : "true"}">${esc(st.op)}</span>
          <div class="body"><div class="title">${esc(st.title)}</div><div class="note">${esc(st.note)}</div></div>
          <div class="value">${esc(st.value)}${st.unit ? `<small>${esc(st.unit)}</small>` : ""}</div>
        </li>`).join("")}
      </ol>
      <details class="disclose" style="margin-top:14px"><summary>${tr("Bảng hệ số đầy đủ (cho người muốn kiểm tra công thức)", "Full factor table (to check the formula)")}</summary>
        <div class="split" style="margin-top:10px">
          <div><div class="eyebrow">Damage</div>${damageTable(a)}</div>
          <div><div class="eyebrow">${tr("Hệ số", "Factors")}</div>${termsTable(a)}</div>
        </div>
        <p class="hint">${tr("Công thức đầy đủ ở tab Công thức.", "Full formulas are in the Formulas tab.")}</p>
      </details>
      ${x.variants.length ? `
        <details class="disclose" style="margin-top:8px"><summary>${tr("Phương án khác (do nguồn lệch nhau)", "Other readings (sources disagree)")}</summary>
        ${x.variants.map((v) => `<p class="small" style="margin:8px 0 4px"><b>${esc(tx(v.label))}</b>: ${tr("trung bình", "average")} ${n0(v.perHit.expected)}/hit · ${tr("chắc chắn hạ sau", "always kills by")} ${v.castsToKill.worst}</p>${damageTable(v)}`).join("")}
        <p class="hint" style="margin-top:8px">${tr("Phương án chính", "Main reading")}: ${esc(tx(a.label))}</p></details>` : ""}
    </div>`;
}

function damageTable(a: AttackNumbers): string {
  return `
  <table class="kv">
    <tr><th>${tr("Mỗi hit: thấp nhất", "Per hit: lowest")}</th><td>${n0(a.perHit.min)}</td></tr>
    <tr><th>${tr("Mỗi hit: trung bình (không crit)", "Per hit: average (no crit)")}</th><td>${n0(a.perHit.avg)}</td></tr>
    <tr><th>${tr("Mỗi hit: cao nhất (không crit / crit)", "Per hit: highest (no crit / crit)")}</th><td>${n0(a.perHit.maxNoCrit)} / ${n0(a.perHit.maxCrit)}</td></tr>
    <tr><th>${tr("Mỗi hit: kỳ vọng (có crit)", "Per hit: expected (with crit)")}</th><td><b>${n0(a.perHit.expected)}</b></td></tr>
    <tr><th>${tr("Số hit mỗi lần dùng", "Hits per cast")}</th><td>${a.hitsPerCast}</td></tr>
    <tr><th>${tr("Mỗi lần dùng: kỳ vọng", "Per cast: expected")}</th><td>${n0(a.perCast.expected)}</td></tr>
  </table>`;
}

function termsTable(a: AttackNumbers): string {
  const t = a.terms;
  const label = (k: string) => ({
    S: tr("S · % skill", "S · skill %"), W: tr("W · hệ số vũ khí", "W · weapon multiplier"), M: tr("M · mastery", "M · mastery"),
    statDiv: "StatDiv", apDiv: "APDiv", primary: tr("Chỉ số chính", "Main stat"), secondary: tr("Chỉ số phụ", "Secondary stat"),
    magicTotal: tr("Phép tổng", "Magic total"), INT: "INT",
  } as Record<string, string>)[k] ?? k;
  return `
  <table class="kv">
    <tr><th>${tr("Dải trước khi tính quái", "Range before the monster")}</th><td>${n1(a.rangeBeforeMods.min)} – ${n1(a.rangeBeforeMods.max)}</td></tr>
    ${Object.entries(t).map(([k, v]) => `<tr><th>${esc(label(k))}</th><td>${n2(v)}</td></tr>`).join("")}
    <tr><th>${tr("DEF quái", "Monster DEF")}</th><td>× ${n2(a.mods.defense)}</td></tr>
    <tr><th>${tr("Chênh level", "Level gap")}</th><td>× ${n2(a.mods.levelGap)}</td></tr>
    <tr><th>${tr("Nguyên tố", "Element")}</th><td>× ${n2(a.mods.element)}</td></tr>
    ${a.mods.pierce !== 1 ? `<tr><th>${tr("Xuyên mục tiêu", "Pierce")}</th><td>× ${n2(a.mods.pierce)}</td></tr>` : ""}
    <tr><th>${tr("Crit (khi crit / kỳ vọng)", "Crit (on crit / expected)")}</th><td>× ${n2(a.mods.critHit)} / × ${n2(a.mods.critExpected)}</td></tr>
  </table>`;
}

interface Snapshot { hit: number; perHit: number; perCast: number; casts90: number; castsSure: number; pTarget: number; range: { min: number; max: number } | null }

function snapshot(c: CharacterInput, mob: MonsterInput, rs: Ruleset, spec: AttackSpec, magic: boolean, targetCasts: number): Snapshot | null {
  const r = computeAttack(c, mob, rs, spec);
  const m = hitModel(c, mob, rs, spec);
  if (!r.ok || !m) return null;
  const hp = Math.max(1, mob.hp);
  return {
    hit: r.main.hitRate,
    perHit: r.main.perHit.expected,
    perCast: r.main.perCast.expected,
    casts90: castsAtConfidence(m, hp, 0.9),
    castsSure: r.main.castsToKill.worst,
    pTarget: killChance(m, hp, targetCasts),
    range: magic ? null : displayAttackRange(c, rs),
  };
}

function renderResults(el: HTMLElement, data: GameData, rs: Ruleset, goPlanner: () => void): void {
  const monster = currentMonster(data);
  const mob = toMonster(monster);
  const c = toCharacter(data);
  const spec = currentSpec(data);
  const res = computeAttack(c, mob, rs, spec);
  const skill = currentSkill(data);
  const magic = skill?.kind === "magic";
  const skillName = skill?.name ?? tr("Đánh thường", "Basic attack");

  const head = (extra: string) => `
    <div class="card">
      <div class="target">
        ${iconOf(monster, 56, "mob")}
        <div>
          <h2>${skill ? iconOf(skill, 24, "inline") : ""}${esc(skillName)} <span class="muted" aria-hidden="true">→</span> ${esc(monster.name)}</h2>
          <div class="facts">${monsterFacts(monster)}</div>
        </div>
      </div>
      ${extra}
    </div>`;

  if (!res.ok) {
    paint(el, `${head("")}<div class="notice bad"><span class="ic">!</span><p>${tr("Không tính được", "Cannot compute")}: ${esc(tx(res.reason))}</p></div>`);
    return;
  }
  const a = res.main;
  const m = hitModel(c, mob, rs, spec)!;
  const acc = totalAccuracy(c) ?? 0;
  const acc100 = accuracyFor(1, c.level, mob);
  const guessed = state.acc === null;
  const accNotice = a.hitRate >= 1 ? "" : `<div class="notice warn" id="miss"><span class="ic">!</span><div>
      <p><b>${a.hitRate <= 0 ? tr("Không đánh trúng được con này.", "You cannot hit this monster.") : tr(`Trượt ${prob(1 - a.hitRate)} số hit.`, `${prob(1 - a.hitRate)} of hits miss.`)}</b> ${tr(`ACC ${guessed ? "ước tính " : ""}${n0(acc)}, cần ${n0(acc100)} để không trượt (thiếu ${n0(acc100 - acc)}).`, `${guessed ? "Estimated " : ""}ACC ${n0(acc)}; ${n0(acc100)} never misses (${n0(acc100 - acc)} short).`)}</p>
      ${guessed ? `<p class="small">${tr("Số ước tính chưa gồm ACC từ đồ và skill. Nhập ACC trong bảng nhân vật để đúng hơn.", "The estimate leaves out ACC from gear and skills. Enter ACC from the stat window for a better number.")}</p>` : ""}
    </div></div>`;
  if (a.hitRate <= 0) {
    paint(el, `${head("")}${accNotice}`);
    return;
  }
  const hp = Math.max(1, monster.hp);
  const curve = killCurve(m, hp);
  const mean = meanCasts(m, hp);
  const casts90 = castsAtConfidence(m, hp, 0.9);
  const castWord = (n: number) => tr(`${n} lần`, n === 1 ? "1 cast" : `${n} casts`);
  const disp = magic ? null : displayAttackRange(c, rs); // with buffs and ammo
  const dispWindow = magic ? null : displayAttackRange(toCharacter(data, false), rs); // what the stat window shows: arrows in, buffs out
  const primary = magic ? "INT" : rs.weapons[c.weapon].primary;
  const secondary = magic ? null : rs.weapons[c.weapon].secondary[0]!;
  const secondaryName = magic ? "" : rs.weapons[c.weapon].secondary.join(tr(" hoặc ", " or ")); // STR and DEX count the same for daggers and claws
  const missing = uncounted(data, monster, skill);
  const axis = magic ? "M.ATK" : "W.ATK";

  const buffNow = magic ? currentBuffs(data).mad : currentBuffs(data).pad;
  const ammoNow = currentAmmo(data);
  const extrasWord = [buffNow ? (magic ? tr(`buff +${buffNow}`, `buffs +${buffNow}`) : `Attack Power +${buffNow}`) : ""][0]!;
  // ---- KPI row
  const kpis = `
    <div class="kpis" style="margin-top:16px">
      ${dispWindow && disp ? `<div class="kpi"><span class="label">${tr("ATTACK (bảng nhân vật)", "ATTACK (stat window)")}</span><span class="value">${n0(dispWindow.min)} – ${n0(dispWindow.max)}</span><span class="sub">${disp.max !== dispWindow.max ? tr(`khi đánh, có ${extrasWord}: ${n0(disp.min)} – ${n0(disp.max)}`, `when attacking, with ${extrasWord}: ${n0(disp.min)} – ${n0(disp.max)}`) : tr("chưa tính quái", "before the monster")}</span></div>` : ""}
      <div class="kpi"><span class="label">${tr("Damage mỗi hit", "Damage per hit")}</span><span class="value">${n0(a.perHit.expected)}</span><span class="sub">${tr("kỳ vọng có crit", "expected, crits included")} · ${n0(a.perHit.min)}–${n0(a.perHit.maxCrit)}</span></div>
      <div class="kpi accent"><span class="label">${tr("Số lần dùng để hạ (9/10 con)", "Casts to kill (9 in 10)")}</span><span class="value">${casts90}<small>${tr("lần", casts90 === 1 ? "cast" : "casts")}</small></span><span class="sub">${tr("nhanh nhất", "best")} ${a.castsToKill.best} · ${a.hitRate < 1 ? tr(`trúng ${prob(a.hitRate)}`, `${prob(a.hitRate)} hit`) : `${tr("chắc chắn", "always by")} ${a.castsToKill.worst}`}</span></div>
      <div class="kpi"><span class="label">${tr("Damage mỗi lần dùng", "Damage per cast")}</span><span class="value">${n0(a.perCast.expected)}</span><span class="sub">${a.hitsPerCast} ${tr("hit/lần", a.hitsPerCast === 1 ? "hit per cast" : "hits per cast")}${a.mpCost ? ` · ${n0(a.mpCost)} MP` : ""}</span></div>
    </div>`;

  // ---- unspent AP
  let apCard = "";
  const ap = Math.max(0, Math.floor(state.apLeft ?? 0));
  if (ap > 0) {
    const t0 = Math.max(1, casts90 - 1);
    const now = snapshot(c, mob, rs, spec, magic, t0);
    const alt = snapshot(applyUpgrade(c, { label: "", stats: { [primary]: ap } }), mob, rs, spec, magic, t0);
    if (now && alt) {
      const g = (alt.perCast / now.perCast - 1) * 100;
      apCard = `<div class="notice good"><span class="ic">+</span><div>
        <p>${tr(`Bạn còn <b>${ap} AP</b>. Cộng hết vào <b>${primary}</b>: damage mỗi lần ${pct(g, 1)}, số lần để hạ (9/10) <b>${now.casts90} → ${alt.casts90}</b>, xác suất hạ trong ${t0} lần ${prob(now.pTarget)} → ${prob(alt.pTarget)}.`, `You have <b>${ap} AP</b> left. All into <b>${primary}</b>: damage per cast ${pct(g, 1)}, casts to kill (9 in 10) <b>${now.casts90} → ${alt.casts90}</b>, chance to kill in ${t0} ${prob(now.pTarget)} → ${prob(alt.pTarget)}.`)}</p>
        ${secondary ? `<p class="small">${tr(`${secondaryName} chỉ nên cộng vừa đủ yêu cầu của đồ; còn lại vào ${primary}.`, `Put ${secondaryName} only up to gear requirements; the rest into ${primary}.`)}</p>` : ""}
      </div></div>`;
    }
  }

  // ---- kill curve
  const missNote = a.hitRate < 1 ? tr(`, đã tính ${prob(1 - a.hitRate)} đánh trượt.`, `, with ${prob(1 - a.hitRate)} misses counted.`) : tr(". Bạn không đánh trượt con này.", ". You never miss this one.");
  const curveCard = `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Xác suất hạ trong N lần dùng", "Chance to kill within N casts")}</h2>
        <p class="desc">${magic
          ? tr(`HP ${n0(hp)}. Tính từ phân bố damage: mỗi hit roll 1 lần, crit tính riêng từng hit${missNote}`, `HP ${n0(hp)}. From the damage distribution: one roll per hit, crit rolled per hit${missNote}`)
          : tr(`HP ${n0(hp)}. Tính từ phân bố damage: mỗi hit roll 2 lần${m.parts.length > 1 ? `, ${n0(m.parts[0]!.p * 100)}% là chém và ${n0(m.parts[1]!.p * 100)}% là đâm` : ""}, crit tính riêng từng hit${missNote}`, `HP ${n0(hp)}. From the damage distribution: two rolls per hit${m.parts.length > 1 ? `, ${n0(m.parts[0]!.p * 100)}% swings and ${n0(m.parts[1]!.p * 100)}% stabs` : ""}, crit rolled per hit${missNote}`)}</p></div></div>
      <div class="meters" role="list">
        ${curve.casts.map((k, i) => {
          const p = curve.p[i]!;
          return `<span class="name" role="listitem">≤ ${esc(castWord(k))}</span>
            <span class="meter" data-tip="${esc(tr(`${prob(p)} số con chết trong ${k} lần dùng`, `${prob(p)} of kills take ${k} casts or fewer`))}" tabindex="0" aria-label="${esc(`${castWord(k)}: ${prob(p)}`)}"><i style="width:${(p * 100).toFixed(2)}%"></i></span>
            <span class="val">${prob(p)}</span>`;
        }).join("")}
      </div>
      ${a.mpCost ? `<p class="hint" style="margin-top:10px">${tr(`Trung bình ${n1(mean)} lần dùng, khoảng ${n0(mean * a.mpCost)} MP mỗi con.`, `${n1(mean)} casts on average, about ${n0(mean * a.mpCost)} MP per kill.`)}</p>` : ""}
    </div>`;

  // ---- conversions (big numbers)
  const ppw = magic ? null : primaryPerWatk(c, mob, rs, spec);
  const base = a.perCast.expected;
  const gain = (u: Upgrade) => {
    const r = computeAttack(applyUpgrade(c, u), mob, rs, spec);
    return r.ok ? (r.main.perCast.expected / base - 1) * 100 : 0;
  };
  const gAxis = gain(magic ? { label: "", matk: 1 } : { label: "", watk: 1 });
  const gPrimary = gain({ label: "", stats: { [primary]: magic ? 2 : 1 } }) / (magic ? 2 : 1);
  const gSecondary = secondary ? gain({ label: "", stats: { [secondary]: 1 } }) : 0;
  const gCrit = gain({ label: "", critRatePct: 1 });
  const perAxis = (g: number) => (gAxis > 0 ? g / gAxis : 0);
  const tiles: string[] = [];
  const tile = (lhs: string, big: string, unit: string, p: string) => `<div class="tile"><div class="lhs">${esc(lhs)} =</div><div class="eq"><span class="big">${esc(big)}</span><span class="unit">${esc(unit)}</span></div><p>${p}</p></div>`;
  const primPerAxis = magic ? (gPrimary > 0 ? gAxis / gPrimary : 0) : ppw ?? 0;
  if (primPerAxis > 0) tiles.push(tile(`1 ${axis}`, n1(primPerAxis), primary, tr(`Muốn bù 1 ${axis} cần khoảng ${n1(primPerAxis)} ${primary}.`, `About ${n1(primPerAxis)} ${primary} does what 1 ${axis} does.`)));
  if (secondary && gSecondary > 0) tiles.push(tile(`1 ${primary}`, n1(gPrimary / gSecondary), secondaryName, tr(`${secondaryName} chỉ nên cộng vừa đủ yêu cầu đồ.`, `Only add ${secondaryName} up to gear requirements.`)));
  if (gCrit > 0) tiles.push(tile(tr("1% crit", "1% crit"), n2(perAxis(gCrit)), axis, tr(`Với CRIT. DAMAGE ${n0(c.critDamagePct)}%.`, `At CRIT. DAMAGE ${n0(c.critDamagePct)}%.`)));
  tiles.push(tile(`+1 ${axis}`, pct(gAxis, 2), "dmg", tr("Damage kỳ vọng mỗi lần dùng.", "Expected damage per cast.")));
  const convCard = `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Quy đổi chỉ số", "Stat conversions")}</h2>
        <p class="desc">${tr("Ở chỉ số hiện tại, theo damage kỳ vọng. Tỉ lệ đổi khi chỉ số đổi: chỉ số chính càng cao thì W.ATK càng đáng giá.", "At your current stats, by expected damage. The rates move as stats change: the higher your main stat, the more each W.ATK is worth.")}</p></div></div>
      <div class="conv">${tiles.join("")}</div>
    </div>`;

  // ---- upgrade comparison + what-if
  const ups = compareUpgrades(c, mob, rs, spec, magic
    ? [{ label: "+5 M.ATK", matk: 5 }, { label: "+10 INT", stats: { INT: 10 } }, { label: "+1% crit", critRatePct: 1 }, { label: "+5% crit dmg", critDamagePct: 5 }]
    : [{ label: "+1 W.ATK", watk: 1 }, { label: "+5 W.ATK", watk: 5 }, { label: `+10 ${primary}`, stats: { [primary]: 10 } }, { label: "+1% crit", critRatePct: 1 }, { label: "+5% crit dmg", critDamagePct: 5 }]);
  const maxGain = Math.max(0.01, ...(ups?.results.map((u) => u.gainPct) ?? [0]));
  const before = snapshot(c, mob, rs, spec, magic, Math.max(1, casts90 - 1));
  const wi: Upgrade = { label: "", watk: magic ? 0 : whatIf.watk, matk: magic ? whatIf.watk : 0, stats: { [primary]: whatIf.primary }, critRatePct: whatIf.crit, critDamagePct: whatIf.critDmg };
  const after = snapshot(applyUpgrade(c, wi), mob, rs, spec, magic, Math.max(1, casts90 - 1));
  const target = Math.max(1, casts90 - 1);
  const row = (label: string, b: number, af: number, fmt: (x: number) => string, better: "up" | "down", unit = "") =>
    `<tr><th scope="row">${esc(label)}</th><td class="num">${fmt(b)}${unit}</td><td class="num">${fmt(af)}${unit}</td><td class="num">${delta(af - b, `${signed(af - b, Number.isInteger(af - b) ? 0 : 1)}${unit}`, better)}</td></tr>`;
  const compareCard = `
    <div class="card">
      <div class="card-head"><div><h2>${tr("So sánh nâng cấp", "Compare upgrades")}</h2>
        <p class="desc">${tr("Mỗi thanh: damage kỳ vọng tăng bao nhiêu % nếu thêm đúng lượng đó.", "Each bar: how much expected damage rises with exactly that much added.")}</p></div></div>
      ${ups ? `<div class="bars">${ups.results.map((u) => `<span class="name">${esc(u.label)}</span><span class="track" data-tip="${esc(`${u.label}: ${pct(u.gainPct, 2)}`)}" tabindex="0" aria-label="${esc(`${u.label}: ${pct(u.gainPct, 2)}`)}"><i style="width:${Math.max(1, (u.gainPct / maxGain) * 100).toFixed(1)}%"></i></span><span class="val">${pct(u.gainPct, 2)}</span>`).join("")}</div>` : ""}
      <h3>${tr("Thử nâng", "Try it")}</h3>
      <div class="whatif">
        <label class="field"><span>+ ${axis}</span><input type="number" inputmode="numeric" id="wi-watk" value="${whatIf.watk}"></label>
        <label class="field"><span>+ ${primary}</span><input type="number" inputmode="numeric" id="wi-primary" value="${whatIf.primary}"></label>
        <label class="field"><span>+ CRIT. RATE (%)</span><input type="number" inputmode="numeric" id="wi-crit" value="${whatIf.crit}"></label>
        <label class="field"><span>+ CRIT. DAMAGE (%)</span><input type="number" inputmode="numeric" id="wi-critdmg" value="${whatIf.critDmg}"></label>
      </div>
      ${before && after ? `
      <div class="table-wrap" style="margin-top:12px"><table class="dt compact snug">
        <thead><tr><th scope="col">${tr("Chỉ số", "Metric")}</th><th scope="col" class="num">${tr("Hiện tại", "Now")}</th><th scope="col" class="num">${tr("Sau khi nâng", "After")}</th><th scope="col" class="num">${tr("Thay đổi", "Change")}</th></tr></thead>
        <tbody>
          ${before.range && after.range ? `<tr><th scope="row">ATTACK</th><td class="num">${before.range.min} – ${before.range.max}</td><td class="num">${after.range.min} – ${after.range.max}</td><td class="num">${delta(after.range.max - before.range.max, signed(after.range.max - before.range.max, 0), "up")}</td></tr>` : ""}
          ${row(tr("Damage mỗi hit (kỳ vọng)", "Damage per hit (expected)"), before.perHit, after.perHit, n0, "up")}
          ${row(tr("Số lần để hạ (90%)", "Casts to kill (90%)"), before.casts90, after.casts90, n0, "down")}
          ${before.hit < 1 || after.hit < 1 ? row(tr("Tỉ lệ trúng", "Hit chance"), before.hit * 100, after.hit * 100, n1, "up", "%") : row(tr("Số lần chắc chắn hạ", "Casts that always kill"), before.castsSure, after.castsSure, n0, "down")}
          <tr><th scope="row">${esc(tr(`Xác suất hạ trong ${target} lần`, `Chance to kill in ${target} ${target === 1 ? "cast" : "casts"}`))}</th><td class="num">${prob(before.pTarget)}</td><td class="num">${prob(after.pTarget)}</td><td class="num">${delta(after.pTarget - before.pTarget, `${signed((after.pTarget - before.pTarget) * 100, 1)} ${tr("điểm %", "pts")}`, "up")}</td></tr>
        </tbody>
      </table></div>` : ""}
    </div>`;

  // ---- how the number comes about, one step per line
  const buffs = currentBuffs(data);
  const details = explainCard({ a, c, monster, magic, skillName, skill, disp: dispWindow, casts90, buffPts: magic ? buffs.mad : buffs.pad, ammo: ammoNow, axis, primary, secondary, rs, variants: res.variants });

  const teaser = `
    <div class="card">
      <div class="card-head" style="margin-bottom:0"><div><h2>${tr(`Muốn hạ ${esc(monster.name)} trong ${target} lần?`, `Want ${esc(monster.name)} down in ${target} ${target === 1 ? "cast" : "casts"}?`)}</h2>
        <p class="desc">${tr("Tab Kế hoạch sớ tìm cách đập sớ rẻ nhất để đạt số lần dùng bạn chọn, theo giá thị trường và ngân sách.", "The scroll planner finds the cheapest scrolls to reach the cast count you pick, using market prices and your budget.")}</p></div>
        <div class="actions"><button type="button" class="btn primary" id="go-planner">${tr("Mở kế hoạch sớ", "Open the planner")} →</button></div></div>
    </div>`;

  const swap = { data, c, mob, monster, rs, spec, magic: isMagicJob(), group: jobGroup(), target };
  paint(el, `
    ${head(kpis)}
    ${accNotice}
    ${apCard}
    ${res.warnings.length ? `<div class="notice warn"><span class="ic">!</span><ul>${res.warnings.map((w) => `<li>${esc(tx(w))}</li>`).join("")}</ul></div>` : ""}
    ${curveCard}
    ${missing.length ? `<div class="notice"><span class="ic">i</span><div><p>${tr("Có trong game nhưng chưa tính vào các số ở đây:", "In the game, but not in these numbers:")}</p><ul>${missing.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div></div>` : ""}
    ${levelCard({ c, mob, monster, rs, spec, main: mainStat(currentJob()), target, mp: a.mpCost })}
    ${swapCard(swap)}
    ${convCard}
    ${compareCard}
    ${details}
    ${teaser}
    <p class="hint">${tr("Công thức: MeowDB (Classic). Dữ liệu quái/skill: OSMS", "Formulas: MeowDB (Classic). Monster/skill data: OSMS")}, build ${esc(data.meta.clientBuild.slice(0, 8))}. ${esc(tx(rs.notes))}</p>`);

  const bind = (id: string, key: keyof typeof whatIf) => on(el.querySelector(`#${id}`), "change", (e) => {
    whatIf[key] = Number((e.target as HTMLInputElement).value) || 0;
    notify();
  });
  bind("wi-watk", "watk");
  bind("wi-primary", "primary");
  bind("wi-crit", "crit");
  bind("wi-critdmg", "critDmg");
  on(el.querySelector("#go-planner"), "click", goPlanner);
  wireSwap(el);
}
