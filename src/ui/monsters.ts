import { castsAtConfidence, computeAttack, getRuleset, hitModel, killChance, type HitModel } from "../engine";

/** Average number of casts per kill: sum over n of P(still alive after n casts). */
function meanCasts(model: HitModel, hp: number): number {
  let mean = 1;
  for (let n = 1; n <= 80; n++) {
    const p = killChance(model, hp, n);
    mean += 1 - p;
    if (p > 0.99999) break;
  }
  return mean;
}
import type { GameData, Monster } from "../data";
import { tr } from "../i18n";
import { buildReady, currentSkill, currentSpec, setState, state, toCharacter, toMonster } from "./calc";
import { esc, iconOf, n0, n1 } from "./dom";
import { saveView, view } from "./view";

type SortKey = "level" | "hp" | "exp" | "expPerCast" | "casts" | "name";
const SORT_KEYS: SortKey[] = ["level", "hp", "exp", "expPerCast", "casts", "name"];
const saved = view().monsters;
let query = saved?.query ?? "";
let minLv = saved?.minLv ?? 1;
let maxLv = saved?.maxLv ?? 200;
let sortKey: SortKey = SORT_KEYS.includes(saved?.sortKey as SortKey) ? (saved!.sortKey as SortKey) : "level";
let sortDir: 1 | -1 = saved?.sortDir ?? 1;
let hideBoss = saved?.hideBoss ?? false;
let region = saved?.region ?? "";
let weak: string[] = saved?.weak ?? [];
let maxCasts: number | null = saved?.maxCasts ?? null;
let hideVariants = saved?.hideVariants ?? false;
let undeadOnly = saved?.undead ?? false;
const ELEMENTS = ["Fire", "Ice", "Lightning", "Poison", "Holy"];
const regionOf = (map: string) => map.split(":")[0]!.trim();
// casts-at-90% is exact maths per monster: cache it per build so typing in the
// search box stays instant.
let castsCache: { key: string; map: Map<number, { c90: number; mean: number } | null> } | null = null;

