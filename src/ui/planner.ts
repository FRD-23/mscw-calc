// Scroll planner tab: pick a monster and a target number of casts; the page
// works out how much attack is missing, what each scroll is worth for that
// goal, and the cheapest way to get there with the slots you have left.

import {
  averagePrice, gainEq, GAIN_KEYS, getRuleset, hitModel, killChance, planScrolls, quickPlan, relevantScrolls,
  requirement, WEAPON_SCROLL_SLOT, applyGain, MARKET_ID, sourceDate, STALE_DAYS, weekTrend,
  type CharacterInput, type GainKey, type PlanItem, type PlanResult, type Requirement, type Strategy,
} from "../engine";
import type { GameData, ScrollData } from "../data";
import { tr } from "../i18n";
import { buildReady, currentMonster, currentSkill, currentSpec, missingFields, monsterFacts, monsterOptions, setState, state, toCharacter, toMonster } from "./calc";
import { $, compact, esc, iconOf, meso, n0, n1, prob, shortDate, storage, timeAgo } from "./dom";
import { on, paint, rerenderSoon } from "./paint";
import { exportPrices, getMarket, getPrices, MARKET_SOURCE, marketItem, resetPrices, setPrice, SOURCE_IDS, SOURCES, staleValue } from "./prices";

type SlotKey = "glove" | "cape" | "overall" | "earring" | "weapon";
const SLOT_KEYS: SlotKey[] = ["glove", "overall", "cape", "earring", "weapon"];
const SLOT_MAX: Record<SlotKey, number> = { glove: 5, cape: 5, overall: 10, earring: 5, weapon: 7 };

interface PlanState {
  casts: number | null; // null = one fewer than now
  conf: number; // 0.5 | 0.9 | 1
  slots: Record<SlotKey, number>;
  budget: number | null;
  strategy: Strategy["key"];
  npc: boolean; // can buy the account-shared Lesser scrolls from NPCs (citizenship rank)
}

const DEFAULT: PlanState = {
  casts: null, conf: 0.9, slots: { glove: 5, cape: 5, overall: 10, earring: 5, weapon: 0 }, budget: 5_000_000, strategy: "cheap", npc: false,
};
const KEY = "mscw-calc.plan.v1";
let plan: PlanState = storage.get(KEY, DEFAULT);
plan.slots = { ...DEFAULT.slots, ...plan.slots };
const listeners: Array<() => void> = [];
export function onPlanChange(fn: () => void): void { listeners.push(fn); }
function setPlan(patch: Partial<PlanState>): void {
  plan = { ...plan, ...patch };
  storage.set(KEY, plan);
  listeners.forEach((f) => f());
}

const slotLabel = (k: SlotKey): string => ({
  glove: tr("Găng", "Gloves"), cape: tr("Áo choàng", "Cape"), overall: tr("Áo overall", "Overall"),
  earring: tr("Bông tai", "Earrings"), weapon: tr("Vũ khí", "Weapon"),
})[k];

const confLabel = (c: number): string => (c >= 1 ? tr("Chắc chắn", "Always") : c >= 0.9 ? tr("9/10 lần", "9 in 10") : tr("Một nửa", "Half the time"));

const strategyText = (k: Strategy["key"]) => ({
  cheap: { name: tr("Tiết kiệm", "Cheapest"), what: tr("Ít meso nhất mà vẫn ≥ 90% đạt mốc", "Least meso that still reaches the goal ≥ 90% of the time") },
  safe: { name: tr("Chắc nhất", "Safest"), what: tr("Khả năng đạt mốc cao nhất với số slot hiện có", "Highest chance to reach the goal with the slots you have") },
  budget: { name: tr("Theo ngân sách", "Within budget"), what: tr("Khả năng đạt cao nhất mà không tiêu quá ngân sách", "Highest chance without going over the budget") },
})[k];

const GAIN_LABEL: Record<string, string> = { incWAT: "W.ATK", incMAD: "M.ATK", incSTR: "STR", incDEX: "DEX", incINT: "INT", incLUK: "LUK", incCRT: "% crit", incCRD: "% crit dmg" };
const gainText = (g: Record<string, number>) => Object.entries(g).map(([k, v]) => `+${v} ${GAIN_LABEL[k] ?? k}`).join(", ");
const tierText = (s: ScrollData) => (s.destroyRate > 0 ? tr(`${s.successRate}% · nổ ${s.destroyRate}%`, `${s.successRate}% · ${s.destroyRate}% destroy`) : `${s.successRate}%`);

/** "5m", "5tr", "1,5b", "1 tỷ", "500k", "2.050.000" → meso. null if unreadable. */
export function parseMeso(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "").replace(/meso$/, "");
  const m = /^([0-9][0-9.,]*)(k|m|tr|triệu|trieu|b|tỷ|ty|ti)?$/.exec(t);
  if (!m) return null;
  let num = m[1]!;
  // "2.050.000" / "2,050,000" are thousands; one separator before 1–2 digits is a decimal.
  if (/^\d{1,3}([.,]\d{3})+$/.test(num) && !m[2]) num = num.replace(/[.,]/g, "");
  else num = num.replace(",", ".");
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  const mult = { k: 1e3, m: 1e6, tr: 1e6, "triệu": 1e6, trieu: 1e6, b: 1e9, "tỷ": 1e9, ty: 1e9, ti: 1e9 }[m[2] ?? ""] ?? 1;
  return Math.round(v * mult);
}

function slotName(k: SlotKey, c: CharacterInput): string | null {
  if (k === "weapon") return WEAPON_SCROLL_SLOT[c.weapon];
  return { glove: "Glove", cape: "Cape", overall: "Overall", earring: "Earring" }[k];
}

interface Computed {
  req: Requirement;
  items: PlanItem[];
  result: PlanResult;
  missingPrice: string[];
  milestones: Array<{ casts: number; req: Requirement; q: ReturnType<typeof quickPlan> }>;
  scrolls: ScrollData[];
  target: number;
  castsNow: number;
  ms: number;
}

