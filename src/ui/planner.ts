// Scroll planner tab: pick a monster, a number of casts and the slots left; the
// page finds which scrolls raise the chance to kill in that many casts the most
// for the meso, says plainly whether the goal can be reached, and what more
// meso would buy. The search runs in a worker (planner-worker.ts).

import {
  applyGains, autoCasts, averagePrice, castsAtConfidence, computeAttack, displayAttackRange, GAIN_KEYS, gainEq, getRuleset, hitModel, killChance, MARKET_ID, meanHit, relevantScrolls, sourceDate, STALE_DAYS, WEAPON_SCROLL_SLOT, weekTrend,
  type CharacterInput, type GainKey, type NeedJob, type NeedReport, type NeedRow, type PlanItem, type PlanJob, type PlanLevel, type PlanReport, type ScrollPlan,
} from "../engine";
import { buffSkillDefs } from "../buffs";
import { mainStat } from "../classes";
import { specialMonsterIds, type GameData, type ScrollData } from "../data";
import { tr } from "../i18n";
import { buffControls, buffTag, buildReady, currentJob, currentMonster, currentSkill, currentSpec, missingFields, monsterFacts, monsterOptions, setState, state, toCharacter, toMonster, wireBuffs } from "./calc";
import { $, compact, esc, iconOf, meso, n0, n1, n2, pct, prob, shortDate, storage, timeAgo } from "./dom";
import { on, paint, rerenderSoon } from "./paint";
import { answer, type Answer, type Work, type WorkerJob, type WorkerReply } from "./planner-worker";
import { setTrackNote } from "./track";
import { exportPrices, getMarket, getPrices, MARKET_SOURCE, marketItem, resetPrices, setPrice, SOURCE_IDS, SOURCES, staleValue } from "./prices";

type SlotKey = "glove" | "cape" | "overall" | "earring" | "weapon";
const SLOT_KEYS: SlotKey[] = ["glove", "overall", "cape", "earring", "weapon"];
const SLOT_MAX: Record<SlotKey, number> = { glove: 5, cape: 5, overall: 10, earring: 5, weapon: 7 };
const GOALS = [0.5, 0.9, 0.99];

export interface PlanState {
  mode: "damage" | "kill"; // the most damage, or a kill within N casts
  spend: "worth" | "most"; // without a reachable goal: stop where it gets dear, or go as far as the budget allows
  pick: Partial<Record<SlotKey, number>>; // scroll chosen by hand for an item (its id); absent = the page picks
  casts: number | null; // null = automatic (see PlanJob)
  conf: number; // wanted share of kills: 0.5 | 0.9 | 0.99
  slots: Record<SlotKey, number>;
  budget: number | null;
  npc: boolean; // can buy the account-shared Lesser scrolls from NPCs (citizenship rank)
}

const DEFAULT: PlanState = {
  mode: "damage", spend: "most", pick: {}, casts: null, conf: 0.9, slots: { glove: 5, cape: 5, overall: 10, earring: 5, weapon: 0 }, budget: 5_000_000, npc: false,
};
const KEY = "mscw-calc.plan.v1";
function readPlan(): PlanState {
  const p = storage.get(KEY, DEFAULT);
  const clean = Object.fromEntries(SLOT_KEYS.map((k) => [k, clampSlots(p.slots?.[k] ?? DEFAULT.slots[k])])) as PlanState["slots"];
  const pick = Object.fromEntries(SLOT_KEYS.flatMap((k) => (Number(p.pick?.[k]) > 0 ? [[k, Number(p.pick![k])]] : []))) as PlanState["pick"];
  return { mode: p.mode === "kill" ? "kill" : "damage", spend: p.spend === "worth" ? "worth" : "most", pick, casts: p.casts ?? null, conf: GOALS.includes(p.conf) ? p.conf : p.conf >= 1 ? 0.99 : 0.9, slots: clean, budget: p.budget ?? null, npc: Boolean(p.npc) };
}
function clampSlots(n: unknown): number { return Math.min(15, Math.max(0, Math.floor(Number(n) || 0))); }
let plan: PlanState = readPlan();
let picked: { key: string; index: number } | null = null; // the plan level the reader clicked, for these inputs
/** The goal and slots as saved, and a way to put back those of another character. */
export const planState = (): PlanState => plan;
export function loadPlan(p: Partial<PlanState> | null): void { setPlan({ ...DEFAULT, ...p }); }
const listeners: Array<() => void> = [];
export function onPlanChange(fn: () => void): void { listeners.push(fn); }
function setPlan(patch: Partial<PlanState>): void {
  plan = { ...plan, ...patch };
  storage.set(KEY, plan);
  listeners.forEach((f) => f());
}
globalThis.addEventListener?.("storage", (e) => { // edited in another browser tab
  if ((e as StorageEvent).key !== KEY) return;
  plan = readPlan();
  listeners.forEach((f) => f());
});

const slotLabel = (k: SlotKey): string => ({
  glove: tr("Găng", "Gloves"), cape: tr("Áo choàng", "Cape"), overall: tr("Áo overall", "Overall"),
  earring: tr("Bông tai", "Earrings"), weapon: tr("Vũ khí", "Weapon"),
})[k];

const goalLabel = (c: number): string => (c >= 0.99 ? tr("99/100 con", "99 in 100") : c >= 0.9 ? tr("9/10 con", "9 in 10") : tr("Một nửa", "Half"));
const castWord = (n: number) => tr(`${n0(n)} lần`, n === 1 ? "1 cast" : `${n0(n)} casts`);

const GAIN_LABEL: Record<string, string> = { incWAT: "W.ATK", incMAD: "M.ATK", incSTR: "STR", incDEX: "DEX", incINT: "INT", incLUK: "LUK", incCRT: "% crit", incCRD: "% crit dmg" };
const gainText = (g: Record<string, number>) => Object.entries(g).map(([k, v]) => `+${n1(v)} ${GAIN_LABEL[k] ?? k}`).join(", ");
const tierText = (s: ScrollData) => (s.destroyRate > 0 ? tr(`${s.successRate}% · nổ ${s.destroyRate}%`, `${s.successRate}% · ${s.destroyRate}% destroy`) : `${s.successRate}%`);

/** "5m", "5tr", "1,5b", "1 tỷ", "500k", "2.050.000", or just "5" (= 5m) → meso. null if unreadable. */
export function parseMeso(text: string): number | null {
  const t = text.trim().toLowerCase().normalize("NFC").replace(/\s+/g, "").replace(/meso$/, "");
  const m = /^([0-9][0-9.,]*)(k|m|tr|triệu|trieu|b|tỷ|tỉ|ty|ti)?$/.exec(t);
  if (!m) return null;
  let num = m[1]!;
  // "2.050.000" / "2,050,000" are thousands; one separator before 1–2 digits is a decimal.
  if (/^\d{1,3}([.,]\d{3})+$/.test(num) && !m[2]) num = num.replace(/[.,]/g, "");
  else num = num.replace(",", ".");
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  const mult = { k: 1e3, m: 1e6, tr: 1e6, "triệu": 1e6, trieu: 1e6, b: 1e9, "tỷ": 1e9, "tỉ": 1e9, ty: 1e9, ti: 1e9 }[m[2] ?? ""] ?? (v < 1000 ? 1e6 : 1);
  return Math.round(v * mult);
}

/** Scroll name, with the nickname players use. */
const scrollName = (name: string): string => esc(name) + (/^Gloves Attack/.test(name) ? " (GFA)" : "");

function slotName(k: SlotKey, c: CharacterInput): string | null {
  if (k === "weapon") return WEAPON_SCROLL_SLOT[c.weapon];
  return { glove: "Glove", cape: "Cape", overall: "Overall", earring: "Earring" }[k];
}

interface Computed extends PlanReport {
  scrolls: ScrollData[];
  missingPrice: string[];
  slots: number; // slots typed in for items this job can scroll
  priced: number; // scrolls that could be considered
}

// ---- asking the worker -------------------------------------------------------

let worker: Worker | null | undefined; // undefined = not tried yet, null = not available
interface Pending extends WorkerJob { done: (r: Answer | Error) => void }
let busy: Pending | null = null;
let queued: Pending | null = null;
let nextId = 1;

function finish(r: Answer | Error): void {
  const job = busy!;
  busy = null;
  job.done(r);
  if (queued) { const q = queued; queued = null; send(q); }
}
function here(job: Pending): void { // no worker: do it on this thread, after the paint
  setTimeout(() => {
    let r: Answer | Error;
    try { r = answer(job.ruleset, job.work); } catch (e) { r = e as Error; }
    finish(r);
  }, 16);
}
function send(job: Pending): void {
  busy = job;
  if (worker === undefined) {
    try {
      worker = new Worker(new URL("./planner-thread.ts", import.meta.url), { type: "module" });
      worker.addEventListener("message", (e: MessageEvent<WorkerReply>) => {
        if (e.data.id === busy?.id) finish(e.data.error ? new Error(e.data.error) : e.data.answer ?? null);
      });
      worker.addEventListener("error", () => { worker = null; if (busy) here(busy); });
    } catch { worker = null; }
  }
  if (worker) worker.postMessage({ id: job.id, ruleset: job.ruleset, work: job.work } satisfies WorkerJob);
  else here(job);
}
/** Only the newest question matters: one that is still waiting is replaced. */
function ask(ruleset: string, work: Work, done: (r: Answer | Error) => void): void {
  const j = { id: nextId++, ruleset, work, done };
  if (busy) queued = j; else send(j);
}

