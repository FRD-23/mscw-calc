// "Change weapon" card: the weapon in hand (with its scrolls) against another one
// of the same type, bare or scrolled.

import {
  applyUpgrade, averagePrice, castsAtConfidence, computeAttack, hitModel, killChance, WEAPON_SCROLL_SLOT,
  type AttackSpec, type CharacterInput, type MonsterInput, type Ruleset,
} from "../engine";
import type { GameData, Monster, Weapon } from "../data";
import { tr } from "../i18n";
import { setState, state } from "./calc";
import { delta, esc, iconOf, meso, n0, prob, signed } from "./dom";
import { on } from "./paint";
import { getPrices, SOURCE_IDS } from "./prices";

const lacking = (w: Weapon, c: CharacterInput) => (["STR", "DEX", "INT", "LUK"] as const).filter((k) => (w.req[k] ?? 0) > c.stats[k]).map((k) => `${w.req[k]! - c.stats[k]} ${k}`);

/** Strongest weapon of the type this level and these stats can wear, and the next one up. */
export function weaponSteps(data: GameData, c: CharacterInput, magic: boolean, group: string): { now?: Weapon; next?: Weapon } {
  const power = (w: Weapon) => (magic ? w.matk : w.watk);
  const list = data.weapons.filter((w) => w.type === c.weapon && (!w.classes.length || w.classes.includes(group)));
  const best = (ws: Weapon[]) => [...ws].sort((a, b) => power(b) - power(a) || a.reqLevel - b.reqLevel)[0];
  const wearable = (w: Weapon) => w.reqLevel <= c.level && lacking(w, c).length === 0;
  const now = best(list.filter(wearable));
  const above = list.filter((w) => !wearable(w) && power(w) > (now ? power(now) : 0));
  const nextLevel = Math.min(...above.map((w) => w.reqLevel));
  return { now, next: best(above.filter((w) => w.reqLevel === nextLevel)) };
}


interface Swap { data: GameData; c: CharacterInput; mob: MonsterInput; monster: Monster; rs: Ruleset; spec: AttackSpec; magic: boolean; group: string; target: number }

