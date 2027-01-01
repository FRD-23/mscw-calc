import { castsAtConfidence, computeAttack, expToNext, getRuleset, hitModel, meanCasts, resolveOverride } from "../engine";
import { specialMonsterIds, type GameData, type Monster } from "../data";
import { tr } from "../i18n";
import { buildReady, currentSkill, currentSpec, setState, state, toCharacter, toMonster } from "./calc";
import { compact, elementTag, esc, iconOf, n0, n1, prob } from "./dom";
import { on, paint, rerenderSoon } from "./paint";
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
let targets = saved?.targets ?? 1; // monsters hit per cast, for EXP
let panelOpen = saved?.open ?? false; // phones: the filters are unfolded
const ELEMENTS = ["Fire", "Ice", "Lightning", "Poison", "Holy"];
const regionOf = (map: string) => map.split(":")[0]!.trim();

interface Row { m: Monster; best: number; worst: number; c90: number; mean: number; expPerCast: number; hit: number }
// Exact maths per monster: cached per build, so typing in the search box stays instant.
let cache: { key: string; rows: Map<number, Row | null> } | null = null;

export function renderMonsters(root: HTMLElement, data: GameData, goToCalc: () => void): void {
  saveView({ monsters: { query, minLv, maxLv, sortKey, sortDir, hideBoss, region, weak, maxCasts, hideVariants, undead: undeadOnly, targets, open: panelOpen } });
  const needle = query.trim().toLowerCase().replace(/\s+/g, " ");
  const special = specialMonsterIds(data.monsters);
  const all = data.monsters.filter((m) => m.hp > 0);
  const regions = [...new Set(all.flatMap((m) => m.maps.map(regionOf)))].sort();
  const myLevel = state.level ?? null;
  const near: [number, number] | null = myLevel ? [Math.max(1, myLevel - 10), myLevel + 3] : null;
  const isNear = !!near && minLv === near[0] && maxLv === near[1];
  const rs = getRuleset(state.ruleset);
  const c = toCharacter(data);
  const spec = currentSpec(data);
  const skill = currentSkill(data);
  const ready = buildReady();
  const ov = resolveOverride(rs, skill);
  const maxTargets = ov.mobCount ?? skill?.levels[Math.min(skill.levels.length, state.skillLevel) - 1]?.mobCount ?? 1;
  const hits = Math.min(targets, maxTargets);

  const key = JSON.stringify([state, hits]);
  if (!cache || cache.key !== key) cache = { key, rows: new Map() };
  const numbers = (m: Monster): Row | null => {
    let row = cache!.rows.get(m.id);
    if (row !== undefined) return row;
    row = null;
    const mob = toMonster(m);
    const r = ready ? computeAttack(c, mob, rs, spec) : null;
    const model = r?.ok ? hitModel(c, mob, rs, spec) : null;
    if (r?.ok && model) {
      const mean = meanCasts(model, m.hp);
      // Later targets of a piercing skill take less, so they last longer.
      let kills = ov.pierce ? 0 : hits / mean;
      if (ov.pierce) for (let i = 0; i < hits; i++) kills += 1 / (i === spec.targetIndex ? mean : meanCasts(hitModel(c, mob, rs, { ...spec, targetIndex: i })!, m.hp));
      row = { m, ...r.main.castsToKill, c90: castsAtConfidence(model, m.hp, 0.9), mean, expPerCast: m.exp * kills, hit: model.hitRate };
    }
    cache!.rows.set(m.id, row);
    return row;
  };

  const rows = all
    .filter((m) => !hideBoss || !m.isBoss)
    .filter((m) => m.level >= minLv && m.level <= maxLv)
    .filter((m) => !needle || m.name.toLowerCase().includes(needle) || m.maps.some((x) => x.toLowerCase().includes(needle)))
    .filter((m) => !region || m.maps.some((x) => regionOf(x) === region))
    .filter((m) => !weak.length || weak.some((e) => m.elements[e] === "Weak"))
    .filter((m) => !hideVariants || !special.has(m.id))
    .filter((m) => !undeadOnly || m.undead)
    .map((m) => ({ m, k: numbers(m) }))
    .filter((x) => !maxCasts || !ready || (x.k !== null && x.k.c90 <= maxCasts));
  const levelsOn = minLv > 1 || maxLv < 200;
  const filtersOn = [needle, region, weak.length, maxCasts, hideBoss, hideVariants, undeadOnly, levelsOn].filter(Boolean).length;

  type R = (typeof rows)[number];
  const sorters: Record<SortKey, (a: R, b: R) => number> = {
    level: (a, b) => a.m.level - b.m.level,
    hp: (a, b) => a.m.hp - b.m.hp,
    exp: (a, b) => a.m.exp - b.m.exp,
    expPerCast: (a, b) => (a.k?.expPerCast ?? -1) - (b.k?.expPerCast ?? -1),
    casts: (a, b) => (a.k?.c90 ?? 1e9) - (b.k?.c90 ?? 1e9) || (a.k?.mean ?? 0) - (b.k?.mean ?? 0),
    name: (a, b) => a.m.name.localeCompare(b.m.name),
  };
  rows.sort((a, b) => sorters[sortKey](a, b) * sortDir);

  const th = (k: SortKey | null, label: string, num = false) => {
    if (!k) return `<th scope="col"${num ? ' class="num"' : ""}>${label}</th>`;
    const active = k === sortKey;
    return `<th scope="col"${num ? ' class="num"' : ""}${active ? ` aria-sort="${sortDir === 1 ? "ascending" : "descending"}"` : ""}><button type="button" class="sort" data-sort="${k}">${label}${active ? `<span aria-hidden="true">${sortDir === 1 ? "▲" : "▼"}</span>` : ""}</button></th>`;
  };
  // What to hunt at this level: ordinary monsters around it, most EXP per cast first.
  const need = myLevel ? expToNext(myLevel) : null;
  const picks = !ready || !myLevel ? [] : all
    .filter((m) => !m.isBoss && !special.has(m.id) && m.exp > 0 && m.level >= myLevel - 20 && m.level <= myLevel + 10)
    .map((m) => ({ m, k: numbers(m) }))
    .filter((x): x is { m: Monster; k: Row } => !!x.k && x.k.hit > 0)
    .sort((a, b) => b.k.expPerCast - a.k.expPerCast).slice(0, 5);
  const few = (n: number) => (n < 1e4 ? n0(n) : compact(n)); // training dummies take a million casts
  const skillName = esc(skill?.name ?? tr("đánh thường", "basic attack"));
  const toggle = (id: string, checked: boolean, label: string, cls = "") => `<label class="opt adv${cls}"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}>${label}</label>`;

  paint(root, `
  <div class="card">
    <div class="card-head"><div><h2>${tr("Quái", "Monsters")}</h2>
      <details class="howto"><summary>${tr("Cách đọc “Số lần” và “EXP / lần dùng”", "How to read “Casts” and “EXP / cast”")}</summary>
        <p class="desc">${tr(`Tính bằng <b>${skillName}</b> với nhân vật hiện tại. <b>Số lần</b>: số lần dùng để hạ 9/10 con, số nhỏ bên dưới là may nhất – xui nhất, hoặc tỉ lệ đánh trúng nếu bạn có thể trượt. <b>EXP / lần dùng</b>: EXP chia số lần dùng trung bình để hạ${maxTargets > 1 ? `; skill này trúng tới ${maxTargets} con, chọn số con trúng ở ô “Trúng mỗi lần”` : ""}. Chưa tính thời gian đi lại. Bấm một con để mở trong tab Tính damage.`, `Worked out with <b>${skillName}</b> and your current character. <b>Casts</b>: casts that kill 9 in 10, with luckiest – unluckiest below, or your chance to hit if you can miss. <b>EXP / cast</b>: EXP divided by the average casts per kill${maxTargets > 1 ? `; this skill hits up to ${maxTargets} monsters, set how many under “Hit per cast”` : ""}. Walking time is not counted. Click a monster to open it in the Damage tab.`)}</p></details></div></div>
    ${ready ? "" : `<div class="notice warn" style="margin-bottom:12px"><span class="ic">!</span><p>${tr("Chưa có nhân vật nên cột Số lần và EXP / lần dùng để trống. Nhập ở tab Tính damage.", "No character yet, so Casts and EXP / cast are empty. Enter one in the Damage tab.")} <button type="button" class="btn-link" id="to-calc">${tr("Mở tab Tính damage", "Open the Damage tab")}</button></p></div>`}
    ${picks.length ? `<section class="picks" aria-label="${esc(tr("Gợi ý farm", "What to hunt"))}">
      <h3>${tr(`Đáng farm ở Lv ${myLevel}`, `Worth hunting at Lv ${myLevel}`)}</h3>
      <div class="pick-row">${picks.map(({ m, k }) => `<button type="button" class="pick" data-pick="${m.id}">${iconOf(m, 40)}<span><b>${esc(m.name)}</b><small>Lv ${m.level} · ${n1(k.expPerCast)} ${tr("EXP / lần", "EXP / cast")}</small>${need ? `<small>${tr(`${n0(Math.ceil(need / m.exp))} con lên Lv ${myLevel! + 1}`, `${n0(Math.ceil(need / m.exp))} kills to Lv ${myLevel! + 1}`)}</small>` : ""}${k.hit < 1 ? `<small>${tr(`trúng ${prob(k.hit)}`, `${prob(k.hit)} hit`)}</small>` : ""}</span></button>`).join("")}</div>
      <p class="hint">${tr("Xếp theo EXP mỗi lần dùng, quái từ 20 level dưới tới 10 level trên bạn. Map đông hay vắng thì web không biết.", "By EXP per cast, monsters from 20 levels below to 10 above you. The page does not know how crowded a map is.")}</p>
    </section>` : ""}
    <form class="filters${panelOpen ? " open" : ""}" role="search" aria-label="${esc(tr("Lọc quái", "Filter monsters"))}" onsubmit="return false">
      <label class="f grow"><span class="lab">${tr("Tìm", "Search")}</span><input type="search" id="q" placeholder="${esc(tr("Tên quái hoặc map…", "Monster or map name…"))}" value="${esc(query)}"></label>
      <button type="button" class="tgl more-btn" id="more" aria-expanded="${panelOpen}">${tr("Bộ lọc", "Filters")}<span class="n">${filtersOn || ""}</span><svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2"/></svg></button>
      <fieldset class="f lv adv"><legend class="lab">Level</legend><span class="pair"><input type="number" inputmode="numeric" id="minLv" value="${minLv}" min="1" max="200" aria-label="${esc(tr("Level từ", "Level from"))}">–<input type="number" inputmode="numeric" id="maxLv" value="${maxLv}" min="1" max="200" aria-label="${esc(tr("Level đến", "Level to"))}"></span></fieldset>
      ${near ? `<button type="button" class="tgl near" id="near-me" aria-pressed="${isNear}" data-tip="Level ${near[0]}–${near[1]}">${tr("Quanh level bạn", "Near your level")}</button>` : ""}
      <label class="f area adv"><span class="lab">${tr("Khu vực", "Area")}</span><select id="region"><option value="">${tr("Tất cả", "All")}</option>${regions.map((r) => `<option ${r === region ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
      <label class="f kill adv"><span class="lab">${tr("Hạ trong tối đa", "Kill in at most")}</span><span class="unit"><input type="number" inputmode="numeric" id="maxCasts" min="1" max="99" value="${maxCasts ?? ""}" placeholder="${tr("bất kỳ", "any")}" ${ready ? "" : "disabled"} aria-describedby="maxcasts-unit"><span id="maxcasts-unit">${tr("lần", "casts")}</span></span></label>
      ${maxTargets > 1 ? `<label class="f kill adv"><span class="lab">${tr("Trúng mỗi lần", "Hit per cast")}</span><span class="unit"><input type="number" inputmode="numeric" id="targets" min="1" max="${maxTargets}" value="${hits}" aria-describedby="targets-unit"><span id="targets-unit">${tr("con", "mobs")}</span></span></label>` : ""}
      <span class="brk"></span>
      <fieldset class="f weak adv"><legend class="lab">${tr("Yếu nguyên tố", "Weak to")}</legend><span class="seg2">${ELEMENTS.map((e) => `<button type="button" data-weak="${e}" aria-pressed="${weak.includes(e)}">${esc(e)}</button>`).join("")}</span></fieldset>
      ${toggle("hideBoss", hideBoss, tr("Ẩn boss", "Hide bosses"))}
      ${toggle("undead", undeadOnly, tr("Chỉ undead", "Undead only"))}
      ${toggle("hideVariants", hideVariants, tr("Ẩn bản PQ, sự kiện", "Hide PQ and event copies"), " wide")}
      <span class="end"><output aria-live="polite"><b>${rows.length}</b> / ${all.length}<span class="sr-only"> ${tr("quái", "monsters")}</span></output><button type="button" class="reset" id="clear-filters" ${filtersOn ? "" : "disabled"}>${tr("Bỏ lọc", "Clear")}${filtersOn ? ` (${filtersOn})` : ""}</button></span>
    </form>
    <div class="table-wrap mobs" tabindex="0" role="region" aria-label="${esc(tr("Bảng quái", "Monster table"))}">
    <table class="dt clickable mob">
      <thead><tr>${th("name", tr("Tên", "Name"))}${th("level", "Lv", true)}${th("hp", "HP", true)}${th(null, "WDEF", true)}${th(null, "MDEF", true)}${th(null, "AVOID", true)}${th("exp", "EXP", true)}${th("casts", tr("Số lần", "Casts"), true)}${th("expPerCast", tr("EXP / lần", "EXP / cast"), true)}${th(null, tr("Nguyên tố", "Elements"))}${th(null, tr("Xuất hiện ở", "Found in"))}</tr></thead>
      <tbody>
      ${rows.map(({ m, k }) => `
        <tr data-id="${m.id}" class="${m.id === state.monsterId ? "sel" : ""}" tabindex="0">
          <td class="name"><span class="namecell">${iconOf(m, 32)}<span>${esc(m.name)}${m.isBoss ? ` <span class="tag warn">Boss</span>` : ""}${special.has(m.id) ? ` <span class="tag" data-tip="${esc(tr("Không gặp ở map thường: bản trong PQ hoặc map đặc biệt, boss được triệu hồi, quái sự kiện hoặc quái thử", "Not met on ordinary maps: a party-quest or special-map copy, a summoned boss, an event or a test monster"))}">${tr("đặc biệt", "special")}</span>` : ""}<small class="sub">Lv ${m.level} · HP ${n0(m.hp)}</small></span></span></td>
          <td class="num">${m.level}</td><td class="num">${n0(m.hp)}</td><td class="num">${m.wdef}</td><td class="num">${m.mdef}</td><td class="num">${m.eva}</td><td class="num">${n0(m.exp)}</td>
          <td class="num">${!k ? "–" : k.hit <= 0 ? `<span class="range">${tr("không trúng", "no hits")}</span>` : `<b>${few(k.c90)}</b>${k.hit < 1 ? `<span class="range">${tr(`trúng ${prob(k.hit)}`, `${prob(k.hit)} hit`)}</span>` : k.best === k.worst ? "" : `<span class="range">${few(k.best)}–${few(k.worst)}</span>`}`}</td>
          <td class="num">${k && k.hit > 0 ? `<span data-tip="${esc(hits > 1 ? tr(`${n0(m.exp)} EXP, trúng ${hits} con mỗi lần, con đầu cần trung bình ${n1(k.mean)} lần`, `${n0(m.exp)} EXP, ${hits} monsters hit per cast, the first takes ${n1(k.mean)} casts on average`) : tr(`${n0(m.exp)} EXP ÷ trung bình ${n1(k.mean)} lần dùng để hạ`, `${n0(m.exp)} EXP ÷ ${n1(k.mean)} casts per kill on average`))}">${n1(k.expPerCast)}</span>` : "–"}</td>
          <td class="els">${Object.entries(m.elements).map(([e, v]) => elementTag(e, v)).join(" ")}</td>
          <td class="maps">${esc(m.maps.slice(0, 2).join(" · "))}${m.maps.length > 2 ? ` <span class="muted">+${m.maps.length - 2}</span>` : ""}</td>
        </tr>`).join("")}
      ${rows.length ? "" : `<tr class="none"><td colspan="11">${minLv > maxLv
        ? tr(`Level từ (${minLv}) đang lớn hơn level đến (${maxLv}).`, `“Level from” (${minLv}) is above “level to” (${maxLv}).`)
        : tr("Không có quái nào khớp các bộ lọc đang chọn.", "No monster matches the current filters.")} <button type="button" class="btn-link" id="none-clear">${tr("Bỏ lọc", "Clear filters")}</button></td></tr>`}
      </tbody>
      <caption>${tr("Dữ liệu từ file game (OSMS). Drop rate nằm ở server nên không có.", "Data from the game files (OSMS). Drop rates live on the server, so they are not here.")}</caption>
    </table></div>
  </div>`);

  // the click that ends an edit can also leave this tab: draw only while it is still open
  const redraw = () => { if (root.querySelector("#q")) renderMonsters(root, data, goToCalc); };
  const rerender = () => rerenderSoon(redraw);
  const $$ = (sel: string) => root.querySelector(sel);
  const num = (e: Event, fallback: number) => Math.max(1, Math.round(Number((e.target as HTMLInputElement).value)) || fallback);
  const checked = (e: Event) => (e.target as HTMLInputElement).checked;
  on($$("#to-calc"), "click", goToCalc);
  on($$("#q"), "input", (e) => { query = (e.target as HTMLInputElement).value; rerender(); });
  on($$("#minLv"), "change", (e) => { minLv = num(e, 1); rerender(); });
  on($$("#maxLv"), "change", (e) => { maxLv = num(e, 200); rerender(); });
  on($$("#maxCasts"), "change", (e) => { const v = Number((e.target as HTMLInputElement).value); maxCasts = v > 0 ? Math.round(v) : null; rerender(); });
  on($$("#targets"), "change", (e) => { targets = Math.min(maxTargets, num(e, 1)); rerender(); });
  on($$("#hideBoss"), "change", (e) => { hideBoss = checked(e); rerender(); });
  on($$("#hideVariants"), "change", (e) => { hideVariants = checked(e); rerender(); });
  on($$("#undead"), "change", (e) => { undeadOnly = checked(e); rerender(); });
  on($$("#region"), "change", (e) => { region = (e.target as HTMLSelectElement).value; rerender(); });
  root.querySelectorAll<HTMLButtonElement>("[data-weak]").forEach((b) => on(b, "click", () => {
    const el = b.dataset.weak!;
    weak = weak.includes(el) ? weak.filter((x) => x !== el) : [...weak, el];
    rerender();
  }));
  on($$("#near-me"), "click", () => {
    if (!near) return;
    [minLv, maxLv] = isNear ? [1, 200] : near;
    rerender();
  });
  const clear = () => {
    query = ""; region = ""; weak = []; maxCasts = null; hideBoss = false; hideVariants = false; undeadOnly = false; minLv = 1; maxLv = 200;
    rerender();
  };
  on($$("#clear-filters"), "click", clear);
  on($$("#none-clear"), "click", clear);
  on($$("#more"), "click", () => { panelOpen = !panelOpen; rerender(); });
  root.querySelectorAll<HTMLButtonElement>("button.sort").forEach((b) => on(b, "click", () => {
    const k = b.dataset.sort as SortKey;
    if (k === sortKey) sortDir = sortDir === 1 ? -1 : 1;
    else { sortKey = k; sortDir = k === "exp" || k === "expPerCast" ? -1 : 1; }
    rerender();
  }));
  root.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) => on(b, "click", () => { setState({ monsterId: Number(b.dataset.pick) }); goToCalc(); }));
  root.querySelectorAll<HTMLTableRowElement>("tbody tr[data-id]").forEach((row) => {
    const open = () => { setState({ monsterId: Number(row.dataset.id) }); goToCalc(); };
    on(row, "click", open);
    on(row, "keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); open(); } });
  });
}