let cache: { key: string; value: Computed | string } | null = null;
let asked = "";
let needs: { key: string; base: string; value: NeedReport | null } | null = null;
let needsAsked = "";

/** Everything the search needs, or a sentence saying why there is nothing to search. */
function question(data: GameData): { job: PlanJob; needs: NeedJob; rest: Pick<Computed, "scrolls" | "missingPrice" | "slots" | "priced"> } | string {
  const rs = getRuleset(state.ruleset);
  const char = toCharacter(data);
  const monster = toMonster(currentMonster(data));
  const spec = currentSpec(data);
  const magic = spec.skill?.kind === "magic";
  const m = hitModel(char, monster, rs, spec);
  if (!m) return tr("Đòn đánh này chưa tính được (xem tab Tính damage).", "This attack cannot be computed yet (see the Damage tab).");
  if (m.hitRate <= 0) return tr("Bạn chưa đánh trúng được con này nên ép sớ tấn công chưa có ích. Cần thêm ACC hoặc level (xem tab Tính damage).", "You cannot hit this monster yet, so attack scrolls do not help. You need more ACC or levels (see the Damage tab).");
  const scrolls = relevantScrolls(data.scrolls, char, rs, magic, plan.npc) as ScrollData[];
  const prices = getPrices();
  const missing = new Set<string>();
  const items: PlanItem[] = [];
  const fresh: PlanItem[] = []; // as if nothing had been scrolled yet
  let slots = 0;
  for (const k of SLOT_KEYS) {
    const name = slotName(k, char);
    if (!name) continue;
    const options = scrolls.filter((s) => s.slot === name && s.destroyRate === 0).flatMap((s) => {
      const { avg } = averagePrice(prices[String(s.id)], SOURCE_IDS);
      if (avg === null) { if (plan.slots[k]) missing.add(s.name); return []; }
      return [{ id: s.id, name: s.name, p: s.successRate / 100, price: avg, gain: s.gain }];
    });
    fresh.push({ key: k, slots: SLOT_MAX[k], options });
    if (!plan.slots[k]) continue;
    slots += plan.slots[k];
    const chosen = options.filter((o) => o.id === plan.pick[k]);
    items.push(chosen.length ? { key: k, slots: plan.slots[k], options: chosen, must: true } : { key: k, slots: plan.slots[k], options });
  }
  const input = { char, monster, spec, casts: plan.mode === "kill" ? plan.casts ?? 0 : 0, goal: plan.conf, items, budget: plan.budget, spend: plan.spend };
  return {
    needs: { input, fresh, main: magic ? "INT" : mainStat(currentJob()) },
    job: {
      input: plan.mode === "damage" ? { ...input, objective: "damage", goal: 2 } : input, // 2: as much as possible, no finish line
    },
    rest: { scrolls, missingPrice: [...missing], slots, priced: items.reduce((s, it) => s + it.options.length, 0) },
  };
}

/** "Skill → monster" card on top of the results; `extra` goes under the monster's facts. */
function targetCard(data: GameData, extra: string): string {
  const monster = currentMonster(data);
  const skill = currentSkill(data);
  return `
      <div class="card">
        <div class="target">
          ${iconOf(monster, 56, "mob")}
          <div><h2>${skill ? iconOf(skill, 24, "inline") : ""}${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))} <span class="muted" aria-hidden="true">→</span> ${esc(monster.name)}</h2>
          <div class="facts">${monsterFacts(monster)}</div></div>
        </div>
        ${extra}
      </div>`;
}

/** What the rows of the needs table rest on: picking another count or budget leaves them as they are. */
const needsBase = (data: GameData): string => JSON.stringify([state, { ...plan, casts: 0, budget: 0, mode: 0, spend: 0 }, getPrices(), data.meta.clientBuild]);
/** Which scroll goes on an item: the page's choice or the reader's. (All slot numbers come first in the form, so Tab runs through them.) */
function scrollSelect(data: GameData, k: SlotKey): string {
  const c = toCharacter(data);
  const spec = currentSpec(data);
  const rs = getRuleset(state.ruleset);
  const magic = spec.skill?.kind === "magic";
  const slot = slotName(k, c);
  const m0 = hitModel(c, toMonster(currentMonster(data)), rs, spec);
  const prices = getPrices();
  // strongest first: what one slot adds to the damage on average
  const list = (relevantScrolls(data.scrolls, c, rs, magic, plan.npc) as ScrollData[]).filter((s) => s.slot === slot && !s.destroyRate).flatMap((s) => {
    const { avg } = averagePrice(prices[String(s.id)], SOURCE_IDS);
    const m = hitModel(applyGains(c, s.gain), toMonster(currentMonster(data)), rs, spec);
    const up = m && m0 && meanHit(m0) > 0 ? (meanHit(m) / meanHit(m0) - 1) * (s.successRate / 100) : 0;
    return avg !== null ? [{ s, avg, up }] : [];
  }).sort((a, b) => b.up - a.up);
  const picked_ = plan.pick[k];
  return `<label class="field"><span class="help">${tr(`thường có ${SLOT_MAX[k]} slot`, `usually ${SLOT_MAX[k]} slots`)}</span><select data-scroll-pick="${k}" aria-label="${esc(tr(`Sớ cho ${slotLabel(k)}`, `Scroll for ${slotLabel(k)}`))}" ${plan.slots[k] && list.length ? "" : "disabled"}>
              <option value="0">${tr("Web tự chọn", "Page picks")}</option>${list.map(({ s, avg, up }) => `<option value="${s.id}" ${s.id === picked_ ? "selected" : ""}>${s.successRate}% · ${esc(gainText(s.gain))} · ${meso(avg)} · +${n2(up * 100)}% dmg/slot${s.accountShared ? " · NPC" : ""}</option>`).join("")}</select></label>`;
}

const cacheKey = (data: GameData): string => JSON.stringify([state, plan, getPrices(), data.meta.clientBuild]);