let cache: { key: string; value: Computed | string } | null = null;

function buildItems(req: Requirement, c: CharacterInput, scrolls: ScrollData[]): { items: PlanItem[]; missing: string[] } {
  const prices = getPrices();
  const missing: string[] = [];
  const items: PlanItem[] = [];
  for (const k of SLOT_KEYS) {
    const slots = Math.max(0, Math.floor(plan.slots[k] ?? 0));
    const name = slotName(k, c);
    if (!slots || !name) continue;
    const options = scrolls
      .filter((s) => s.slot === name && s.destroyRate === 0)
      .map((s) => {
        const { avg } = averagePrice(prices[String(s.id)], SOURCE_IDS);
        const eq = gainEq(s.gain, req.weights);
        if (avg === null && eq > 0) missing.push(s.name);
        return { id: s.id, name: s.name, p: s.successRate / 100, eq, price: avg ?? NaN, gain: s.gain };
      })
      .filter((o) => o.eq > 1e-6 && Number.isFinite(o.price));
    items.push({ key: k, slots, options });
  }
  return { items, missing };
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

function compute(data: GameData): Computed | string {
  const t0 = performance.now();
  const rs = getRuleset(state.ruleset);
  const c = toCharacter(data);
  const monster = currentMonster(data);
  const mob = toMonster(monster);
  const spec = currentSpec(data);
  const magic = spec.skill?.kind === "magic";
  const m = hitModel(c, mob, rs, spec);
  if (!m) return tr("Đòn đánh này chưa tính được (xem tab Tính damage).", "This attack cannot be computed yet (see the Damage tab).");
  const scrolls = relevantScrolls(data.scrolls, c, rs, magic, plan.npc) as ScrollData[];
  const keys = [...new Set(scrolls.flatMap((s) => Object.keys(s.gain)))].filter((k): k is GainKey => (GAIN_KEYS as string[]).includes(k));
  const probe = requirement(c, mob, rs, spec, 1, plan.conf, []);
  if (!probe) return tr("Không tính được damage cho mục tiêu này.", "Cannot compute damage for this target.");
  const castsNow = probe.castsNow;
  const target = Math.max(1, Math.min(plan.casts ?? castsNow - 1, Math.max(1, castsNow - 1)));
  const req = requirement(c, mob, rs, spec, target, plan.conf, keys)!;
  const { items, missing } = buildItems(req, c, scrolls);
  const result = planScrolls(items, req.need, { budget: plan.budget, target: 0.9, runs: 20000 });
  const milestones: Computed["milestones"] = [];
  for (let n = castsNow - 1; n >= Math.max(1, castsNow - 4); n--) {
    if (n === target) {
      // Reuse the full plan instead of solving the same goal twice.
      const get = (k: Strategy["key"]) => result.strategies.find((x) => x.key === k);
      const safe = get("safe");
      const cheap = get("cheap");
      const q = req.need > 0 && safe && cheap
        ? { p: safe.p, cheapCost: cheap.cost, cheapP: cheap.p, budgetP: plan.budget ? get("budget")?.p ?? 0 : null }
        : req.need > 0 ? { p: 0, cheapCost: 0, cheapP: 0, budgetP: plan.budget ? 0 : null } : null;
      milestones.push({ casts: n, req, q });
      continue;
    }
    const r = requirement(c, mob, rs, spec, n, plan.conf, keys)!;
    milestones.push({ casts: n, req: r, q: quickPlan(buildItems(r, c, scrolls).items, r.need, plan.budget) });
  }
  return { req, items, result, missingPrice: [...new Set(missing)], milestones, scrolls, target, castsNow, ms: performance.now() - t0 };
}

function cacheKey(data: GameData): string {
  const { strategy: _s, ...p } = plan;
  return JSON.stringify([state, p, getPrices(), data.meta.clientBuild]);
}

export function renderPlanner(root: HTMLElement, data: GameData, goCalc: () => void): void {
  if (!buildReady()) {
    root.innerHTML = `<div class="card"><div class="card-head"><div><h2>${tr("Kế hoạch sớ", "Scroll planner")}</h2>
      <p class="desc">${tr("Kế hoạch tính từ nhân vật của bạn, nên cần nhập nhân vật trước.", "Plans start from your character, so enter it first.")}</p></div></div>
      <div class="notice warn"><span class="ic">!</span><p>${tr("Còn thiếu", "Still missing")}: <b>${missingFields().map(esc).join(", ")}</b>. <button type="button" class="btn-link" id="to-calc">${tr("Mở tab Tính damage", "Open the Damage tab")}</button></p></div></div>`;
    root.querySelector("#to-calc")?.addEventListener("click", goCalc);
    return;
  }
  const skill = currentSkill(data);
  const c = toCharacter(data);
  const magic = skill?.kind === "magic";
  const axis = magic ? "M.ATK" : "W.ATK";

  if (!root.querySelector("#pl-form")) {
    root.innerHTML = `<div class="layout"><aside class="card" id="pl-form"></aside><div class="stack" id="pl-results">${
      targetCard(data, `<output class="hint" style="display:block;margin-top:12px">${tr("Đang tính kế hoạch…", "Working out the plan…")}</output>`)}</div></div>`;
  }
  const form = $("#pl-form", root);
  form.setAttribute("aria-label", tr("Mục tiêu và slot", "Goal and slots"));
  paint(form, `
      <div class="form-group">
        <div class="eyebrow">${tr("Mục tiêu", "Goal")}</div>
        <label class="field"><span>${tr("Quái", "Monster")}</span><select id="pl-mob">${monsterOptions(data)}</select></label>
        <p class="hint" style="margin-top:6px">${tr("Đòn đánh", "Attack")}: <b>${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))}</b> · <button type="button" class="btn-link" id="pl-edit">${tr("đổi ở tab Tính damage", "change in the Damage tab")}</button></p>
        <div class="row cols-2">
          <label class="field"><span>${tr("Hạ trong (số lần dùng)", "Kill within (casts)")}</span><input type="number" inputmode="numeric" id="pl-casts" min="1" value="${plan.casts ?? ""}" placeholder="${esc(tr("tự động", "auto"))}"></label>
        </div>
        <div class="field" style="margin-top:4px"><span id="pl-conf-l">${tr("Độ chắc", "How sure")}</span>
          <div class="seg" role="group" aria-labelledby="pl-conf-l">${[1, 0.9, 0.5].map((v) => `<button type="button" data-conf="${v}" aria-pressed="${plan.conf === v}">${esc(confLabel(v))}</button>`).join("")}</div>
          <span class="help">${tr("Chắc chắn = kể cả khi roll thấp nhất, không crit.", "Always = even on the lowest rolls with no crit.")}</span>
        </div>
      </div>
      <div class="form-group">
        <div class="eyebrow">${tr("Slot nâng còn trống", "Upgrade slots left")}</div>
        <div class="row cols-2">
          ${SLOT_KEYS.map((k) => `<label class="field"><span>${esc(slotLabel(k))}</span><input type="number" inputmode="numeric" min="0" max="15" data-slot="${k}" value="${plan.slots[k]}"><span class="help">${tr(`thường có ${SLOT_MAX[k]}`, `usually ${SLOT_MAX[k]}`)}</span></label>`).join("")}
        </div>
        <p class="hint">${tr("Sớ trượt vẫn mất slot. Sớ Chaos (có thể nổ đồ) không được đưa vào kế hoạch.", "A failed scroll still uses the slot. Chaos scrolls (can destroy the item) are left out of plans.")}</p>
      </div>
      <div class="form-group">
        <div class="eyebrow">${tr("Ngân sách", "Budget")}</div>
        <label class="field"><span>${tr("Meso muốn tiêu tối đa", "Most meso you want to spend")}</span><input type="text" inputmode="decimal" autocomplete="off" id="pl-budget" value="${plan.budget ? esc(meso(plan.budget)) : ""}" placeholder="${esc(tr("vd 5m, 5tr, 1,5b · trống = không giới hạn", "e.g. 5m, 500k, 1.5b · empty = no limit"))}" aria-describedby="pl-budget-read">
          <output id="pl-budget-read" class="help" for="pl-budget">${plan.budget ? `= ${n0(plan.budget)} meso` : tr("không giới hạn", "no limit")}</output></label>
        <div class="chips" style="margin-top:8px">${[1e6, 5e6, 10e6, 50e6].map((v) => `<button type="button" class="chip" data-budget="${v}" aria-pressed="${plan.budget === v}">${meso(v)}</button>`).join("")}<button type="button" class="chip" data-budget="0" aria-pressed="${!plan.budget}">${tr("Không giới hạn", "No limit")}</button></div>
      </div>
      <div class="form-group">
        <div class="eyebrow">NPC</div>
        <label class="check"><input type="checkbox" id="pl-npc" ${plan.npc ? "checked" : ""}> ${tr("Tôi mua được sớ Lesser ở NPC", "I can buy Lesser scrolls from NPCs")}</label>
        <p class="hint">${tr("Flint (Henesys) và Ben (Kerning) bán bản không giao dịch được của sớ Lesser găng, áo overall, bông tai crit dmg, cần đủ hạng công dân. Giá mặc định 40k–100k (nguồn lệch nhau), sửa ở bảng giá.", "Flint (Henesys) and Ben (Kerning) sell untradeable copies of the Lesser glove, overall and earring crit-damage scrolls to players with enough citizenship rank. Default 40k–100k (sources disagree); edit in the price table.")}</p>
      </div>`);

  // ---- inputs
  on($("#pl-mob", form), "change", (e) => setState({ monsterId: Number((e.target as HTMLSelectElement).value) }));
  on($("#pl-edit", form), "click", goCalc);
  on($("#pl-casts", form), "change", (e) => {
    const v = (e.target as HTMLInputElement).value;
    setPlan({ casts: v === "" ? null : Math.max(1, Math.floor(Number(v))) });
  });
  form.querySelectorAll<HTMLButtonElement>("[data-conf]").forEach((b) => on(b, "click", () => setPlan({ conf: Number(b.dataset.conf) })));
  form.querySelectorAll<HTMLInputElement>("[data-slot]").forEach((inp) => on(inp, "change", () => {
    setPlan({ slots: { ...plan.slots, [inp.dataset.slot as SlotKey]: Math.max(0, Math.floor(Number(inp.value) || 0)) } });
  }));
  const budgetInput = $("#pl-budget", form) as HTMLInputElement;
  on(budgetInput, "input", () => {
    const v = parseMeso(budgetInput.value);
    $("#pl-budget-read", form).textContent = budgetInput.value.trim() === "" ? tr("không giới hạn", "no limit")
      : v === null ? tr("chưa hiểu số này", "cannot read this number") : `= ${n0(v)} meso`;
  });
  on(budgetInput, "change", () => {
    if (budgetInput.value.trim() === "") { setPlan({ budget: null }); return; }
    const v = parseMeso(budgetInput.value);
    if (v !== null) setPlan({ budget: v > 0 ? v : null });
  });
  on($("#pl-npc", form), "change", (e) => setPlan({ npc: (e.target as HTMLInputElement).checked }));
  form.querySelectorAll<HTMLButtonElement>("[data-budget]").forEach((b) => on(b, "click", () => {
    const v = Number(b.dataset.budget);
    setPlan({ budget: v > 0 ? v : null });
  }));

  // ---- results: cached per input, else worked out after this paint. Until
  // then the previous results stay on screen, dimmed.
  const out = $("#pl-results", root);
  const key = cacheKey(data);
  const draw = () => {
    if (!out.isConnected || key !== cacheKey(data)) return; // left the tab, or a newer edit comes next
    if (!cache || cache.key !== key) {
      let value: Computed | string;
      try { value = compute(data); } catch (e) {
        console.error(e);
        value = `${tr("Không tính được kế hoạch", "Cannot work out a plan")}: ${(e as Error).message}`;
      }
      cache = { key, value };
    }
    const v = cache.value;
    out.removeAttribute("aria-busy");
    if (typeof v === "string") paint(out, targetCard(data, `<div class="notice warn" style="margin-top:12px"><span class="ic">!</span><p>${esc(v)}</p></div>`));
    else renderResults(out, data, v, c, axis);
  };
  if (cache && cache.key === key) draw();
  else {
    out.setAttribute("aria-busy", "true");
    setTimeout(() => rerenderSoon(draw), 16);
  }
}

function renderResults(out: HTMLElement, data: GameData, v: Computed, c: CharacterInput, axis: string): void {
  const { req, result } = v;
  const castWord = (n: number) => tr(`${n} lần`, n === 1 ? "1 cast" : `${n} casts`);
  const primary = axis === "M.ATK" ? "INT" : getRuleset(state.ruleset).weapons[c.weapon].primary;
  const wPrimary = req.weights[`inc${primary}` as GainKey] ?? 0;
  // Strategies that come out identical are shown once, with both names.
  const strategies: Array<Strategy & { also: Strategy["key"][] }> = [];
  for (const s of result.strategies) {
    const twin = strategies.find((x) => Math.abs(x.p - s.p) < 5e-4 && Math.abs(x.cost - s.cost) <= Math.max(1, 0.01 * x.cost));
    if (twin) twin.also.push(s.key); else strategies.push({ ...s, also: [] });
  }
  const chosen = strategies.find((s) => s.key === plan.strategy || s.also.includes(plan.strategy)) ?? strategies[0];
  const stratName = (s: { key: Strategy["key"]; also: Strategy["key"][] }) => [s.key, ...s.also].map((k) => strategyText(k).name).join(" = ");

  // ---- KPI row
  let kpis: string;
  const already = req.need <= 0;
  if (already) {
    kpis = `<div class="notice good"><span class="ic">✓</span><p>${tr(
      `Đã đạt: hạ trong ${castWord(v.target)} với độ chắc "${confLabel(req.conf)}". Chọn mốc thấp hơn để lên kế hoạch.`,
      `Already there: kills within ${castWord(v.target)} at "${confLabel(req.conf)}". Pick a lower count to plan.`)}</p></div>`;
  } else {
    const okRuns = chosen ? chosen.sim.pSuccess * chosen.sim.runs : 0;
    const costTile = chosen && okRuns >= 1
      ? `<div class="kpi accent"><span class="label">${tr("Meso để đạt mốc", "Meso to reach the goal")}</span><span class="value">${meso(chosen.sim.cost.mean)}</span><span class="sub">${tr("9/10 lần đạt ≤", "9 in 10 successes ≤")} ${meso(chosen.sim.cost.p90)}${Math.abs(chosen.cost - chosen.sim.cost.mean) > chosen.sim.cost.mean * 0.02 ? ` · ${tr("tính cả lần trượt", "counting failures")} ${meso(chosen.cost)}` : ""}</span></div>`
      : `<div class="kpi accent"><span class="label">${tr("Meso để đạt mốc", "Meso to reach the goal")}</span><span class="value">–</span><span class="sub">${tr("không đạt được với slot hiện có", "out of reach with these slots")}</span></div>`;
    const chanceTile = chosen
      ? `<div class="kpi"><span class="label">${tr("Khả năng đạt mốc", "Chance to reach the goal")}</span><span class="value">${prob(chosen.p)}</span><span class="sub">${plan.budget ? `${tr("trong ngân sách", "within budget")} ${meso(plan.budget)}: <b>${prob(chosen.sim.pWithinBudget ?? 0)}</b>` : tr("không giới hạn ngân sách", "no budget limit")}</span></div>`
      : `<div class="kpi"><span class="label">${tr("Khả năng đạt mốc", "Chance to reach the goal")}</span><span class="value">0%</span><span class="sub">${tr("thiếu slot", "not enough slots")}</span></div>`;
    kpis = `
      <div class="kpis" style="margin-top:16px">
        <div class="kpi"><span class="label">${tr(`Hiện tại (${confLabel(req.conf).toLowerCase()})`, `Now (${confLabel(req.conf).toLowerCase()})`)}</span><span class="value">${v.castsNow} → ${v.target}<small>${tr("lần", "casts")}</small></span><span class="sub">${tr(`hạ trong ${v.target} lần lúc này: ${prob(req.pNow)}`, `kill within ${v.target} now: ${prob(req.pNow)}`)}</span></div>
        <div class="kpi"><span class="label">${tr("Cần thêm", "Still needed")}</span><span class="value">${Number.isFinite(req.need) ? n1(req.need) : "∞"}<small>${axis}</small></span><span class="sub">${wPrimary > 0 && Number.isFinite(req.need) ? `≈ ${n0(req.need / wPrimary)} ${primary} ${tr("nếu chỉ dùng", "if only")} ${primary}` : tr("tương đương", "equivalent")}</span></div>
        ${costTile}
        ${chanceTile}
      </div>`;
  }

  if (already || !Number.isFinite(req.need)) {
    paint(out, targetCard(data, kpis) + milestonesCard(v, axis) + pricesCard(data, v, axis) + notesCard(v));
    wire(out, data);
    return;
  }

  // ---- strategies
  const best = strategies.reduce((m, s) => Math.max(m, s.p), 0);
  const hard = strategies.length && best < 0.05 ? `<div class="notice bad"><span class="ic">!</span><div><p><b>${tr("Mốc này gần như không đạt được", "This goal is close to out of reach")}</b>: ${tr(`kể cả cách chắc nhất cũng chỉ ${prob(best)}.`, `even the safest way only gets there ${prob(best)} of the time.`)}</p>
    <p class="hint">${tr("Thử độ chắc thấp hơn, mốc nhiều lần hơn, hoặc thêm slot (đồ mới, vũ khí mới).", "Try a lower certainty, more casts, or more slots (new gear or weapon).")}</p></div></div>` : "";
  const stratCard = !strategies.length ? `
    <div class="notice bad"><span class="ic">!</span><div><p>${tr(
      `Không đủ slot: kể cả mọi sớ đều thành công, tối đa chỉ được khoảng +${n1(result.maxEq)} ${axis} tương đương, cần +${n1(req.need)}.`,
      `Not enough slots: even if every scroll worked you would get about +${n1(result.maxEq)} ${axis} equivalent, and +${n1(req.need)} is needed.`)}</p>
      <p class="hint">${tr("Thêm slot (đồ mới, vũ khí mới), chọn mốc thấp hơn, hoặc xem bảng mốc bên dưới.", "Add slots (new gear or weapon), pick an easier goal, or check the goal ladder below.")}</p></div></div>` : `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Chọn cách đập", "Pick a strategy")}</h2>
        <p class="desc">${tr("Mỗi cách là một luật đập sớ theo từng slot, quyết định dựa trên kết quả các lần trước (dừng ngay khi đủ mốc).", "Each strategy is a rule for every slot that looks at the results so far (and stops once the goal is reached).")}</p></div></div>
      <div class="strats">${strategies.map((s) => {
        const t = strategyText(s.key);
        const ok = s.sim.pSuccess * s.sim.runs >= 1;
        return `<button type="button" class="strat" data-strat="${s.key}" aria-pressed="${s === chosen}">
          <span class="name">${esc(stratName(s))}${s === chosen ? `<span class="tag brand">${tr("đang xem", "showing")}</span>` : ""}</span>
          <span class="what">${esc(s.also.length ? tr("Các cách cho cùng một kế hoạch", "These strategies give the same plan") : t.what)}</span>
          <dl>
            <dt>${tr("Khả năng đạt", "Chance")}</dt><dd>${prob(s.p)}</dd>
            <dt>${tr("Meso khi đạt (TB)", "Meso when it works (avg)")}</dt><dd>${ok ? meso(s.sim.cost.mean) : "–"}</dd>
            <dt>${tr("9/10 lần đạt ≤", "9 in 10 successes ≤")}</dt><dd>${ok ? meso(s.sim.cost.p90) : "–"}</dd>
            <dt>${tr("TB tính cả lần trượt", "Avg incl. failures")}</dt><dd>${meso(s.cost)}</dd>
            ${plan.budget ? `<dt>${tr("Đạt trong ngân sách", "Within budget")}</dt><dd>${prob(s.sim.pWithinBudget ?? 0)}</dd>` : ""}
          </dl>
        </button>`;
      }).join("")}</div>
    </div>`;

  // ---- plan details for the chosen strategy
  let planCard = "";
  if (chosen) {
    const byItem = new Map<string, typeof chosen.sim.usage>();
    for (const u of chosen.sim.usage) {
      if (u.mean < 0.05) continue; // used in under 1 run in 20: noise for a plan
      const list = byItem.get(u.item) ?? [];
      list.push(u);
      byItem.set(u.item, list);
    }
    const scrollById = new Map(v.scrolls.map((s) => [s.id, s]));
    const steps = chosen.order.filter((k) => byItem.has(k)).map((k) => {
      const list = byItem.get(k)!.sort((a, b) => b.p - a.p || b.mean - a.mean);
      const slots = plan.slots[k as SlotKey];
      return `<li><div><div class="what">${esc(slotLabel(k as SlotKey))} <span class="muted small">· ${tr(`${slots} slot`, `${slots} slot${slots === 1 ? "" : "s"}`)}</span></div>
        <div class="how">${list.map((u) => {
          const s = scrollById.get(u.id);
          return `<span>${s ? iconOf(withTwinIcon(s, v.scrolls), 20, "inline") : ""}${esc(u.name)}${s?.accountShared ? ` <span class="tag brand">NPC</span>` : ""} <span class="tag">${Math.round(u.p * 100)}%</span> × <b class="tnum">${n1(u.mean)}</b></span>`;
        }).join("")}</div></div></li>`;
    }).join("");
    const shop = chosen.sim.usage.filter((u) => u.mean >= 0.05 || u.p90 >= 1).map((u) => ({ ...u })).reduce((acc, u) => {
      const ex = acc.find((x) => x.id === u.id);
      if (ex) { ex.mean += u.mean; ex.p90 += u.p90; } else acc.push(u);
      return acc;
    }, [] as typeof chosen.sim.usage);
    const shopTotal = shop.reduce((s, u) => s + u.p90 * u.price, 0);
    const check = verify(data, c, chosen, v.target);
    planCard = `
      <div class="card">
        <div class="card-head"><div><h2>${tr("Kế hoạch", "Plan")}: ${esc(stratName(chosen))}</h2>
          <p class="desc">${tr("Thứ tự đập và số sớ dùng trung bình (mô phỏng 20.000 lần). Dừng ngay khi đã đủ mốc.", "Order and the average number of scrolls used (20,000 simulated runs). Stop as soon as the goal is reached.")}</p></div></div>
        <ol class="steps">${steps}</ol>
        <h3>${tr("Danh sách mua", "Shopping list")}</h3>
        <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Danh sách mua", "Shopping list"))}"><table class="dt sticky-first">
          <thead><tr><th scope="col">${tr("Sớ", "Scroll")}</th><th scope="col" class="num">${tr("Tỉ lệ", "Success")}</th><th scope="col" class="num">${tr("Giá TB", "Avg price")}</th><th scope="col" class="num">${tr("Dùng TB", "Avg used")}</th><th scope="col" class="num">${tr("Nên mua", "Buy")} <span class="unit">(9/10)</span></th><th scope="col" class="num">${tr("Thành tiền", "Subtotal")}</th></tr></thead>
          <tbody>${shop.map((u) => {
            const s = scrollById.get(u.id);
            return `<tr><td class="name"><span class="namecell">${s ? iconOf(withTwinIcon(s, v.scrolls), 24) : ""}${esc(u.name)}${s?.accountShared ? ` <span class="tag brand">NPC</span>` : ""}</span></td><td class="num">${Math.round(u.p * 100)}%</td><td class="num">${meso(u.price)}</td><td class="num">${n1(u.mean)}</td><td class="num"><b>${u.p90}</b></td><td class="num">${meso(u.p90 * u.price)}</td></tr>`;
          }).join("")}
          <tr class="total"><td>${tr("Tổng nếu mua đủ", "Total if you buy all")}</td><td></td><td></td><td></td><td></td><td class="num">${meso(shopTotal)}</td></tr></tbody>
          <caption>${tr("“Nên mua” đủ cho 9/10 lần; dư thì để dành hoặc bán lại.", "“Buy” covers 9 runs in 10; keep or resell what is left.")}</caption>
        </table></div>
        ${check}
      </div>`;
  }

  paint(out, targetCard(data, kpis)
    + missingNotice(v)
    + hard + stratCard + planCard + (chosen ? curveCard(chosen) : "") + milestonesCard(v, axis) + pricesCard(data, v, axis) + notesCard(v));
  wire(out, data);
}

/** NPC copies of a scroll may lack a local icon: borrow the tradeable twin's. */
function withTwinIcon(s: ScrollData, all: ScrollData[]): ScrollData {
  if (s.img || !s.accountShared) return s;
  const twin = all.find((x) => !x.accountShared && x.name === s.name && x.img);
  return twin ? { ...s, img: twin.img } : s;
}

function missingNotice(v: Computed): string {
  if (!v.missingPrice.length) return "";
  return `<div class="notice"><span class="ic">i</span><div>
    <p>${tr(`${v.missingPrice.length} sớ chưa có giá nên chưa được xét.`, `${v.missingPrice.length} scrolls have no price yet, so they were not considered.`)} <a href="#prices" class="btn-link" data-goto="prices">${tr("Nhập giá", "Add prices")}</a></p>
    <details style="margin-top:4px"><summary class="small">${tr("Xem danh sách", "Show the list")}</summary><p class="small muted" style="margin-top:4px">${v.missingPrice.map(esc).join(", ")}</p></details>
  </div></div>`;
}

/** Check the plan with the full formula: average stats of the successful runs. */
function verify(data: GameData, c: CharacterInput, s: Strategy, casts: number): string {
  const gains = Object.entries(s.sim.meanGain).filter(([, x]) => x > 0);
  if (!gains.length) return "";
  const rs = getRuleset(state.ruleset);
  let after = c;
  for (const [k, x] of gains) after = applyGain(after, k as GainKey, x);
  const m = hitModel(after, toMonster(currentMonster(data)), rs, currentSpec(data));
  if (!m) return "";
  const p = killChance(m, Math.max(1, currentMonster(data).hp), casts);
  const txt = gains.map(([k, x]) => `+${n1(x)} ${GAIN_LABEL[k] ?? k}`).join(", ");
  return `<p class="hint" style="margin-top:12px">${tr(
    `Kiểm tra bằng công thức đầy đủ: các lần đạt mốc cộng trung bình ${txt} → xác suất hạ trong ${casts} lần = <b>${prob(p)}</b>.`,
    `Checked with the full formula: successful runs add on average ${txt} → chance to kill within ${casts} = <b>${prob(p)}</b>.`)}</p>`;
}

function curveCard(s: Strategy): string {
  const pts = s.sim.curve;
  if (pts.length < 2 || s.sim.cost.max <= 0) return "";
  if (s.sim.cost.max - s.sim.cost.min < 1) {
    return `<div class="card"><div class="card-head" style="margin-bottom:0"><div><h2>${tr("Tiêu bao nhiêu thì đạt mốc?", "How much until the goal?")}</h2>
      <p class="desc">${tr(`Chi phí cố định ${meso(s.sim.cost.min)}: kế hoạch chỉ dùng sớ 100%.`, `A fixed ${meso(s.sim.cost.min)}: the plan only uses 100% scrolls.`)}${plan.budget ? ` ${plan.budget >= s.sim.cost.min ? tr("Nằm trong ngân sách.", "Within the budget.") : tr("Vượt ngân sách.", "Over the budget.")}` : ""}</p></div></div></div>`;
  }
  const W = 640;
  const H = 220;
  const L = 44;
  const R = 16;
  const T = 12;
  const B = 34;
  const bud = plan.budget && plan.budget > 0 && plan.budget <= s.sim.cost.max * 2 ? plan.budget : 0;
  const maxX = Math.max(s.sim.cost.max, bud) * 1.04;
  const x = (v: number) => L + ((W - L - R) * v) / maxX;
  const y = (p: number) => T + (H - T - B) * (1 - p);
  let d = "";
  for (const [i, pt] of pts.entries()) d += `${i ? "L" : "M"}${x(pt.cost).toFixed(1)},${y(pt.p).toFixed(1)}`;
  const area = `${d}L${x(pts[pts.length - 1]!.cost).toFixed(1)},${y(0)}L${x(0)},${y(0)}Z`;
  const ticksX = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxX);
  const ticksY = [0, 0.25, 0.5, 0.75, 1];
  const budget = bud > 0 ? bud : null;
  const pAtBudget = budget ? (pts.filter((pt) => pt.cost <= budget).pop()?.p ?? 0) : null;
  const bands = pts.map((pt, i) => {
    const x0 = i ? (x(pts[i - 1]!.cost) + x(pt.cost)) / 2 : L;
    const x1 = i < pts.length - 1 ? (x(pt.cost) + x(pts[i + 1]!.cost)) / 2 : W - R;
    return `<rect class="hit" x="${x0.toFixed(1)}" y="${T}" width="${Math.max(1, x1 - x0).toFixed(1)}" height="${H - T - B}" data-tip="${esc(tr(`Tiêu ≤ ${meso(pt.cost)}: đạt mốc ${prob(pt.p)}`, `Spent ≤ ${meso(pt.cost)}: goal reached ${prob(pt.p)}`))}"></rect>`;
  }).join("");
  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Tiêu bao nhiêu thì đạt mốc?", "How much until the goal?")}</h2>
        <p class="desc">${tr("Tỉ lệ số lần đã đạt mốc khi tiêu tới mức meso đó (cách đập đang xem).", "Share of runs that have reached the goal by the time that much meso is spent (strategy shown).")}</p></div></div>
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tr("Đường chi phí tích luỹ", "Cumulative cost curve"))}">
        ${ticksY.map((p) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}"/><text class="tick" x="${L - 6}" y="${y(p) + 4}" text-anchor="end">${Math.round(p * 100)}%</text>`).join("")}
        <line class="axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
        ${ticksX.map((v) => `<text class="tick" x="${x(v)}" y="${H - B + 18}" text-anchor="middle">${meso(v)}</text>`).join("")}
        <path class="area" d="${area}"/>
        <path class="series" d="${d}"/>
        ${budget ? `<line class="ref" x1="${x(budget)}" x2="${x(budget)}" y1="${T}" y2="${y(0)}"/><text class="ref-label" x="${Math.min(x(budget) + 6, W - R - 150)}" y="${T + 12}">${esc(tr(`Ngân sách ${meso(budget)} · ${prob(pAtBudget ?? 0)}`, `Budget ${meso(budget)} · ${prob(pAtBudget ?? 0)}`))}</text>` : ""}
        ${bands}
      </svg>
      <div class="chart-legend"><span><span class="key"></span>${tr("Đã đạt mốc", "Goal reached")}</span>${budget ? `<span><span class="key ref"></span>${tr("Ngân sách", "Budget")}</span>` : plan.budget ? `<span>${tr(`Ngân sách ${meso(plan.budget)} nằm ngoài khung (dư nhiều).`, `Budget ${meso(plan.budget)} is off the chart (plenty).`)}</span>` : ""}</div>
      <div class="table-wrap" style="margin-top:12px"><table class="dt compact">
        <thead><tr><th scope="col">${tr("Mốc chi phí (lần đạt)", "Cost (successful runs)")}</th><th scope="col" class="num">${tr("Ít nhất", "Lowest")}</th><th scope="col" class="num">${tr("Giữa", "Median")}</th><th scope="col" class="num">3/4</th><th scope="col" class="num">9/10</th><th scope="col" class="num">${tr("Nhiều nhất", "Highest")}</th></tr></thead>
        <tbody><tr><th scope="row">Meso</th><td class="num">${meso(s.sim.cost.min)}</td><td class="num">${meso(s.sim.cost.p50)}</td><td class="num">${meso(s.sim.cost.p75)}</td><td class="num">${meso(s.sim.cost.p90)}</td><td class="num">${meso(s.sim.cost.max)}</td></tr></tbody>
      </table></div>
    </div>`;
}

function milestonesCard(v: Computed, axis: string): string {
  if (!v.milestones.length) return "";
  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Bảng mốc", "Goal ladder")}</h2>
        <p class="desc">${tr(`Mỗi mốc số lần dùng cần thêm bao nhiêu và tốn bao nhiêu (độ chắc: ${confLabel(plan.conf).toLowerCase()}). Bấm một dòng để chọn mốc đó.`, `What each cast count needs and costs (how sure: ${confLabel(plan.conf).toLowerCase()}). Click a row to pick that goal.`)}</p></div></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Bảng mốc", "Goal ladder"))}"><table class="dt clickable">
        <thead><tr><th scope="col">${tr("Mốc", "Goal")}</th><th scope="col" class="num">${tr("Lúc này", "Now")}</th><th scope="col" class="num">${tr("Cần thêm", "Needed")} <span class="unit">(${axis})</span></th><th scope="col" class="num">${tr("Khả năng tối đa", "Best chance")}</th><th scope="col" class="num">${tr("Meso (tiết kiệm)", "Meso (cheapest)")}</th>${plan.budget ? `<th scope="col" class="num">${tr("Trong ngân sách", "Within budget")}</th>` : ""}</tr></thead>
        <tbody>${v.milestones.map(({ casts, req, q }) => `
          <tr data-casts="${casts}" class="${casts === v.target ? "sel" : ""}" tabindex="0">
            <th scope="row">${tr(`Hạ trong ${casts} lần`, `Kill within ${casts}`)}${casts === v.target ? ` <span class="tag brand">${tr("đang chọn", "selected")}</span>` : ""}</th>
            <td class="num">${prob(req.pNow)}</td>
            <td class="num">${Number.isFinite(req.need) ? n1(req.need) : "–"}</td>
            <td class="num">${q ? prob(q.p) : req.need <= 0 ? "100%" : "–"}</td>
            <td class="num">${q && q.p > 0 ? `${meso(q.cheapCost)}${q.cheapP < 0.9 - 1e-6 ? ` <span class="muted small">(${prob(q.cheapP)})</span>` : ""}` : "–"}</td>
            ${plan.budget ? `<td class="num">${q?.budgetP != null ? prob(q.budgetP) : "–"}</td>` : ""}
          </tr>`).join("")}</tbody>
      </table></div>
    </div>`;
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

function pricesCard(data: GameData, v: Computed, axis: string): string {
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
        <p class="desc">${marketLine} ${tr(`Giá dùng = trung bình các nguồn có số; giá nhập tay cũ hơn ${STALE_DAYS} ngày so với giá tự động thì hiện mờ và không tính. Sửa trực tiếp được; giá sửa lưu trên trình duyệt này. Cột cuối: meso cho mỗi +1 ${axis} tương đương (đã tính tỉ lệ thành công) theo mốc đang chọn.`, `Price used = average of the sources that have one; hand-typed prices more than ${STALE_DAYS} days older than the automatic one are greyed out and not counted. You can edit in place; edits stay in this browser. Last column: meso per +1 ${axis} equivalent (success rate included) for the selected goal.`)}</p></div>
        <div class="actions"><button type="button" class="btn" id="copy-prices">${tr("Copy JSON giá nhập tay", "Copy hand-typed price JSON")}</button><button type="button" class="btn" id="reset-prices">${tr("Bỏ giá đã sửa", "Drop my edits")}</button></div></div>
      <output id="price-msg" class="hint"></output>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Giá sớ", "Scroll prices"))}"><table class="dt sticky-first">
        <thead><tr><th scope="col">${tr("Sớ", "Scroll")}</th><th scope="col">${tr("Món", "Item")}</th><th scope="col" class="num">${tr("Tỉ lệ", "Success")}</th><th scope="col">${tr("Cộng", "Adds")}</th>
          <th scope="col" class="num"><a href="${esc(MARKET_SOURCE.url)}" target="_blank" rel="noopener">${tr("Giá chợ (tự động)", "Market (auto)")}</a></th>
          ${manual.map((x) => `<th scope="col" class="num"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a></th>`).join("")}<th scope="col" class="num">${tr("Giá dùng", "Price used")}</th><th scope="col" class="num">${tr(`Meso / +1 ${axis}`, `Meso / +1 ${axis}`)}</th></tr></thead>
        <tbody>${rows.map((s) => {
          const entry = prices[String(s.id)] ?? {};
          const { avg, used } = averagePrice(entry, SOURCE_IDS);
          const eq = gainEq(s.gain, v.req.weights) * (s.successRate / 100);
          const per = avg !== null && eq > 1e-6 ? avg / eq : null;
          const where = typeof entry.where === "string" ? entry.where : "";
          const onlyManual = used.length === 1 && used[0] !== MARKET_ID && used[0] !== "npc";
          return `<tr class="${s.destroyRate > 0 ? "dim" : ""}">
            <td class="name"><span class="namecell">${iconOf(withTwinIcon(s, v.scrolls), 24)}${esc(s.name)}${s.accountShared ? ` <span class="tag brand" data-tip="${esc(where)}" tabindex="0">NPC</span>` : ""}</span></td>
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
  void data;
}

function notesCard(v: Computed): string {
  const w = Object.entries(v.req.weights).filter(([k, x]) => k !== v.req.axis && (x ?? 0) > 0);
  const axis = v.req.axis === "incMAD" ? "M.ATK" : "W.ATK";
  return `
    <div class="card">
      <div class="card-head"><div><h2>${tr("Cách trang tính", "How the planner works")}</h2></div></div>
      <ul class="small" style="margin:0;padding-left:18px;line-height:1.7">
        <li>${tr(`Mốc "${confLabel(v.req.conf).toLowerCase()}" = tổng damage của ${v.target} lần dùng đạt HP quái với xác suất đó, tính chính xác từ phân bố damage.`, `Goal "${confLabel(v.req.conf).toLowerCase()}" = the total damage of ${v.target} casts reaches the monster's HP with that chance, computed exactly from the damage distribution.`)}</li>
        <li>${tr(`Quy đổi cho mốc này (đo ở nửa đường tới mốc)`, `Conversions for this goal (measured halfway to it)`)}: ${w.map(([k, x]) => `1 ${axis} ≈ ${n1(1 / (x as number))} ${GAIN_LABEL[k] ?? k}`).join(" · ") || "–"}.</li>
        <li>${tr("Mỗi slot chọn sớ theo kết quả các lần trước (quy hoạch động), thử mọi thứ tự món đồ. Sớ trượt vẫn mất slot.", "Each slot picks its scroll from the results so far (dynamic programming), trying every item order. A failed scroll still uses the slot.")}</li>
        <li>${tr("Sớ Chaos không vào kế hoạch: nổ đồ làm mất luôn chỉ số đã đập trên món đó.", "Chaos scrolls are left out: a destroyed item loses everything already scrolled on it.")}</li>
        <li>${tr(`Giá: median giá bán gần đây từ maplestory-classic.com (tự cập nhật mỗi ngày), cộng giá nhập tay còn mới (trong ${STALE_DAYS} ngày). Tỉ lệ sớ theo dữ liệu client (OSMS) và NiaDB.`, `Prices: median of recent sales from maplestory-classic.com (updated daily), plus hand-typed prices that are still fresh (within ${STALE_DAYS} days). Scroll rates from the client data (OSMS) and NiaDB.`)}</li>
        <li class="muted">${tr(`Tính trong ${n0(v.ms)} ms.`, `Computed in ${n0(v.ms)} ms.`)}</li>
      </ul>
    </div>`;
}

function wire(out: HTMLElement, data: GameData): void {
  out.querySelectorAll<HTMLButtonElement>("[data-strat]").forEach((b) => on(b, "click", () => setPlan({ strategy: b.dataset.strat as Strategy["key"] })));
  out.querySelectorAll<HTMLTableRowElement>("tr[data-casts]").forEach((tr_) => {
    const pick = () => setPlan({ casts: Number(tr_.dataset.casts) });
    on(tr_, "click", pick);
    on(tr_, "keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
  });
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
  out.querySelectorAll<HTMLAnchorElement>("[data-goto]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    out.querySelector(`#${a.dataset.goto}`)?.scrollIntoView({ behavior: "smooth" });
  }));
  void data;
}