export function swapCard(x: Swap): string {
  const { data, c, mob, monster, rs, spec, magic } = x;
  const axis = magic ? "M.ATK" : "W.ATK";
  const power = (w: Weapon) => (magic ? w.matk : w.watk);
  const list = data.weapons.filter((w) => w.type === c.weapon && (!w.classes.length || w.classes.includes(x.group)) && power(w) > 0).sort((a, b) => a.reqLevel - b.reqLevel || power(a) - power(b));
  const steps = weaponSteps(data, c, magic, x.group);
  const held = list.find((w) => w.id === state.heldId) ?? steps.now;
  if (!held || list.length < 2) return "";
  const want = list.find((w) => w.id === state.wantId) ?? (steps.next && steps.next.id !== held.id ? steps.next : list.filter((w) => power(w) > power(held))[0]) ?? steps.now ?? held;
  // a typed W.ATK belongs to the weapon it was typed for
  const heldAtk = (held.id === state.heldId ? state.heldAtk : null) ?? power(held);
  const wantAtk = (want.id === state.wantId ? state.wantAtk : null) ?? power(want);
  const at = (d: number) => {
    const ch = applyUpgrade(c, magic ? { label: "", matk: d } : { label: "", watk: d });
    const r = computeAttack(ch, mob, rs, spec);
    const m = hitModel(ch, mob, rs, spec);
    if (!r.ok || !m) return null;
    const hp = Math.max(1, monster.hp);
    return { dmg: r.main.perHit.expected, c90: castsAtConfidence(m, hp, 0.9), p: killChance(m, hp, x.target) };
  };
  const a = at(0);
  const b = at(wantAtk - heldAtk);
  if (!a || !b) return "";
  const field = (id: string, label: string, sel: Weapon, atk: number) => `
    <div class="swap-side">
      <label class="field"><span>${label}</span><span class="with-ico">${iconOf(sel, 32)}<select id="${id}-id">${list.map((w) => `<option value="${w.id}" ${w.id === sel.id ? "selected" : ""}>${esc(w.name)} · lv ${w.reqLevel} · ${power(w)}</option>`).join("")}</select></span></label>
      <label class="field"><span>${axis}</span><input type="number" inputmode="numeric" id="${id}-atk" min="0" max="999" value="${atk}"></label>
    </div>`;
  const casts = (n: number) => tr(`${n0(n)} lần`, n === 1 ? "1 cast" : `${n0(n)} casts`);
  const row = (label: string, va: string, vb: string, d: number, text: string, better: "up" | "down") => `<tr><th scope="row">${esc(label)}</th><td class="num">${va}</td><td class="num">${vb}</td><td class="num">${delta(d, text, better)}</td></tr>`;
  const diff = wantAtk - heldAtk;
  const pts = Math.round(b.p * 100) - Math.round(a.p * 100); // as the two numbers beside it read
  const lack = lacking(want, c);
  const tooLow = want.reqLevel > c.level;
  // The surest way to catch up: every free slot with the 100% attack scroll.
  const sure = data.scrolls.filter((s) => s.slot === WEAPON_SCROLL_SLOT[c.weapon] && s.successRate === 100 && !s.accountShared && (s.gain[magic ? "incMAD" : "incWAT"] ?? 0) > 0)
    .map((s) => ({ s, price: averagePrice(getPrices()[String(s.id)], SOURCE_IDS).avg })).find((y) => y.price !== null);
  const full = sure && want.slots > 0 ? { atk: power(want) + want.slots * sure.s.gain[magic ? "incMAD" : "incWAT"]!, cost: want.slots * sure.price! } : null;
  const notes = [
    tooLow || lack.length ? `<li>${tr("Chưa đeo được", "Cannot be worn yet")}: ${[tooLow ? tr(`cần lv ${want.reqLevel}`, `needs lv ${want.reqLevel}`) : "", lack.length ? tr(`thiếu ${lack.join(", ")}`, `${lack.join(", ")} short`) : ""].filter(Boolean).join(", ")}.</li>` : "",
    full ? `<li>${tr(`Ép kín ${want.slots} slot bằng sớ 100% (khoảng ${meso(full.cost)}) thì ${esc(want.name)} lên ${full.atk} ${axis}.`, `${want.slots} slots of 100% scrolls (about ${meso(full.cost)}) bring ${esc(want.name)} to ${full.atk} ${axis}.`)}${full.atk !== wantAtk ? ` <button type="button" class="btn-link" id="swap-full" data-v="${full.atk}">${tr("Thử mức này", "Try that")}</button>` : ""}</li>` : "",
    held.attackSpeed && want.attackSpeed && held.attackSpeed !== want.attackSpeed ? `<li>${want.attackSpeed < held.attackSpeed ? tr("Vũ khí mới đánh nhanh hơn", "The new weapon attacks faster") : tr("Vũ khí mới đánh chậm hơn", "The new weapon attacks slower")} (${tr("bậc tốc độ", "speed stage")} ${held.attackSpeed} → ${want.attackSpeed}, ${tr("số nhỏ là nhanh", "lower is faster")}).</li>` : "",
    want.reqLevel >= 60 ? `<li>${tr("Phần lớn đồ lv 60–70 phải chờ Ossyria mở (NiaDB).", "Most lv 60–70 gear waits for Ossyria (NiaDB).")}</li>` : "",
  ].join("");
  return `
    <div class="card" id="swap">
      <div class="card-head"><div><h2>${tr("Đổi vũ khí có lợi không?", "Is a new weapon better?")}</h2>
        <p class="desc">${tr(`Nhập ${axis} của từng món sau khi ép (xem trên món đồ). Các đồ khác giữ nguyên, chưa tính DEX/STR cộng thêm trên vũ khí.`, `Enter each weapon's ${axis} with its scrolls (shown on the item). Other gear stays; stats such as DEX or STR on the weapon are not counted.`)}</p></div></div>
      <div class="swap-grid">${field("held", tr("Đang cầm", "In hand"), held, heldAtk)}${field("want", tr("Muốn đổi sang", "Change to"), want, wantAtk)}</div>
      <div class="table-wrap" style="margin-top:12px"><table class="dt compact snug">
        <thead><tr><th scope="col"></th><th scope="col" class="num">${tr("Đang cầm", "In hand")}</th><th scope="col" class="num">${tr("Đổi sang", "New")}</th><th scope="col" class="num">${tr("Hơn kém", "Change")}</th></tr></thead>
        <tbody>
          ${row(tr("Damage TB mỗi hit", "Avg damage per hit"), n0(a.dmg), n0(b.dmg), diff, signed(b.dmg - a.dmg, 0), "up")}
          ${row(tr("Hạ 9/10 con", "Kills 9 in 10"), casts(a.c90), casts(b.c90), b.c90 - a.c90, signed(b.c90 - a.c90, 0), "down")}
          ${row(tr(`Hạ trong ${casts(x.target)}`, `Within ${casts(x.target)}`), prob(a.p), prob(b.p), pts, `${signed(pts, 0)} ${tr("điểm", "pts")}`, "up")}
        </tbody></table></div>
      ${notes ? `<ul class="small swap-notes">${notes}</ul>` : ""}
    </div>`;
}

export function wireSwap(el: HTMLElement): void {
  const picked = (side: string) => Number(el.querySelector<HTMLSelectElement>(`#${side}-id`)!.value);
  const num = (e: Event) => { const v = (e.target as HTMLInputElement).value; return v === "" ? null : Math.min(999, Math.max(0, Math.round(Number(v) || 0))); };
  on(el.querySelector("#held-id"), "change", (e) => setState({ heldId: Number((e.target as HTMLSelectElement).value), heldAtk: null }));
  on(el.querySelector("#want-id"), "change", (e) => setState({ wantId: Number((e.target as HTMLSelectElement).value), wantAtk: null }));
  on(el.querySelector("#held-atk"), "change", (e) => setState({ heldId: picked("held"), heldAtk: num(e) }));
  on(el.querySelector("#want-atk"), "change", (e) => setState({ wantId: picked("want"), wantAtk: num(e) }));
  on(el.querySelector("#swap-full"), "click", (e) => setState({ wantId: picked("want"), wantAtk: Number((e.target as HTMLElement).dataset.v) }));
}