export function renderPlanner(root: HTMLElement, data: GameData, goCalc: () => void): void {
  if (!buildReady()) {
    root.innerHTML = `<div class="card"><div class="card-head"><div><h2>${tr("Kế hoạch sớ", "Scroll planner")}</h2>
      <p class="desc">${tr("Kế hoạch tính từ nhân vật của bạn, nên cần nhập nhân vật trước.", "Plans start from your character, so enter it first.")}</p></div></div>
      <div class="notice warn"><span class="ic">!</span><p>${tr("Còn thiếu", "Still missing")}: <b>${missingFields().map(esc).join(", ")}</b>. <button type="button" class="btn-link" id="to-calc">${tr("Mở tab Tính damage", "Open the Damage tab")}</button></p></div></div>`;
    root.querySelector("#to-calc")?.addEventListener("click", goCalc);
    return;
  }
  const skill = currentSkill(data);
  if (!root.querySelector("#pl-form")) {
    root.innerHTML = `<div class="layout"><aside class="card" id="pl-form"></aside><div class="stack"><div class="card" id="pl-buffs"></div><div class="stack" id="pl-results">${
      targetCard(data, `<output class="hint" style="display:block;margin-top:12px">${tr("Đang tính kế hoạch…", "Working out the plan…")}</output>`)}</div></div></div>`;
  }
  const form = $("#pl-form", root);
  form.setAttribute("aria-label", tr("Mục tiêu và slot", "Goal and slots"));
  const key = cacheKey(data);
  const auto = cache?.key === key && typeof cache.value !== "string" ? cache.value.plan.casts : null;
  paint(form, `
      <div class="form-group">
        <div class="eyebrow">${tr("Mục tiêu", "Goal")}</div>
        <div class="seg wide" role="group" aria-label="${esc(tr("Mục tiêu", "Goal"))}"><button type="button" data-mode="damage" aria-pressed="${plan.mode === "damage"}">${tr("Tăng damage", "Most damage")}</button><button type="button" data-mode="kill" aria-pressed="${plan.mode === "kill"}">${tr("Hạ trong N lần", "Kill in N casts")}</button></div>
        <label class="field"><span>${tr("Quái", "Monster")}</span><select id="pl-mob">${monsterOptions(data)}</select></label>
        <p class="hint" style="margin-top:6px">${tr("Đòn đánh", "Attack")}: <b>${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))}</b> · <button type="button" class="btn-link" id="pl-edit">${tr("đổi ở tab Tính damage", "change in the Damage tab")}</button></p>
        ${plan.mode === "kill" ? `<div class="row cols-2">
          <label class="field"><span>${tr("Hạ trong (số lần dùng)", "Kill within (casts)")}</span><input type="number" inputmode="numeric" id="pl-casts" min="1" max="9999" value="${plan.casts ?? ""}" placeholder="${esc(auto && plan.casts === null ? tr(`tự chọn: ${auto}`, `auto: ${auto}`) : tr("tự chọn", "auto"))}"></label>
        </div>
        <div class="field" style="margin-top:4px"><span id="pl-conf-l">${tr("Bao nhiêu con chết trong số lần đó", "How many should die within that")}</span>
          <div class="seg" role="group" aria-labelledby="pl-conf-l">${GOALS.map((v) => `<button type="button" data-conf="${v}" aria-pressed="${plan.conf === v}">${esc(goalLabel(v))}</button>`).join("")}</div>
        </div>` : ""}
      </div>
      <div class="form-group">
        <div class="eyebrow">${tr("Slot còn trống và sớ muốn ép", "Free slots and scrolls")}</div>
        <div class="slots">
          ${SLOT_KEYS.map((k) => `<label class="field"><span>${esc(slotLabel(k))}</span><input type="number" inputmode="numeric" min="0" max="15" data-slot="${k}" value="${plan.slots[k]}"></label>`).join("")}
          ${SLOT_KEYS.map((k) => scrollSelect(data, k)).join("")}
        </div>
        ${SLOT_KEYS.some((k) => plan.pick[k]) ? `<button type="button" class="btn-link" id="pl-unpick">${tr("Để web chọn hết", "Let the page pick everything")}</button>` : ""}
        ${!plan.slots.weapon && WEAPON_SCROLL_SLOT[toCharacter(data).weapon] ? `<p class="hint">${tr("Vũ khí còn slot thì nhập vào: sớ vũ khí thường rẻ hơn sớ găng nhiều cho mỗi điểm tấn công.", "If the weapon has slots left, enter them: weapon scrolls usually cost far less than glove scrolls per attack point.")}</p>` : ""}
        <p class="hint">${tr("Sớ trượt vẫn mất slot. Sớ Chaos (có thể nổ đồ) không được đưa vào kế hoạch.", "A failed scroll still uses the slot. Chaos scrolls (can destroy the item) are left out of plans.")}</p>
      </div>
      <div class="form-group">
        <div class="eyebrow">${tr("Ngân sách", "Budget")}</div>
        <label class="field"><span>${tr("Meso muốn tiêu tối đa", "Most meso you want to spend")}</span><input type="text" inputmode="text" autocapitalize="off" autocomplete="off" id="pl-budget" value="${plan.budget ? esc(meso(plan.budget)) : ""}" placeholder="${esc(tr("vd 5m, 500k, 1,5b", "e.g. 5m, 500k, 1.5b"))}" aria-describedby="pl-budget-read">
          <output id="pl-budget-read" class="help" for="pl-budget">${plan.budget ? `= ${n0(plan.budget)} meso` : tr("không giới hạn", "no limit")}</output></label>
        <div class="chips" style="margin-top:8px"><button type="button" class="chip" data-budget="worth" aria-pressed="${plan.spend === "worth"}" data-tip="${esc(tr("Dừng ở chỗ mà chi thêm thì mỗi +1% đắt lên nhanh", "Stops where each further +1% gets dear quickly"))}">${tr("Đáng tiền nhất", "Best value")}</button>${[1e6, 5e6, 10e6, 50e6].map((v) => `<button type="button" class="chip" data-budget="${v}" aria-pressed="${plan.spend === "most" && plan.budget === v}">${meso(v)}</button>`).join("")}<button type="button" class="chip" data-budget="0" aria-pressed="${plan.spend === "most" && !plan.budget}">${tr("Không giới hạn", "No limit")}</button></div>
        <p class="hint">${plan.spend === "worth" ? tr("Dừng ở chỗ còn đáng tiền, không dùng hết ngân sách.", "Stops where it is still worth the meso instead of using the whole budget.") : plan.budget ? tr("Lấy kế hoạch mạnh nhất trong số tiền này.", "Takes the strongest plan this buys.") : tr("Lấy kế hoạch mạnh nhất, không tính tiền.", "Takes the strongest plan, whatever it costs.")}</p>
      </div>
      <div class="form-group">
        <div class="eyebrow">NPC</div>
        <label class="check"><input type="checkbox" id="pl-npc" ${plan.npc ? "checked" : ""}> ${tr("Tôi mua được sớ Lesser ở NPC", "I can buy Lesser scrolls from NPCs")}</label>
        <p class="hint">${tr("Flint (Henesys) và Ben (Kerning) bán bản không giao dịch được của sớ Lesser găng, áo overall, bông tai crit dmg, cần đủ hạng công dân. Giá mặc định 40k–100k (nguồn lệch nhau), sửa ở bảng giá.", "Flint (Henesys) and Ben (Kerning) sell untradeable copies of the Lesser glove, overall and earring crit-damage scrolls to players with enough citizenship rank. Default 40k–100k (sources disagree); edit in the price table.")}</p>
      </div>
`);

  const buffs = $("#pl-buffs", root);
  paint(buffs, buffsCard(data));
  wireBuffs(buffs, data);
  on(buffs.querySelector("#pl-buffs-off"), "click", () => setState({ buffs: {}, items: [] }));

  // ---- inputs
  on($("#pl-mob", form), "change", (e) => setState({ monsterId: Number((e.target as HTMLSelectElement).value) }));
  on($("#pl-edit", form), "click", goCalc);
  on(form.querySelector("#pl-casts"), "change", (e) => {
    const inp = e.target as HTMLInputElement;
    const v = inp.value === "" ? null : Math.min(9999, Math.max(1, Math.floor(Number(inp.value) || 1)));
    inp.value = v === null ? "" : String(v);
    setPlan({ casts: v });
  });
  form.querySelectorAll<HTMLButtonElement>("[data-conf]").forEach((b) => on(b, "click", () => setPlan({ conf: Number(b.dataset.conf) })));
  form.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => on(b, "click", () => setPlan({ mode: b.dataset.mode as PlanState["mode"] })));
  on(form.querySelector("#pl-unpick"), "click", () => setPlan({ pick: {} }));
  form.querySelectorAll<HTMLSelectElement>("[data-scroll-pick]").forEach((el) => on(el, "change", () => {
    const pick = { ...plan.pick };
    const k = el.dataset.scrollPick as SlotKey;
    if (Number(el.value)) pick[k] = Number(el.value); else delete pick[k];
    setPlan({ pick });
  }));
  form.querySelectorAll<HTMLInputElement>("[data-slot]").forEach((inp) => on(inp, "change", () => {
    const v = clampSlots(inp.value);
    inp.value = String(v);
    setPlan({ slots: { ...plan.slots, [inp.dataset.slot as SlotKey]: v } });
  }));
  const budgetInput = $("#pl-budget", form) as HTMLInputElement;
  on(budgetInput, "input", () => {
    const v = parseMeso(budgetInput.value);
    $("#pl-budget-read", form).textContent = budgetInput.value.trim() === "" ? tr("không giới hạn", "no limit")
      : v === null ? tr("chưa hiểu số này, gõ dạng 5m hoặc 500k", "cannot read this number, type it like 5m or 500k") : `= ${n0(v)} meso`;
  });
  on(budgetInput, "change", () => {
    if (budgetInput.value.trim() === "") { setPlan({ budget: null }); return; }
    const v = parseMeso(budgetInput.value);
    if (v !== null) setPlan({ budget: v > 0 ? v : null, spend: "most" });
  });
  on($("#pl-npc", form), "change", (e) => setPlan({ npc: (e.target as HTMLInputElement).checked }));
  form.querySelectorAll<HTMLButtonElement>("[data-budget]").forEach((b) => on(b, "click", () => {
    if (b.dataset.budget === "worth") { setPlan({ budget: null, spend: "worth" }); return; }
    const v = Number(b.dataset.budget);
    setPlan({ budget: v > 0 ? v : null, spend: "most" });
  }));

  // ---- results: cached per input, else asked for. Until the answer comes the
  // previous results stay on screen, dimmed.
  const out = $("#pl-results", root);
  if (cache?.key === key) {
    draw(out, data, cache.value);
    // Second question, once the plan is on screen: what would each number of casts take?
    if (typeof cache.value !== "string" && needs?.key !== key && needsAsked !== key) {
      const q = question(data);
      if (typeof q === "string") return;
      needsAsked = key;
      const base = needsBase(data);
      q.needs.input = { ...q.needs.input, casts: cache.value.plan.casts };
      ask(state.ruleset, { type: "needs", job: q.needs }, (r) => {
        needs = { key, base, value: r instanceof Error ? null : r as NeedReport | null };
        if (needsAsked === key) needsAsked = "";
        if (key === cacheKey(data)) rerenderSoon(() => { if (root.querySelector("#pl-form")) renderPlanner(root, data, goCalc); });
      });
    }
    return;
  }
  out.setAttribute("aria-busy", "true");
  if (asked === key) return;
  asked = key;
  const settle = (value: Computed | string) => {
    cache = { key, value };
    if (asked === key) asked = "";
    // The form shows the automatic number of casts, so repaint the whole tab.
    if (root.querySelector("#pl-form") && key === cacheKey(data)) rerenderSoon(() => { if (root.querySelector("#pl-form")) renderPlanner(root, data, goCalc); });
  };
  const failed = (e: unknown) => {
    console.error(e);
    settle(tr("Không tính được kế hoạch cho mục tiêu này.", "Could not work out a plan for this target."));
  };
  try {
    const q = question(data);
    if (typeof q === "string") { settle(q); return; }
    ask(state.ruleset, { type: "plan", job: q.job }, (r) => {
      if (r instanceof Error || !r) failed(r);
      else settle({ ...(r as PlanReport), ...q.rest });
    });
  } catch (e) { failed(e); }
}

