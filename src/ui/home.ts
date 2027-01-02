// Home page: what the site does, your character at a glance, and a way into each tab.

import { castsAtConfidence, computeAttack, getRuleset, hitModel } from "../engine";
import type { GameData } from "../data";
import { tr } from "../i18n";
import { buildReady, currentJob, currentMonster, currentSkill, currentSpec, missingFields, state, toCharacter, toMonster } from "./calc";
import { esc, iconOf, n0, prob, shortDate, timeAgo } from "./dom";

export type GoTo = (tab: "calc" | "planner" | "monsters" | "formulas" | "patches" | "sources" | "about") => void;

export function renderHome(root: HTMLElement, data: GameData, go: GoTo): void {
  const ready = buildReady();
  const monster = currentMonster(data);
  const skill = currentSkill(data);
  let quick = "";
  if (ready) {
    const rs = getRuleset(state.ruleset);
    const c = toCharacter(data);
    const mob = toMonster(monster);
    const spec = currentSpec(data);
    const r = computeAttack(c, mob, rs, spec);
    const m = hitModel(c, mob, rs, spec);
    if (r.ok && m) {
      const casts = castsAtConfidence(m, Math.max(1, monster.hp), 0.9);
      quick = `
        <div class="kpis" style="margin-top:12px">
          <div class="kpi"><span class="label">${tr("Damage TB mỗi hit", "Avg damage per hit")}</span><span class="value">${n0(r.main.perHit.expected)}</span><span class="sub">${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))}</span></div>
          <div class="kpi accent"><span class="label">${tr(`Hạ ${monster.name}`, `To kill ${monster.name}`)}</span><span class="value">${Number.isFinite(casts) ? `${casts}<small>${tr("lần", casts === 1 ? "cast" : "casts")}</small>` : tr("trượt", "misses")}</span><span class="sub">${tr("9/10 con", "9 in 10 kills")}${r.main.hitRate < 1 ? ` · ${tr(`trúng ${prob(r.main.hitRate)}`, `${prob(r.main.hitRate)} hit`)}` : ""}</span></div>
        </div>`;
    }
  }
  const job = currentJob();
  const card = (tab: Parameters<GoTo>[0], img: string, title: string, text: string) => `
    <button type="button" class="feature" data-go="${tab}">
      <span class="fimg">${img}</span>
      <span class="ftext"><b>${esc(title)}</b><span>${esc(text)}</span></span>
      <span class="farrow" aria-hidden="true">→</span>
    </button>`;
  const anySkill = (skill ?? data.skills.find((s) => s.attack && s.img)) ?? null;
  const scroll = data.scrolls.find((s) => s.id === 2040801) ?? data.scrolls[0];
  const mush = data.monsters.find((m) => m.id === 9) ?? monster;
  const weapon = data.weapons.find((w) => w.type === state.weapon && w.img) ?? data.weapons.find((w) => w.img);
  const latestPatch = data.patches[0]; // newest first
  const mk = data.market;

  root.innerHTML = `
    <section class="hero card">
      <div class="hero-text">
        <div class="eyebrow">MapleStory Classic World · Global</div>
        <h2>${tr("Biết trước đánh mấy lần thì hạ quái, và cần đập sớ gì để nhanh hơn", "Know how many casts a monster takes, and which scrolls make it fewer")}</h2>
        <p>${tr("Nhập chỉ số trong bảng nhân vật, chọn skill và quái: web tính damage mỗi hit, xác suất hạ trong N lần, quy đổi chỉ số, rồi tìm cách đập sớ rẻ nhất theo giá chợ.", "Enter your stat window numbers, pick a skill and a monster: the page works out damage per hit, the chance to kill in N casts and stat conversions, then finds the cheapest scrolls at market prices.")}</p>
        <div class="actions">
          <button type="button" class="btn primary" data-go="calc">${ready ? tr("Mở tab Tính damage", "Open the Damage tab") : tr("Nhập nhân vật", "Enter your character")} →</button>
          <button type="button" class="btn" data-go="planner">${tr("Kế hoạch sớ", "Scroll planner")}</button>
        </div>
      </div>
      <div class="hero-side">
        ${ready
          ? `<div class="eyebrow">${tr("Nhân vật đã lưu", "Your saved character")}</div>
             <p class="who"><b>${esc(job.label)}</b> · Lv ${state.level} · ${tr("đánh", "vs")} ${esc(monster.name)}</p>
             ${quick}`
          : `<div class="eyebrow">${tr("Bắt đầu", "Start here")}</div>
             <p class="who">${tr("Chưa có nhân vật trên trình duyệt này.", "No character saved in this browser yet.")}</p>
             <p class="hint">${tr("Còn thiếu", "Missing")}: ${missingFields().map(esc).join(", ")}</p>`}
      </div>
    </section>

    <div class="features">
      ${card("calc", anySkill ? iconOf(anySkill, 40) : "", tr("Tính damage", "Damage"), tr("Damage mỗi hit, xác suất hạ trong N lần, so vũ khí cũ với mới, lưu nhiều nhân vật.", "Damage per hit, chance to kill in N casts, old against new weapon, several characters."))}
      ${card("planner", scroll ? iconOf(scroll, 40) : "", tr("Kế hoạch sớ", "Scroll planner"), tr("Ép sớ gì cho mạnh nhất với số meso bạn có; muốn hạ trong 1, 2, 3 lần thì cần gì.", "The strongest scrolls for your meso, and what a kill within 1, 2 or 3 casts takes."))}
      ${card("monsters", mush ? iconOf(mush, 40) : "", tr("Quái", "Monsters"), tr("Lọc theo level, map, nguyên tố; xem số lần hạ và EXP mỗi lần dùng.", "Filter by level, map and element; see casts per kill and EXP per cast."))}
      ${card("formulas", weapon ? iconOf(weapon, 40) : "", tr("Công thức", "Formulas"), tr("Công thức damage, hệ số vũ khí, bảng quy đổi theo nghề.", "Damage formulas, weapon multipliers, conversions by job."))}
      ${card("patches", `<span class="ficon" aria-hidden="true">Δ</span>`, "Patch notes", tr("Những gì đổi trong dữ liệu game qua từng bản.", "What changed in the game data, build by build."))}
      ${card("about", `<span class="ficon" aria-hidden="true">i</span>`, tr("Giới thiệu", "About"), tr("Web này là gì, tính thế nào, giới hạn và nguồn dữ liệu.", "What this is, how it computes, its limits and its data."))}
    </div>

    <div class="card fresh">
      <span>${tr("Dữ liệu game", "Game data")}: ${esc(shortDate(data.meta.dataUpdatedAt))}, build <code>${esc(data.meta.clientBuild.slice(0, 8))}</code></span>
      ${mk ? `<span>${tr("Giá chợ", "Market prices")}: ${esc(shortDate(mk.updatedAt))} (${esc(timeAgo(mk.updatedAt))})</span>` : ""}
      ${latestPatch ? `<span>${tr("Patch mới nhất", "Latest patch")}: ${esc(latestPatch.label)}</span>` : ""}
    </div>`;

  root.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go as Parameters<GoTo>[0])));
}
