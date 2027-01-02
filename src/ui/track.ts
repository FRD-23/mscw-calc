// The bar that follows the reader on every tab: casts to kill and damage per hit
// of the current character against the current monster. Phones show those two at
// the bottom and unfold the rest on a tap; wide screens show one line on top.

import { breakdown, castsAtConfidence, computeAttack, displayAttackRange, getRuleset, hitModel, type Roll, type Span } from "../engine";
import { mainStat } from "../classes";
import type { GameData } from "../data";
import { tr } from "../i18n";
import { buildReady, characterName, currentJob, currentMonster, currentSkill, currentSpec, state, toCharacter, toMonster } from "./calc";
import { esc, iconOf, n0, prob } from "./dom";
import { on } from "./paint";

let open = false;
let note: string | null = null; // the planner's own line

export function setTrackNote(text: string | null): void {
  note = text;
  const el = document.getElementById("track-note");
  if (el) { el.textContent = text ?? ""; el.hidden = !text; }
}

export function renderTrack(data: GameData, tab: string, go: (tab: "calc" | "monsters", section?: string) => void): void {
  const el = document.getElementById("track")!;
  const r = buildReady() ? computeAttack(toCharacter(data), toMonster(currentMonster(data)), getRuleset(state.ruleset), currentSpec(data)) : null;
  const shown = !!r?.ok;
  el.hidden = !shown;
  document.body.classList.toggle("tracked", shown);
  if (!r?.ok) return;
  const rs = getRuleset(state.ruleset);
  const c = toCharacter(data);
  const monster = currentMonster(data);
  const skill = currentSkill(data);
  const magic = skill?.kind === "magic";
  const main = magic ? "INT" : mainStat(currentJob());
  const a = r.main;
  const m = hitModel(c, toMonster(monster), rs, currentSpec(data))!;
  const casts = castsAtConfidence(m, Math.max(1, monster.hp), 0.9);
  const range = magic ? null : displayAttackRange(c, rs);
  const castsText = Number.isFinite(casts) ? tr(`${n0(casts)} lần`, casts === 1 ? "1 cast" : `${n0(casts)} casts`) : tr("không trúng", "no hits");
  const dmg = tr(`TB ${n0(a.perHit.expected)}/hit`, `avg ${n0(a.perHit.expected)}/hit`);
  const b = breakdown(c, toMonster(monster), rs, currentSpec(data));
  const span = (pick: (r: Roll) => Span) => (b ? `${n0(Math.min(...b.rolls.map((r) => pick(r).min)))}–${n0(Math.max(...b.rolls.map((r) => pick(r).max)))}` : "");
  const plain = b && b.critRate < 1 ? `<span>${tr("Thường", "Plain")} <b>${span((r) => r.normal)}</b></span>` : "";
  const crit = b && b.critRate > 0 ? `<span>Crit <b>${span((r) => r.crit)}</b></span>` : "";
  const cell = (label: string, value: string, cls = "") => `<div class="${cls}"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const cells = [
    cell("Level", String(c.level), "extra"), cell(main, n0(c.stats[main])),
    cell(magic ? "M.ATK" : "W.ATK", n0(magic ? c.totalMatk : c.totalWatk)),
    range ? cell("ATTACK", `${n0(range.min)}–${n0(range.max)}`) : "",
    cell(tr("Trúng", "Hit"), prob(a.hitRate)), cell("Crit", `${n0(c.critRatePct)}%`, "extra"),
  ].join("");
  const target = tab === "calc" ? "results" : tab === "planner" ? "pl-results" : null;
  el.className = open ? "trackbar open" : "trackbar";
  el.innerHTML = `
    <button type="button" class="track-main" id="track-main" aria-expanded="${open}" aria-controls="track-more">
      ${iconOf(monster, 32)}
      <span class="who"><b>${esc(monster.name)}</b><small>${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))}</small></span>
      <span class="nums"><b>${esc(castsText)}</b><small>${esc(dmg)}</small></span>
      <svg class="chev" width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 8l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2"/></svg>
    </button>
    <p class="track-note" id="track-note"${note && tab === "planner" ? "" : " hidden"}>${esc(note ?? "")}</p>
    <div class="track-more" id="track-more">
      ${state.name.trim() ? `<p class="track-name">${esc(characterName())}</p>` : ""}
      <p class="track-range">${plain}${crit}<span class="both">${tr("Thấp–cao", "Low–high")} <b>${n0(a.perHit.min)}–${n0(a.perHit.maxCrit)}</b></span><button type="button" id="track-how">${tr("Cách tính", "How")}</button></p>
      <dl>${cells}</dl>
      <div class="track-go">
        ${target ? `<button type="button" id="track-results">${tab === "calc" ? tr("Kết quả", "Results") : tr("Kế hoạch", "The plan")}</button>` : ""}
        ${tab === "calc" ? "" : `<button type="button" id="track-edit">${tr("Sửa chỉ số", "Edit stats")}</button>`}
        ${tab === "monsters" ? "" : `<button type="button" id="track-mob">${tr("Đổi quái", "Change monster")}</button>`}
      </div>
    </div>`;
  const leave = (fn: () => void) => () => { open = false; el.classList.remove("open"); document.getElementById("track-main")?.setAttribute("aria-expanded", "false"); fn(); };
  on(el.querySelector("#track-main"), "click", () => {
    open = !open;
    el.classList.toggle("open", open);
    el.querySelector("#track-main")!.setAttribute("aria-expanded", String(open));
  });
  on(el.querySelector("#track-results"), "click", leave(() => document.getElementById(target!)?.scrollIntoView({ behavior: "smooth" })));
  on(el.querySelector("#track-how"), "click", leave(() => { if (tab !== "calc") go("calc", "explain"); else document.getElementById("explain")?.scrollIntoView({ behavior: "smooth" }); }));
  on(el.querySelector("#track-edit"), "click", leave(() => go("calc")));
  on(el.querySelector("#track-mob"), "click", leave(() => go("monsters")));
}