function draw(out: HTMLElement, data: GameData, v: Computed | string): void {
  out.removeAttribute("aria-busy");
  if (typeof v === "string") setTrackNote(null);
  if (typeof v === "string") paint(out, targetCard(data, `<div class="notice warn" style="margin-top:12px"><span class="ic">!</span><p>${esc(v)}</p></div>`));
  else renderResults(out, data, v);
}

function renderResults(out: HTMLElement, data: GameData, v: Computed): void {
  const { plan: p } = v;
  const key = cacheKey(data);
  const index = picked?.key === key && p.levels[picked.index] ? picked.index : p.best;
  const level = p.levels[index];
  const axis = p.axis === "incMAD" ? "M.ATK" : "W.ATK";
  setTrackNote(!level ? null : p.damage
    ? tr(`Ép xong: damage ${up(p, level.chance)} · ${meso(level.cost.mean)}`, `Scrolled: damage ${up(p, level.chance)} · ${meso(level.cost.mean)}`)
    : p.now < plan.conf
      ? tr(`Ép xong, hạ trong ${castWord(p.casts)}: ${prob(p.now)} → ${prob(level.chance)} · ${meso(level.cost.mean)}`, `Scrolled, within ${castWord(p.casts)}: ${prob(p.now)} → ${prob(level.chance)} · ${meso(level.cost.mean)}`)
      : null);
  paint(out, targetCard(data, kpis(v, level) + status(v))
    + needsCard(data, v, key)
    + (level ? planCard(v, level) : "")
    + levelsCard(v, index)
    + pricesCard(v, axis)
    + notesCard(v, axis));
  wire(out, key);
}

/** "+4.2%" for a level of a damage plan. */
const up = (p: ScrollPlan, x: number): string => (p.damage ? pct((x * p.damage.span * 100) / p.damage.now, 1) : "");
const hitOf = (p: ScrollPlan, x: number): string => (p.damage ? n0(p.damage.now + x * p.damage.span) : "");

/** Now → after scrolling → what it costs. */
function kpis(v: Computed, level: PlanLevel | undefined): string {
  const { plan: p } = v;
  const cost = level ? `<div class="kpi accent"><span class="label">${tr("Tốn", "Cost")}</span><span class="value">${meso(level.cost.mean)}<small>meso</small></span><span class="sub">${level.cost.max - level.cost.mean < level.cost.mean * 0.01 ? tr("giá cố định", "fixed cost") : tr(`trung bình · 9/10 lần ≤ ${meso(level.cost.p90)}`, `on average · 9 in 10 times ≤ ${meso(level.cost.p90)}`)}</span></div>` : "";
  if (p.damage) {
    const row = v.rows.find((r) => r.casts === p.casts);
    const after = level && row ? row.after[p.levels.indexOf(level)] : undefined;
    return `
      <div class="kpis" style="margin-top:16px">
        <div class="kpi"><span class="label">${tr("Damage TB mỗi hit", "Avg damage per hit")}</span><span class="value">${hitOf(p, 0)}</span><span class="sub">${row ? tr(`hạ trong ${castWord(p.casts)}: ${prob(row.now)}`, `within ${castWord(p.casts)}: ${prob(row.now)}`) : ""}</span></div>
        ${level ? `<div class="kpi accent"><span class="label">${tr("Sau khi ép", "After scrolling")}</span><span class="value">${hitOf(p, level.chance)}<small>${up(p, level.chance)}</small></span><span class="sub">${level.high - level.low < 0.002 ? tr("chắc chắn: chỉ dùng sớ 100%", "guaranteed: only 100% scrolls") : tr(`xui ${up(p, level.low)} · hên ${up(p, level.high)}`, `unlucky ${up(p, level.low)} · lucky ${up(p, level.high)}`)}${after !== undefined ? ` · ${tr(`hạ trong ${castWord(p.casts)}: ${prob(after)}`, `within ${castWord(p.casts)}: ${prob(after)}`)}` : ""}</span></div>${cost}` : ""}
      </div>`;
  }
  const sure = level && level.high - level.low < 0.005;
  const within = tr(`số con chết trong ≤ ${p.casts} lần dùng`, `of kills take ≤ ${castWord(p.casts)}`);
  return `
      <div class="kpis" style="margin-top:16px">
        <div class="kpi"><span class="label">${tr("Bây giờ", "Now")}</span><span class="value">${prob(p.now)}</span><span class="sub">${within}</span></div>
        ${level ? `<div class="kpi accent"><span class="label">${tr("Sau khi ép", "After scrolling")}</span><span class="value">${prob(level.chance)}</span><span class="sub">${sure ? tr("chắc chắn: chỉ dùng sớ 100%", "guaranteed: only 100% scrolls") : tr(`xui (1/10): ${prob(level.low)} · hên (1/10): ${prob(level.high)}`, `unlucky (1 in 10): ${prob(level.low)} · lucky (1 in 10): ${prob(level.high)}`)}</span></div>${cost}` : ""}
      </div>`;
}

/** Can the goal be reached, what stands in the way, and which nearby goals can. */
function status(v: Computed): string {
  const { plan: p } = v;
  if (p.damage || plan.mode === "damage") return damageStatus(v);
  const goal = tr(`${goalLabel(plan.conf).toLowerCase()} chết trong ${castWord(p.casts)}`, `${goalLabel(plan.conf).toLowerCase()} dead within ${castWord(p.casts)}`);
  const best = p.levels[p.best];
  const reach = p.levels[p.goalAt];
  const top = p.levels.at(-1);
  const box = (kind: "good" | "warn", title: string, text: string, chips = "") => `<div class="notice ${kind}" id="pl-status" role="status" style="margin-top:14px"><span class="ic">${kind === "good" ? "✓" : "!"}</span><div><p><b>${title}</b>${text ? ` ${text}` : ""}</p>${chips}</div></div>`;
  if (p.now >= plan.conf - 5e-4) {
    const next = p.casts > 1 ? [{ casts: p.casts - 1, conf: plan.conf }] : [];
    if (plan.conf < 0.99) next.push({ casts: p.casts, conf: GOALS.find((g) => g > plan.conf)! });
    return box("good", tr("Đã đạt mốc này rồi.", "You are already there."), tr(`Bây giờ ${prob(p.now)} số con chết trong ${castWord(p.casts)}.`, `${prob(p.now)} of kills take ${castWord(p.casts)} or fewer now.`), chipRow(tr("Thử mốc khó hơn", "Try a harder goal"), next));
  }
  if (!v.slots) return box("warn", tr("Bạn chưa nhập slot trống nào.", "No free slots entered."), tr("Nhập số slot còn lại của từng món ở phần “Slot nâng còn trống”.", "Type how many slots each item has left under “Upgrade slots left”."));
  if (!v.priced) return box("warn", tr("Chưa sớ nào có giá.", "No scroll has a price."), `<a href="#prices" class="btn-link" data-goto="prices">${tr("Nhập giá ở bảng dưới", "Add prices in the table below")}</a>`);
  if (best && reach && !p.capped) {
    return box("good", tr("Tới được mốc:", "Goal within reach:"), tr(`${goal}, tốn khoảng ${meso(reach.cost.mean)} meso.`, `${goal}, for about ${meso(reach.cost.mean)} meso.`));
  }
  if (p.capped) {
    const cheapest = p.levels[0];
    const need = reach ? tr(`Để ${goal} cần khoảng ${meso(reach.cost.mean)}.`, `To have ${goal} takes about ${meso(reach.cost.mean)}.`) : tr("Thêm meso cũng chưa tới mốc, nhưng vẫn đánh nhanh hơn.", "More meso would not reach the goal either, but would still kill faster.");
    return best
      ? box("warn", tr(`Ngân sách ${meso(plan.budget!)} chưa đủ tới mốc.`, `A ${meso(plan.budget!)} budget does not reach the goal.`), `${need} ${tr("Kế hoạch dưới là cách tốt nhất trong số tiền này.", "The plan below is the best this budget buys.")}`, (reach ? "" : nearby(v)) + toDamage())
      : box("warn", tr(`Ngân sách ${meso(plan.budget!)} chưa mua được gì đáng kể.`, `A ${meso(plan.budget!)} budget buys nothing that matters here.`), `${cheapest ? tr(`Bước rẻ nhất trong bảng dưới tốn khoảng ${meso(cheapest.cost.mean)}.`, `The cheapest step in the table below costs about ${meso(cheapest.cost.mean)}.`) : ""} ${need}`);
  }
  const why = top && p.ceiling >= plan.conf
    ? tr(`Ép tốt nhất có thể thì trung bình cũng chỉ ${prob(top.chance)}; chỉ tới mốc khi sớ 10% trúng liên tục.`, `The best plan averages ${prob(top.chance)}; only a long streak of lucky 10% scrolls would get there.`)
    : tr(`Kể cả mọi sớ đều trúng, tỉ lệ cũng chỉ ${prob(p.ceiling)}. Thêm meso không giúp được, cần thêm slot, vũ khí mới hoặc level.`, `Even if every scroll worked it would be ${prob(p.ceiling)}. More meso does not help; more slots, a new weapon or levels would.`);
  return box("warn", tr(`Chỉ ép sớ thì chưa tới mốc “${goal}”.`, `Scrolls alone do not reach “${goal}”.`), `${why}${best ? ` ${plan.spend === "worth" ? tr("Kế hoạch dưới dừng ở chỗ còn đáng tiền.", "The plan below stops where it is still worth the meso.") : tr("Kế hoạch dưới đưa tỉ lệ này lên cao nhất có thể.", "The plan below takes the share as high as it goes.")}` : ""}`, nearby(v) + toDamage());
}