export function renderMonsters(root: HTMLElement, data: GameData, goToCalc: () => void): void {
  saveView({ monsters: { query, minLv, maxLv, sortKey, sortDir, hideBoss, region, weak, maxCasts, hideVariants, undead: undeadOnly } });
  const regions = [...new Set(data.monsters.filter((m) => m.hp > 0).flatMap((m) => m.maps.map(regionOf)))].sort();
  const myLevel = state.level ?? null;
  const rs = getRuleset(state.ruleset);
  const c = toCharacter(data);
  const spec = currentSpec(data, { simulate: false });
  const skill = currentSkill(data);
  const ready = buildReady();
  const key = JSON.stringify(state);
  if (!castsCache || castsCache.key !== key) castsCache = { key, map: new Map() };
  const cache = castsCache.map;

  const rows = data.monsters
    .filter((m) => m.hp > 0)
    .filter((m) => !hideBoss || !m.isBoss)
    .filter((m) => m.level >= minLv && m.level <= maxLv)
    .filter((m) => !query || m.name.toLowerCase().includes(query) || m.maps.some((x) => x.toLowerCase().includes(query)))
    .filter((m) => !region || m.maps.some((x) => regionOf(x) === region))
    .filter((m) => !weak.length || weak.some((e) => m.elements[e] === "Weak"))
    .filter((m) => !hideVariants || !m.duplicateName)
    .filter((m) => !undeadOnly || m.undead)
    .map((m) => {
      const mob = toMonster(m);
      if (!ready) return { m, casts: null, casts90: null, meanCasts: null, expPerCast: null };
      const r = computeAttack(c, mob, rs, spec);
      let k = cache.get(m.id);
      if (k === undefined) {
        const model = r.ok ? hitModel(c, mob, rs, spec) : null;
        k = model && m.hp / Math.max(1, (r.ok ? r.main.perCast.expected : 1)) <= 40
          ? { c90: castsAtConfidence(model, m.hp, 0.9), mean: meanCasts(model, m.hp) } : null;
        cache.set(m.id, k);
      }
      return { m, casts: r.ok ? r.main.castsToKill : null, casts90: k?.c90 ?? null, meanCasts: k?.mean ?? null, expPerCast: k ? m.exp / k.mean : null };
    })
    .filter((x) => !maxCasts || !ready || (x.casts90 !== null && x.casts90 <= maxCasts));
  const filtersOn = [query, region, weak.length, maxCasts, hideBoss, hideVariants, undeadOnly, minLv > 1, maxLv < 200].filter(Boolean).length;

  const sorters: Record<SortKey, (a: (typeof rows)[number], b: (typeof rows)[number]) => number> = {
    level: (a, b) => a.m.level - b.m.level,
    hp: (a, b) => a.m.hp - b.m.hp,
    exp: (a, b) => a.m.exp - b.m.exp,
    expPerCast: (a, b) => (a.expPerCast ?? -1) - (b.expPerCast ?? -1),
    casts: (a, b) => (a.casts90 ?? a.casts?.worst ?? 1e9) - (b.casts90 ?? b.casts?.worst ?? 1e9),
    name: (a, b) => a.m.name.localeCompare(b.m.name),
  };
  rows.sort((a, b) => sorters[sortKey](a, b) * sortDir);

  const th = (key: SortKey | null, label: string, num = false) => {
    if (!key) return `<th scope="col"${num ? ' class="num"' : ""}>${label}</th>`;
    const on = key === sortKey;
    return `<th scope="col"${num ? ' class="num"' : ""}${on ? ` aria-sort="${sortDir === 1 ? "ascending" : "descending"}"` : ""}><button type="button" class="sort" data-sort="${key}">${label}<span aria-hidden="true">${on ? (sortDir === 1 ? "▲" : "▼") : ""}</span></button></th>`;
  };

  root.innerHTML = `
  <div class="card">
    <div class="card-head"><div><h2>${tr("Quái", "Monsters")}</h2>
      <p class="desc">${tr(`Cột "Số lần" tính bằng <b>${esc(skill?.name ?? "đánh thường")}</b> với build hiện tại: số lần dùng để hạ 9/10 lần (nhanh nhất – chắc chắn). Cột "EXP / lần đánh" = EXP chia số lần đánh trung bình để hạ: số càng cao thì luyện con đó càng nhanh với build này. Bấm một con để mở trong tab Tính damage.`, `The "Casts" column uses <b>${esc(skill?.name ?? "basic attack")}</b> with your current build: casts that kill 9 times in 10 (best – always). "EXP / cast" = EXP divided by the average casts per kill: the higher, the faster you level on it with this build. Click a monster to open it in the Damage tab.`)}</p></div></div>
    ${ready ? "" : `<div class="notice warn" style="margin-bottom:12px"><span class="ic">!</span><p>${tr("Chưa có nhân vật nên cột Số lần và EXP / lần đánh để trống. Nhập ở tab Tính damage.", "No character yet, so Casts and EXP / cast are empty. Enter one in the Damage tab.")} <button type="button" class="btn-link" id="to-calc">${tr("Mở tab Tính damage", "Open the Damage tab")}</button></p></div>`}
    <div class="toolbar">
      <label class="field grow"><span>${tr("Tìm", "Search")}</span><input type="search" id="q" placeholder="${esc(tr("Tên quái hoặc map…", "Monster or map name…"))}" value="${esc(query)}"></label>
      <div class="field"><span>Level</span><span class="lv"><input type="number" inputmode="numeric" id="minLv" value="${minLv}" min="1" max="200" aria-label="${esc(tr("Level từ", "Level from"))}"> – <input type="number" inputmode="numeric" id="maxLv" value="${maxLv}" min="1" max="200" aria-label="${esc(tr("Level đến", "Level to"))}"></span></div>
      ${myLevel ? `<button type="button" class="chip" id="near-me" aria-pressed="${minLv === Math.max(1, myLevel - 10) && maxLv === myLevel + 3}" data-tip="${esc(tr(`Level ${Math.max(1, myLevel - 10)}–${myLevel + 3}`, `Level ${Math.max(1, myLevel - 10)}–${myLevel + 3}`))}">${tr("Quanh level bạn", "Near your level")}</button>` : ""}
      <label class="field"><span>${tr("Khu vực", "Area")}</span><select id="region"><option value="">${tr("Tất cả", "All")}</option>${regions.map((r) => `<option ${r === region ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
      <label class="field"><span>${tr("Hạ trong tối đa", "Kill in at most")}</span><span class="lv"><input type="number" inputmode="numeric" id="maxCasts" min="1" max="99" value="${maxCasts ?? ""}" placeholder="–" ${ready ? "" : "disabled"} aria-describedby="maxcasts-unit"> <span id="maxcasts-unit" class="muted small">${tr("lần", "casts")}</span></span></label>
    </div>
    <div class="toolbar">
      <div class="field"><span>${tr("Yếu nguyên tố", "Weak to")}</span><span class="chips">${ELEMENTS.map((e) => `<button type="button" class="chip el-chip" data-weak="${e}" aria-pressed="${weak.includes(e)}"><span class="el weak">${esc(e)}</span></button>`).join("")}</span></div>
      <label class="check"><input type="checkbox" id="hideBoss" ${hideBoss ? "checked" : ""}> ${tr("Ẩn boss", "Hide bosses")}</label>
      <label class="check"><input type="checkbox" id="hideVariants" ${hideVariants ? "checked" : ""}> ${tr("Ẩn bản PQ / map đặc biệt", "Hide PQ / special-map copies")}</label>
      <label class="check"><input type="checkbox" id="undead" ${undeadOnly ? "checked" : ""}> ${tr("Chỉ undead (Heal gây damage)", "Undead only (Heal hurts them)")}</label>
      ${filtersOn ? `<button type="button" class="btn" id="clear-filters">${tr(`Bỏ lọc (${filtersOn})`, `Clear filters (${filtersOn})`)}</button>` : ""}
    </div>
    <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Bảng quái", "Monster table"))}">
    <table class="dt clickable sticky-first">
      <thead><tr>${th("name", tr("Tên", "Name"))}${th("level", "Lv", true)}${th("hp", "HP", true)}${th(null, "WDEF", true)}${th(null, "MDEF", true)}${th(null, "AVOID", true)}${th("exp", "EXP", true)}${th("expPerCast", tr("EXP / lần đánh", "EXP / cast"), true)}${th(null, tr("Nguyên tố", "Elements"))}${th("casts", tr("Số lần", "Casts"), true)}${th(null, tr("Xuất hiện ở", "Found in"))}</tr></thead>
      <tbody>
      ${rows.map(({ m, casts, casts90, meanCasts: mc, expPerCast }) => `
        <tr data-id="${m.id}" class="${m.id === state.monsterId ? "sel" : ""}" tabindex="0">
          <td class="name"><span class="namecell">${iconOf(m, 32)}<span>${esc(m.name)}${m.isBoss ? ` <span class="tag warn">Boss</span>` : ""}${m.duplicateName ? ` <span class="tag" data-tip="${esc(tr("Cùng tên với quái khác (thường là bản trong PQ/map đặc biệt)", "Same name as another monster (usually a PQ or special-map version)"))}">${tr("bản khác", "variant")}</span>` : ""}</span></span></td>
          <td class="num">${m.level}</td><td class="num">${n0(m.hp)}</td><td class="num">${m.wdef}</td><td class="num">${m.mdef}</td><td class="num">${m.eva}</td><td class="num">${n0(m.exp)}</td><td class="num">${expPerCast !== null && mc !== null ? `<span data-tip="${esc(tr(`${n0(m.exp)} EXP ÷ trung bình ${n1(mc)} lần đánh để hạ`, `${n0(m.exp)} EXP ÷ ${n1(mc)} casts per kill on average`))}" tabindex="0">${n1(expPerCast)}</span>` : "–"}</td>
          <td>${Object.entries(m.elements).map(([k, v]) => `<span class="el ${v.toLowerCase()}">${esc(k)}</span>`).join(" ")}</td>
          <td class="num">${casts ? `<b>${casts90 ?? "–"}</b> <span class="muted">(${casts.best}–${casts.worst})</span>` : "–"}</td>
          <td class="maps">${esc(m.maps.slice(0, 2).join(" · "))}${m.maps.length > 2 ? ` <span class="muted">+${m.maps.length - 2}</span>` : ""}</td>
        </tr>`).join("")}
      </tbody>
      <caption>${tr(`${rows.length} quái. Dữ liệu từ file game (OSMS). Drop rate nằm ở server nên không có.`, `${rows.length} monsters. Data from the game files (OSMS). Drop rates live on the server, so they are not here.`)}</caption>
    </table></div>
  </div>`;

  const rerender = () => renderMonsters(root, data, goToCalc);
  root.querySelector("#to-calc")?.addEventListener("click", goToCalc);
  root.querySelector<HTMLInputElement>("#q")!.addEventListener("input", (e) => {
    query = (e.target as HTMLInputElement).value.trim().toLowerCase();
    const pos = (e.target as HTMLInputElement).selectionStart;
    rerender();
    const q = root.querySelector<HTMLInputElement>("#q")!;
    q.focus();
    q.setSelectionRange(pos, pos);
  });
  root.querySelector<HTMLInputElement>("#minLv")!.addEventListener("change", (e) => { minLv = Number((e.target as HTMLInputElement).value) || 1; rerender(); });
  root.querySelector<HTMLInputElement>("#maxLv")!.addEventListener("change", (e) => { maxLv = Number((e.target as HTMLInputElement).value) || 200; rerender(); });
  root.querySelector<HTMLInputElement>("#hideBoss")!.addEventListener("change", (e) => { hideBoss = (e.target as HTMLInputElement).checked; rerender(); });
  root.querySelector<HTMLInputElement>("#hideVariants")!.addEventListener("change", (e) => { hideVariants = (e.target as HTMLInputElement).checked; rerender(); });
  root.querySelector<HTMLInputElement>("#undead")!.addEventListener("change", (e) => { undeadOnly = (e.target as HTMLInputElement).checked; rerender(); });
  root.querySelector<HTMLSelectElement>("#region")!.addEventListener("change", (e) => { region = (e.target as HTMLSelectElement).value; rerender(); });
  root.querySelector<HTMLInputElement>("#maxCasts")!.addEventListener("change", (e) => { const v = Number((e.target as HTMLInputElement).value); maxCasts = v > 0 ? v : null; rerender(); });
  root.querySelectorAll<HTMLButtonElement>("[data-weak]").forEach((b) => b.addEventListener("click", () => {
    const el = b.dataset.weak!;
    weak = weak.includes(el) ? weak.filter((x) => x !== el) : [...weak, el];
    rerender();
    root.querySelector<HTMLButtonElement>(`[data-weak="${el}"]`)?.focus();
  }));
  root.querySelector("#near-me")?.addEventListener("click", () => {
    if (!myLevel) return;
    const on = minLv === Math.max(1, myLevel - 10) && maxLv === myLevel + 3;
    [minLv, maxLv] = on ? [1, 200] : [Math.max(1, myLevel - 10), myLevel + 3];
    rerender();
  });
  root.querySelector("#clear-filters")?.addEventListener("click", () => {
    query = ""; region = ""; weak = []; maxCasts = null; hideBoss = false; hideVariants = false; undeadOnly = false; minLv = 1; maxLv = 200;
    rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button.sort").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.sort as SortKey;
    if (k === sortKey) sortDir = sortDir === 1 ? -1 : 1;
    else { sortKey = k; sortDir = k === "exp" || k === "expPerCast" ? -1 : 1; }
    rerender();
    root.querySelector<HTMLButtonElement>(`button.sort[data-sort="${k}"]`)?.focus();
  }));
  root.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((row) => {
    const open = () => { setState({ monsterId: Number(row.dataset.id) }); goToCalc(); };
    row.addEventListener("click", open);
    row.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); open(); } });
  });
}

export type { Monster };