/** A goal that depends on crits alone can skip the strongest scrolls, so offer the other goal. */
const toDamage = () => `<p class="small" style="margin-top:8px">${tr("Muốn mạnh lên nói chung, không chỉ cho mốc này?", "Want to get stronger in general, not just for this goal?")} <button type="button" class="btn-link" id="to-damage">${tr("Chuyển sang mục tiêu Tăng damage", "Switch to most damage")}</button></p>`;

/** What decided the plan shown, in one sentence. */
function damageStatus(v: Computed): string {
  const { plan: p } = v;
  const box = (kind: "good" | "warn", text: string) => `<div class="notice ${kind}" id="pl-status" role="status" style="margin-top:14px"><span class="ic">${kind === "good" ? "✓" : "!"}</span><p>${text}</p></div>`;
  if (!v.slots) return box("warn", tr("<b>Bạn chưa nhập slot trống nào.</b> Nhập số slot còn lại của từng món.", "<b>No free slots entered.</b> Type how many slots each item has left."));
  if (!v.priced) return box("warn", `<b>${tr("Chưa sớ nào có giá.", "No scroll has a price.")}</b> <a href="#prices" class="btn-link" data-goto="prices">${tr("Nhập giá ở bảng dưới", "Add prices in the table below")}</a>`);
  const best = p.levels[p.best];
  if (!best) return box("warn", tr(`Ngân sách ${meso(plan.budget ?? 0)} chưa mua được sớ nào đáng kể.`, `A ${meso(plan.budget ?? 0)} budget buys no scroll that matters.`));
  const gain = `<b>${tr(`damage ${up(p, best.chance)}`, `${up(p, best.chance)} damage`)}</b>`;
  if (plan.spend === "worth") return box("good", tr(`Chỗ đáng tiền nhất: ${gain} với khoảng ${meso(best.cost.mean)}. Chi thêm thì mỗi +1% đắt lên nhanh.`, `Best value: ${gain} for about ${meso(best.cost.mean)}. Past that each +1% gets dear quickly.`));
  return box("good", p.capped
    ? tr(`Mạnh nhất trong ${meso(plan.budget!)}: ${gain}.`, `The strongest ${meso(plan.budget!)} buys: ${gain}.`)
    : tr(`Mạnh nhất mà số slot này làm được: ${gain}, khoảng ${meso(best.cost.mean)}.`, `The strongest these slots allow: ${gain}, for about ${meso(best.cost.mean)}.`));
}

type Goal = { casts: number; conf: number };
const chipRow = (label: string, goals: Goal[]) => (goals.length ? `<div class="chips" style="margin-top:8px"><span class="small">${label}:</span>${goals.map((g) => `<button type="button" class="chip" data-goal="${g.casts}:${g.conf}">${esc(`${castWord(g.casts)} · ${goalLabel(g.conf).toLowerCase()}`)}</button>`).join("")}</div>` : "");

/** Goals next to the chosen one that scrolling can reach (and that are not reached yet). */
function nearby(v: Computed): string {
  const top = v.plan.levels.length - 1;
  if (top < 0) return "";
  const out: Goal[] = [];
  const here_ = v.rows.find((r) => r.casts === v.plan.casts);
  const easier = GOALS.filter((g) => g < plan.conf).reverse().find((g) => here_ && here_.now < g && here_.after[top]! >= g);
  if (easier) out.push({ casts: v.plan.casts, conf: easier });
  for (const conf of GOALS.filter((g) => g >= Math.min(0.9, plan.conf))) {
    const row = v.rows.find((r) => r.casts > v.plan.casts && r.now < conf && r.after[top]! >= conf);
    if (row) out.push({ casts: row.casts, conf });
  }
  return chipRow(tr("Mốc gần nhất tới được", "Nearest goals within reach"), out.slice(0, 3));
}

/** What to scroll, in which order, and what to buy. */
function planCard(v: Computed, level: PlanLevel): string {
  const byId = new Map(v.scrolls.map((s) => [s.id, s]));
  const steps = level.order.map((k) => ({ k: k as SlotKey, list: level.usage.filter((u) => u.item === k && u.mean >= 0.05).sort((a, b) => b.mean - a.mean) })).filter((x) => x.list.length);
  const shop = new Map<number, { id: number; name: string; price: number; p: number; mean: number; p90: number }>();
  for (const u of level.usage) {
    if (u.mean < 0.05 && u.p90 < 1) continue;
    const e = shop.get(u.id);
    if (e) { e.mean += u.mean; e.p90 += u.p90; } else shop.set(u.id, { ...u });
  }
  const sure = level.usage.every((u) => u.p >= 1);
  return `
      <div class="card" id="plan">
        <div class="card-head"><div><h2>${tr("Kế hoạch", "Plan")}</h2>
          <p class="desc">${sure
            ? tr("Toàn sớ 100% nên chắc chắn ra kết quả này; ép món nào trước cũng được.", "Only 100% scrolls, so the result is certain; the order does not matter.")
            : tr("Ép từ trên xuống. Số lượng là trung bình, vì có sớ trúng sớ trượt.", "Work from top to bottom. Amounts are averages, because some scrolls fail.")}</p></div></div>
        <ol class="steps">${steps.map(({ k, list }) => `<li><div><div class="what">${esc(slotLabel(k))} <span class="muted small">· ${tr(`${plan.slots[k]} slot`, `${plan.slots[k]} slot${plan.slots[k] === 1 ? "" : "s"}`)}</span></div>
          <div class="how">${list.map((u) => {
            const s = byId.get(u.id);
            return `<span>${s ? iconOf(withTwinIcon(s, v.scrolls), 20, "inline") : ""}${scrollName(u.name)}${s?.accountShared ? ` <span class="tag brand">NPC</span>` : ""} <span class="tag">${Math.round(u.p * 100)}%</span> × <b class="tnum">${n1(u.mean)}</b></span>`;
          }).join("")}</div></div></li>`).join("")}</ol>
        <h3>${tr("Danh sách mua", "Shopping list")}</h3>
        <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Danh sách mua", "Shopping list"))}"><table class="dt sticky-first" id="shop">
          <thead><tr><th scope="col">${tr("Sớ", "Scroll")}</th><th scope="col" class="num">${tr("Nên mua", "Buy")}</th><th scope="col" class="num">${tr("Giá", "Price")}</th><th scope="col" class="num">${tr("Dùng TB", "Avg used")}</th><th scope="col" class="num">${tr("Tỉ lệ", "Success")}</th></tr></thead>
          <tbody>${[...shop.values()].map((u) => {
            const s = byId.get(u.id);
            return `<tr><td class="name"><span class="namecell">${s ? iconOf(withTwinIcon(s, v.scrolls), 24) : ""}${scrollName(u.name)}${s?.accountShared ? ` <span class="tag brand">NPC</span>` : ""}</span></td><td class="num"><b>${Math.max(1, u.p90)}</b></td><td class="num">${meso(u.price)}</td><td class="num">${n1(u.mean)}</td><td class="num">${Math.round(u.p * 100)}%</td></tr>`;
          }).join("")}</tbody>
          <caption>${sure ? tr(`Tổng: ${meso(level.cost.mean)} meso.`, `Total: ${meso(level.cost.mean)} meso.`) : tr(`Cả kế hoạch: trung bình ${meso(level.cost.mean)}, 9/10 lần không quá ${meso(level.cost.p90)}. “Nên mua” đủ cho 9/10 lần; mua dần theo kết quả thì đỡ dư.`, `Whole plan: ${meso(level.cost.mean)} on average, no more than ${meso(level.cost.p90)} 9 times in 10. “Buy” covers 9 runs in 10; buying as you go leaves less over.`)}</caption>
        </table></div>
        <p class="hint" style="margin-top:12px">${tr("Trung bình cộng", "Adds on average")}: <b>${esc(gainText(Object.fromEntries(Object.entries(level.gains).filter(([, x]) => x >= 0.05))))}</b></p>
        ${missingNotice(v)}
      </div>`;
}

/** What more (or less) meso buys: one row per level, the recommended one marked. */
function levelsCard(v: Computed, index: number): string {
  const { plan: p } = v;
  if (!p.levels.length) return "";
  const share = (x: number) => (p.damage ? `<span class="cellbar"><span class="meter" aria-hidden="true"><i style="width:${(x * 100).toFixed(1)}%"></i></span><b class="tnum">${up(p, x)}</b></span>` : cell(x || p.now));
  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Chi thêm được gì?", "What does more meso buy?")}</h2>
        <p class="desc">${p.damage ? tr("Damage mỗi hit tăng bao nhiêu sau khi ép, theo số meso bỏ ra. Bấm một dòng để xem kế hoạch của dòng đó.", "How much damage per hit rises after scrolling, by meso spent. Click a row to see its plan.") : tr(`Tỉ lệ quái chết trong ${castWord(p.casts)} sau khi ép, theo số meso bỏ ra. Bấm một dòng để xem kế hoạch của dòng đó.`, `Share of kills within ${castWord(p.casts)} after scrolling, by meso spent. Click a row to see its plan.`)}</p></div></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Chi thêm được gì?", "What does more meso buy?"))}"><table class="dt clickable" id="levels">
        <thead><tr><th scope="col">Meso</th><th scope="col">${tr("Sau khi ép", "After")}</th><th scope="col" class="num">${tr("Mỗi +1%", "Per +1%")}</th></tr></thead>
        <tbody><tr class="static"><th scope="row">0 <span class="muted small">${tr("bây giờ", "now")}</span></th><td>${share(0)}</td><td class="num">–</td></tr>${p.levels.map((l, i) => {
          const before = p.levels[i - 1];
          const more = (l.chance - (before?.chance ?? p.now)) * 100 * (p.damage ? p.damage.span / p.damage.now : 1);
          const per = more > 1e-3 ? (l.cost.mean - (before?.cost.mean ?? 0)) / more : null;
          const tags = [
            i === p.goalAt ? tr("tới mốc", "reaches the goal") : i === p.best && p.capped ? tr("trong ngân sách", "within budget") : "",
            i === p.worth && i !== p.goalAt ? tr("đáng tiền nhất", "best value") : "",
            i === p.levels.length - 1 && i !== p.goalAt && i !== p.worth && !p.capped ? tr("mạnh nhất", "strongest") : "",
          ].filter(Boolean).map((x) => ` <span class="tag ${i === p.best ? "brand" : ""}">${x}</span>`).join("");
          return `<tr data-level="${i}" class="${i === index ? "sel" : ""}" tabindex="0" ${i === index ? 'aria-current="true"' : ""}><th scope="row">${meso(l.cost.mean)}${tags}</th><td>${share(l.chance)}</td><td class="num">${per !== null ? meso(per) : "–"}</td></tr>`;
        }).join("")}</tbody>
      </table></div>
    </div>`;
}

const cell = (p: number) => `<span class="cellbar"><span class="meter" aria-hidden="true"><i style="width:${(p * 100).toFixed(1)}%"></i></span><b class="tnum">${prob(p)}</b></span>`;

let oneShots: { key: string; html: string } | null = null;
/** The toughest ordinary monster that dies to a single cast today. */
function oneShotLine(data: GameData): string {
  const key = JSON.stringify(state);
  if (oneShots?.key === key) return oneShots.html;
  const rs = getRuleset(state.ruleset);
  const c = toCharacter(data);
  const spec = currentSpec(data);
  const special = specialMonsterIds(data.monsters);
  const best = data.monsters.filter((m) => m.hp > 0 && m.exp > 0 && !m.isBoss && !special.has(m.id)).sort((a, b) => b.level - a.level || b.hp - a.hp)
    .find((m) => { const x = hitModel(c, toMonster(m), rs, spec); return !!x && killChance(x, m.hp, 1) >= 0.9; });
  const html = best
    ? tr(`Hiện bạn đánh 1 lần là chết tới <b>${esc(best.name)}</b> (lv ${best.level}, HP ${n0(best.hp)}).`, `Today one cast kills up to <b>${esc(best.name)}</b> (lv ${best.level}, HP ${n0(best.hp)}).`)
    : tr("Hiện chưa có quái nào bạn đánh 1 lần là chết.", "No monster dies to a single cast yet.");
  oneShots = { key, html };
  return html;
}

/** "To kill within N casts you need…": one short line per count, details for the chosen one only. */
function needsCard(data: GameData, v: Computed, key: string): string {
  const c = toCharacter(data);
  const magic = currentSpec(data).skill?.kind === "magic";
  const main = magic ? "INT" : mainStat(currentJob());
  const axis = magic ? "M.ATK" : "W.ATK";
  const rs = getRuleset(state.ruleset);
  const range = magic ? null : displayAttackRange(c, rs);
  const you = [`Lv <b>${c.level}</b>`, `${main} <b>${n0(c.stats[main])}</b>`, `${axis} <b>${n0(magic ? c.totalMatk : c.totalWatk)}</b>`, range ? `ATTACK <b>${n0(range.min)}–${n0(range.max)}</b>` : ""].filter(Boolean).map((x) => `<span>${x}</span>`).join("");
  const r = needs && (needs.key === key || needs.base === needsBase(data)) ? needs.value : undefined; // old rows stay up while the new count is worked out
  const head = `<div class="card" id="needs"><div class="card-head"><div><h2>${tr("Muốn hạ nhanh hơn thì cần gì?", "What would a faster kill take?")}</h2>
      <p class="desc">${tr(`Để ${goalLabel(plan.conf).toLowerCase()} ${esc(currentMonster(data).name)} chết trong N lần. Bấm một dòng để xem cách làm và lên kế hoạch cho mốc đó.`, `For ${goalLabel(plan.conf).toLowerCase()} ${esc(currentMonster(data).name)} to die within N casts. Click a row for the ways there and a plan for it.`)}</p></div></div>
      <div class="facts you">${you}</div>`;
  if (r === undefined) return `${head}<output class="hint" style="display:block;margin-top:12px">${tr("Đang tính…", "Working it out…")}</output></div>`;
  if (!r) return `${head}</div>`;
  const row = r.rows.find((x) => x.casts === v.plan.casts);
  const done = (x: { atk: number | null }) => x.atk === 0;
  const body = r.rows.map((x) => `<tr data-casts="${x.casts}" class="${x === row ? "sel" : ""}" tabindex="0"><th scope="row">${castWord(x.casts)}</th>
      <td class="num">${prob(x.now)}</td>
      <td class="num">${done(x) ? `<span class="tag good">${tr("đạt rồi", "done")}</span>` : x.atk === null ? "–" : `<b>+${n0(x.atk)}</b>`}</td>
      <td class="num">${done(x) ? "0" : x.cost === null ? `<span class="muted">${tr("không tới", "can't")}</span>` : `<b>${meso(x.cost)}</b>`}</td></tr>`).join("");
  let detail = "";
  if (row && !done(row)) {
    const way = (big: string, unit: string) => `<div class="way"><b>${big}</b><span>${unit}</span></div>`;
    const ways = [
      row.atk !== null ? way(`+${n0(row.atk)}`, axis) : "",
      row.stat !== null ? way(`+${n0(row.stat)}`, main) : "",
      row.levels !== null ? way(`Lv ${c.level + row.levels}`, tr(`thêm ${row.levels} level`, `${row.levels} more level${row.levels === 1 ? "" : "s"}`)) : "",
    ].filter(Boolean).join(`<span class="or">${tr("hoặc", "or")}</span>`);
    const line = (label: string, x: Pick<NeedRow, "cost" | "top" | "luck">) => `<li>${label}: ${x.cost !== null ? `<b>${tr(`khoảng ${meso(x.cost)}`, `about ${meso(x.cost)}`)}</b>` : x.luck ? tr(`không tới, sớ nào cũng ăn thì được ${prob(x.top)}`, `not enough, ${prob(x.top)} even if every scroll works`) : tr(`không tới, trung bình được ${prob(x.top)}`, `not enough, ${prob(x.top)} on average`)}</li>`;
    detail = `<div class="ways-box"><p><b>${tr(`Để hạ trong ${castWord(row.casts)}`, `To kill within ${castWord(row.casts)}`)}</b>${ways ? tr(", chỉ cần một trong các cách:", ", any one of these is enough:") : ""}</p>
      ${ways ? `<div class="ways">${ways}</div>` : ""}
      <ul class="small">${v.slots ? line(tr("Ép sớ vào slot bạn nhập", "Scrolls in the slots you entered"), row) : ""}${r.fresh?.casts === row.casts ? line(tr("Giả sử đồ còn trống hết slot", "If every slot were still free"), r.fresh) : ""}</ul></div>`;
  }
  return `${head}
      <div class="table-wrap" style="margin-top:12px"><table class="dt clickable snug" id="ladder">
        <thead><tr><th scope="col">${tr("Hạ trong", "Within")}</th><th scope="col" class="num">${tr("Bây giờ", "Now")}</th><th scope="col" class="num">${tr(`Thêm ${axis}`, `More ${axis}`)}</th><th scope="col" class="num">${tr("Tiền sớ", "Scroll cost")}</th></tr></thead>
        <tbody>${body}</tbody></table></div>
      ${detail}
      <p class="hint" style="margin-top:10px">${oneShotLine(data)}</p>
    </div>`;
}

/** Party buffs and potions, switchable right here, with what the ones that are on change. */
function buffsCard(data: GameData): string {
  const magic = currentSpec(data).skill?.kind === "magic";
  const rs = getRuleset(state.ruleset);
  const monster = toMonster(currentMonster(data));
  const spec = currentSpec(data);
  const hp = Math.max(1, monster.hp);
  const at = (buffsOn: boolean) => {
    const c = toCharacter(data, buffsOn);
    const m = hitModel(c, monster, rs, spec);
    const r = computeAttack(c, monster, rs, spec);
    return m && r.ok ? { m, dmg: r.main.perHit.expected, c90: castsAtConfidence(m, hp, 0.9) } : null;
  };
  const off = at(false);
  const on = at(true);
  const { html } = buffControls(data, magic);
  const names = [
    ...buffSkillDefs(data.skills, currentJob().line).filter((d) => state.buffs?.[d.key]).map((d) => `${d.skill.name} lv ${state.buffs[d.key]}`),
    ...data.buffItems.filter((x) => state.items?.includes(x.id)).map((x) => x.name),
  ];
  let effect = "";
  if (off && on) {
    const n = plan.casts ?? (Number.isFinite(off.c90) ? autoCasts(off.c90) : 1);
    const casts = (x: number) => (Number.isFinite(x) ? castWord(x) : tr("không trúng", "no hits"));
    const cell = (label: string, a: string, b: string) => `<div><span>${label}</span><b>${names.length && a !== b ? `<i>${a}</i> → ${b}` : b}</b></div>`;
    effect = `<div class="buff-now" aria-live="polite">${cell(tr("Damage TB mỗi hit", "Avg damage per hit"), n0(off.dmg), n0(on.dmg))}${cell(tr("Hạ 9/10 con", "Kills 9 in 10"), casts(off.c90), casts(on.c90))}${cell(tr(`Hạ trong ${castWord(n)}`, `Within ${castWord(n)}`), prob(killChance(off.m, hp, n)), prob(killChance(on.m, hp, n)))}</div>`;
  }
  return `
      <div class="card-head"><div><h2>${tr("Buff và thuốc", "Buffs and potions")} ${buffTag(data, magic)}</h2>
        <p class="desc">${names.length ? `${tr("Đang bật", "On")}: <b>${names.map(esc).join(", ")}</b>.` : tr("Chưa bật gì. Bấm để bật, mọi số bên dưới tính lại theo.", "Nothing on. Tap to switch on; every number below follows.")}</p></div>
        ${names.length ? `<div class="actions"><button type="button" class="btn small" id="pl-buffs-off">${tr("Tắt hết", "All off")}</button></div>` : ""}</div>
      ${effect}${html}
      <p class="hint">${tr("Thuốc chỉ 1 loại có hiệu lực, chọn loại khác sẽ thay loại cũ. Dùng chung với tab Tính damage.", "Only one potion works at a time; another one replaces it. Shared with the Damage tab.")}</p>`;
}

/** NPC copies of a scroll may lack a local icon: borrow the tradeable twin's. */
function withTwinIcon(s: ScrollData, all: ScrollData[]): ScrollData {
  if (s.img || !s.accountShared) return s;
  const twin = all.find((x) => !x.accountShared && x.name === s.name && x.img);
  return twin ? { ...s, img: twin.img } : s;
}

function missingNotice(v: Computed): string {
  if (!v.missingPrice.length) return "";
  return `<div class="notice" style="margin-top:12px"><span class="ic">i</span><div>
    <p>${tr(`${v.missingPrice.length} sớ chưa có giá nên chưa được xét.`, `${v.missingPrice.length} scrolls have no price yet, so they were not considered.`)} <a href="#prices" class="btn-link" data-goto="prices">${tr("Nhập giá", "Add prices")}</a></p>
    <details style="margin-top:4px"><summary class="small">${tr("Xem danh sách", "Show the list")}</summary><p class="small muted" style="margin-top:4px">${v.missingPrice.map(esc).join(", ")}</p></details>
  </div></div>`;
}

function marketCell(s: ScrollData, entry: Record<string, unknown>): string {
  const m = marketItem(s.id);
  const mk = getMarket();
  const v = entry[MARKET_ID];
  const input = `<input class="price" type="number" min="0" step="1000" inputmode="numeric" aria-label="${esc(`${s.name} · ${MARKET_SOURCE.name}`)}" data-scroll="${s.id}" data-src="${MARKET_ID}" value="${typeof v === "number" ? v : ""}">`;
  if (!m || !mk) return `<td class="num">${input}</td>`;
  const low = m.sold < mk.lowDataBelow;
  const trend = weekTrend(m);
  const edited = typeof v === "number" && v !== m.p;
  const tip = [
    tr(`Median giá bán gần đây: ${meso(m.p)}`, `Median of recent sales: ${meso(m.p)}`),
    m.p25 !== null && m.p75 !== null ? tr(`Nửa giữa các lượt bán: ${meso(m.p25)}–${meso(m.p75)}`, `Middle half of sales: ${meso(m.p25)}–${meso(m.p75)}`) : "",
    tr(`${n0(m.sold)} lượt bán từ ngày mở · ${n0(m.sellers)} người bán · ${n0(m.asks)} tin đang rao`, `${n0(m.sold)} sales since launch · ${n0(m.sellers)} sellers · ${n0(m.asks)} listings now`),
    m.last ? tr(`Bán gần nhất ${shortDate(m.last)}`, `Last sale ${shortDate(m.last)}`) : "",
    m.wk ? tr(`Tuần trước: ${meso(m.wk)}`, `Week before: ${meso(m.wk)}`) : "",
    edited ? tr("Bạn đã sửa giá này; giá chợ là", "You edited this price; the market says") + ` ${meso(m.p)}` : "",
  ].filter(Boolean).join(" · ");
  const trendTxt = trend !== null && Math.abs(trend) >= 1 ? ` · <span class="${trend > 0 ? "up" : "down"}">${trend > 0 ? "▲" : "▼"}${n0(Math.abs(trend))}%</span>` : "";
  return `<td class="num mkt" data-tip="${esc(tip)}" tabindex="0">${input}
    <span class="sub">${low ? `<span class="tag warn">${tr("ít dữ liệu", "few sales")}</span>` : `${compact(m.sold)} ${tr("bán", "sold")}${trendTxt}`}</span></td>`;
}

function manualCell(s: ScrollData, entry: Record<string, unknown>, src: string): string {
  const v = entry[src];
  const old = staleValue(entry as never, src);
  const label = esc(`${s.name} · ${src}`);
  if (typeof v !== "number" && old !== null) {
    const date = sourceDate(entry as never, src) ?? "?";
    const tip = tr(`Giá nhập tay ${meso(old)} ngày ${date}, cũ hơn ${STALE_DAYS} ngày so với giá tự động nên không tính. Gõ lại để dùng.`, `Hand-typed ${meso(old)} on ${date}, more than ${STALE_DAYS} days older than the automatic price, so it is not counted. Type it again to use it.`);
    return `<td class="num" data-tip="${esc(tip)}"><input class="price stale" type="number" min="0" step="1000" inputmode="numeric" aria-label="${label}" aria-description="${esc(tip)}" data-scroll="${s.id}" data-src="${esc(src)}" value="" placeholder="${old}"></td>`;
  }
  return `<td class="num"><input class="price" type="number" min="0" step="1000" inputmode="numeric" aria-label="${label}" data-scroll="${s.id}" data-src="${esc(src)}" value="${typeof v === "number" ? v : ""}"></td>`;
}

function pricesCard(v: Computed, axis: string): string {
  const prices = getPrices();
  const mk = getMarket();
  const rows = [...v.scrolls].sort((a, b) => a.slot.localeCompare(b.slot) || b.successRate - a.successRate);
  const manual = SOURCES.filter((x) => x.id !== MARKET_ID);
  const marketLine = mk
    ? tr(`Giá tự động: median giá bán gần đây trên <a href="${esc(mk.url)}" target="_blank" rel="noopener">maplestory-classic.com</a>, bản ngày ${esc(shortDate(mk.updatedAt))} (${esc(timeAgo(mk.updatedAt))}). Rê chuột vào ô để xem khoảng giá, số lượt bán.`, `Automatic price: median of recent sales on <a href="${esc(mk.url)}" target="_blank" rel="noopener">maplestory-classic.com</a>, copy of ${esc(shortDate(mk.updatedAt))} (${esc(timeAgo(mk.updatedAt))}). Hover a cell for the range and sales count.`)
    : tr("Chưa tải được giá tự động; đang dùng giá nhập tay.", "Automatic prices did not load; using the hand-typed ones.");
  return `
    <div class="card" id="prices">
      <div class="card-head"><div><h2>${tr("Giá sớ", "Scroll prices")}</h2>
        <p class="desc">${marketLine} ${tr(`Giá dùng = trung bình các nguồn có số; giá nhập tay cũ hơn ${STALE_DAYS} ngày so với giá tự động thì hiện mờ và không tính. Sửa trực tiếp được; giá sửa lưu trên trình duyệt này. Cột cuối: meso cho mỗi +1 ${axis} tương đương (đã tính tỉ lệ thành công) ở mốc này.`, `Price used = average of the sources that have one; hand-typed prices more than ${STALE_DAYS} days older than the automatic one are greyed out and not counted. You can edit in place; edits stay in this browser. Last column: meso per +1 ${axis} equivalent (success rate included) at this goal.`)}</p></div>
        <div class="actions"><button type="button" class="btn" id="copy-prices">${tr("Copy JSON giá nhập tay", "Copy hand-typed price JSON")}</button><button type="button" class="btn" id="reset-prices">${tr("Bỏ giá đã sửa", "Drop my edits")}</button></div></div>
      <output id="price-msg" class="hint"></output>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Giá sớ", "Scroll prices"))}"><table class="dt sticky-first">
        <thead><tr><th scope="col">${tr("Sớ", "Scroll")}</th><th scope="col">${tr("Món", "Item")}</th><th scope="col" class="num">${tr("Tỉ lệ", "Success")}</th><th scope="col">${tr("Cộng", "Adds")}</th>
          <th scope="col" class="num"><a href="${esc(MARKET_SOURCE.url)}" target="_blank" rel="noopener">${tr("Giá chợ (tự động)", "Market (auto)")}</a></th>
          ${manual.map((x) => `<th scope="col" class="num"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a></th>`).join("")}<th scope="col" class="num">${tr("Giá dùng", "Price used")}</th><th scope="col" class="num">${tr(`Meso / +1 ${axis}`, `Meso / +1 ${axis}`)}</th></tr></thead>
        <tbody>${rows.map((s) => {
          const entry = prices[String(s.id)] ?? {};
          const { avg, used } = averagePrice(entry, SOURCE_IDS);
          const eq = gainEq(s.gain, v.plan.weights) * (s.successRate / 100);
          const per = avg !== null && eq > 1e-6 ? avg / eq : null;
          const where = typeof entry.where === "string" ? entry.where : "";
          const onlyManual = used.length === 1 && used[0] !== MARKET_ID && used[0] !== "npc";
          return `<tr class="${s.destroyRate > 0 ? "dim" : ""}">
            <td class="name"><span class="namecell">${iconOf(withTwinIcon(s, v.scrolls), 24)}${scrollName(s.name)}${s.accountShared ? ` <span class="tag brand" data-tip="${esc(where)}" tabindex="0">NPC</span>` : ""}</span></td>
            <td>${esc(s.slot)}</td>
            <td class="num">${esc(tierText(s))}</td>
            <td>${esc(gainText(s.gain))}</td>
            ${marketCell(s, entry)}
            ${manual.map((x) => manualCell(s, entry, x.id)).join("")}
            <td class="num">${avg !== null ? `${meso(avg)}${onlyManual ? ` <span class="muted small" data-tip="${esc(tr("Chỉ có 1 giá nhập tay", "Only one hand-typed price"))}">(1)</span>` : ""}` : "–"}</td>
            <td class="num">${per !== null ? meso(per) : "–"}</td>
          </tr>`;
        }).join("")}</tbody>
        <caption>${tr(`Giá chợ cập nhật mỗi ngày từ maplestory-classic.com. Giá nhập tay: meso.watch (12/12), NiaDB (31/12), NPC. (1) = chỉ có 1 giá nhập tay. Dòng mờ: sớ Chaos, không đưa vào kế hoạch.`, `Market prices update daily from maplestory-classic.com. Hand-typed: meso.watch (Dec 12), NiaDB (Dec 31), NPC. (1) = one hand-typed price only. Dimmed rows: Chaos scrolls, kept out of plans.`)}</caption>
      </table></div>
    </div>`;
}

function notesCard(v: Computed, axis: string): string {
  const w = (Object.entries(v.plan.weights) as Array<[GainKey, number]>).filter(([k, x]) => k !== v.plan.axis && x > 0.005 && GAIN_KEYS.includes(k));
  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Cách trang tính", "How the planner works")}</h2></div></div>
      <ul class="small" style="margin:0;padding-left:18px;line-height:1.7">
        ${v.plan.damage ? `<li>${tr("Mục tiêu “Tăng damage” so mọi sớ bằng damage trung bình mỗi hit (có crit, có trượt), không phụ thuộc HP quái. Mục tiêu “Hạ trong N lần” chỉ nhìn tỉ lệ hạ ở đúng mốc đó, nên có lúc nó chọn sớ crit thay vì GFA.", "“Most damage” compares scrolls by the average damage per hit (crits and misses included), whatever the monster's HP. “Kill in N casts” only looks at the chance at that count, so it can prefer crit scrolls to glove attack.")}</li>` : ""}
        <li>${tr("Trang tìm cách ép làm tăng tỉ lệ quái chết trong số lần dùng bạn chọn, tính từ phân bố damage đầy đủ (có crit). Tỉ lệ sau khi ép đã tính cả lúc sớ trượt.", "The page looks for the scrolls that raise the share of kills within the casts you picked, from the full damage distribution (crits included). The share after scrolling already counts failed scrolls.")}</li>
        <li>${tr("“Đáng tiền nhất”: sau điểm đó, mỗi phần trăm thêm đắt lên nhanh.", "“Best value”: past that point each further percent gets dear quickly.")}</li>
        ${w.length ? `<li>${tr("Quy đổi ở mốc này", "Conversions at this goal")}: ${w.map(([k, x]) => `1 ${axis} ≈ ${n1(1 / x)} ${GAIN_LABEL[k] ?? k}`).join(" · ")}.</li>` : ""}
        <li>${tr("Mỗi slot chọn sớ theo kết quả các lần trước. Sớ trượt vẫn mất slot. Sớ Chaos bị loại vì nổ đồ là mất hết chỉ số đã ép trên món đó.", "Each slot picks its scroll from the results so far. A failed scroll still uses the slot. Chaos scrolls are left out because a destroyed item loses everything scrolled on it.")}</li>
        <li>${tr("Đã tính đánh trượt theo ACC ở tab Tính damage. Sớ DEX cộng cả ACC nên được tính phần đó. Chưa xét sớ Accuracy.", "Misses are counted from the ACC in the Damage tab. DEX scrolls also add ACC, which is included. Accuracy scrolls are not considered.")}</li>
        <li>${tr(`Giá: median giá bán gần đây từ maplestory-classic.com (tự cập nhật mỗi ngày), cộng giá nhập tay còn mới (trong ${STALE_DAYS} ngày). Tỉ lệ sớ theo dữ liệu client (OSMS) và NiaDB.`, `Prices: median of recent sales from maplestory-classic.com (updated daily), plus hand-typed prices that are still fresh (within ${STALE_DAYS} days). Scroll rates from the client data (OSMS) and NiaDB.`)}</li>
      </ul>
    </div>`;
}

function wire(out: HTMLElement, key: string): void {
  const rows = (sel: string, pick: (row: HTMLTableRowElement) => void) => out.querySelectorAll<HTMLTableRowElement>(sel).forEach((row) => {
    on(row, "click", () => pick(row));
    on(row, "keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(row); } });
  });
  rows("tr[data-level]", (row) => { picked = { key, index: Number(row.dataset.level) }; listeners.forEach((f) => f()); });
  rows("tr[data-casts]", (row) => setPlan({ mode: "kill", casts: Number(row.dataset.casts) }));
  on(out.querySelector("#to-damage"), "click", () => setPlan({ mode: "damage" }));
  out.querySelectorAll<HTMLButtonElement>("[data-goal]").forEach((b) => on(b, "click", () => {
    const [casts, conf] = b.dataset.goal!.split(":").map(Number) as [number, number];
    setPlan({ mode: "kill", casts, conf });
  }));
  out.querySelectorAll<HTMLInputElement>("input.price").forEach((inp) => on(inp, "change", () => {
    const v = inp.value === "" ? null : Math.max(0, Number(inp.value));
    setPrice(Number(inp.dataset.scroll), inp.dataset.src!, v);
  }));
  on(out.querySelector("#copy-prices"), "click", async () => {
    const msg = out.querySelector("#price-msg");
    try {
      await navigator.clipboard.writeText(exportPrices());
      if (msg) msg.textContent = tr("Đã copy. Dán vào src/prices.json để lưu cho mọi người.", "Copied. Paste into src/prices.json to share with everyone.");
    } catch { if (msg) msg.textContent = tr("Trình duyệt không cho copy.", "The browser blocked copying."); }
  });
  on(out.querySelector("#reset-prices"), "click", () => resetPrices());
  out.querySelectorAll<HTMLAnchorElement>("[data-goto]").forEach((a) => on(a, "click", (e) => {
    e.preventDefault();
    out.querySelector(`#${a.dataset.goto}`)?.scrollIntoView({ behavior: "smooth" });
  }));
}
