// "Where does this damage come from?": the formula with the reader's own numbers,
// worst roll and best roll side by side, and the multipliers of every attack the
// class has with this weapon.

import {
  breakdown, computeAttack, totalAccuracy,
  type Action, type AttackSpec, type Breakdown, type CharacterInput, type MonsterInput, type Roll, type Ruleset, type Span, type WeaponType,
} from "../engine";
import { attackSkillsFor, type JobDef } from "../classes";
import type { Ammo, GameData, Monster, SkillData } from "../data";
import { tr } from "../i18n";
import { esc, iconOf, n0, n1, n2, prob } from "./dom";
import { on } from "./paint";

export interface ExplainInput {
  data: GameData; c: CharacterInput; mob: MonsterInput; monster: Monster; rs: Ruleset; spec: AttackSpec;
  job: JobDef; skill?: SkillData; ammo?: Ammo; buffPts: number;
  window: Span | null; // the ATTACK range of the stat window
  casts90: number;
}

const WEAPON_VI: Record<WeaponType, string> = {
  sword1h: "kiếm 1 tay", sword2h: "kiếm 2 tay", axe1h: "rìu 1 tay", axe2h: "rìu 2 tay", blunt1h: "chùy 1 tay", blunt2h: "chùy 2 tay",
  spear: "Spear", polearm: "Polearm", dagger: "dao găm", claw: "vuốt", bow: "cung", crossbow: "nỏ", wand: "đũa", staff: "gậy", barehand: "tay không",
};
const weaponWord = (rs: Ruleset, w: WeaponType): string => tr(WEAPON_VI[w], rs.weapons[w].label.toLowerCase());

export function actionWord(action: Action | "magic", weapon: WeaponType): string {
  switch (action) {
    case "swing": return tr("chém", "swing");
    case "stab": return tr("đâm", "stab");
    case "shoot": return weapon === "claw" ? tr("ném", "throw") : tr("bắn", "shot");
    case "mixed": return tr("giữa chém và đâm", "swing–stab midpoint");
    case "closeSwing": return tr("quật cận chiến", "close-range swing");
    case "closeStab": return tr("đâm cận chiến", "close-range stab");
    default: return tr("phép", "spell");
  }
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const x = (k: number) => `×${n2(k)}`;
const chip = (text: string) => `<b class="scale">${esc(text)}</b>`;
const range = (r: Span) => `${n0(r.min)} – ${n0(r.max)}`;
const whole = (r: Span): Span => ({ min: Math.floor(r.min + 1e-7), max: Math.floor(r.max + 1e-7) });

let shownRoll = 0; // for weapons that swing or stab: which of the two is on screen

/** Plain hits and crits on one scale, with the average marked. */
function spread(b: Breakdown): string {
  const normal = { min: Math.min(...b.rolls.map((r) => r.normal.min)), max: Math.max(...b.rolls.map((r) => r.normal.max)) };
  const crit = { min: Math.min(...b.rolls.map((r) => r.crit.min)), max: Math.max(...b.rolls.map((r) => r.crit.max)) };
  const avg = b.numbers.perHit.expected;
  const lanes = [
    ...(b.critRate < 1 ? [{ cls: "plain", name: tr("Hit thường", "Plain hit"), p: 1 - b.critRate, r: normal }] : []),
    ...(b.critRate > 0 ? [{ cls: "crit", name: "Crit", p: b.critRate, r: crit }] : []),
  ];
  const lo = Math.min(...lanes.map((l) => l.r.min));
  const hi = Math.max(...lanes.map((l) => l.r.max));
  const pad = (hi - lo) * 0.03 || 1;
  const at = (v: number) => ((v - lo + pad) / (hi - lo + 2 * pad)) * 100;
  return `
    <div class="spread" role="img" aria-label="${esc(`${lanes.map((l) => `${l.name} ${prob(l.p)}: ${range(l.r)}`).join("; ")}; ${tr("trung bình", "average")} ${n0(avg)}`)}">
      ${lanes.map((l) => `<div class="lane"><i class="${l.cls}" style="left:${at(l.r.min).toFixed(1)}%;width:${Math.max(0.8, at(l.r.max) - at(l.r.min)).toFixed(1)}%"></i></div>`).join("")}
      <span class="avg" style="left:${at(avg).toFixed(1)}%"></span>
    </div>
    <div class="spread-key">
      ${lanes.map((l) => `<div><span><i class="${l.cls}"></i>${l.name} · ${prob(l.p)}</span><b>${range(l.r)}</b></div>`).join("")}
      <div><span><i class="avg"></i>${tr("Trung bình", "Average")}</span><b>${n0(avg)}</b></div>
    </div>`;
}

const noteRow = (note: string) => (note ? `<tr class="note"><td colspan="3">${note}</td></tr>` : "");
const row = (label: string, lo: string, hi: string, note = "", cls = "") =>
  `<tr class="line ${cls}"><th scope="row">${label}</th><td>${lo}</td><td>${hi}</td></tr>${noteRow(note)}`;
const wide = (label: string, value: string, note = "", cls = "") =>
  `<tr class="line ${cls}"><th scope="row">${label}</th><td colspan="2">${value}</td></tr>${noteRow(note)}`;
const head = (n: number, title: string) => `<tr class="part"><th scope="colgroup" colspan="3"><span class="no">${n}</span>${title}</th></tr>`;

/** What the points are made of on the best roll, as one bar. */
function mix(q: NonNullable<Roll["points"]>, secondName: string): string {
  const parts = [
    { cls: "main", name: q.mainName as string, v: q.fromMain.max },
    { cls: "base", name: tr("có sẵn", "built in"), v: q.base.max },
    { cls: "second", name: secondName, v: q.second },
    { cls: "ap", name: "Attack Power", v: q.attackPower * q.perAttackPower },
  ].filter((p) => p.v > 0);
  const share = (v: number) => (v / q.sum.max) * 100;
  return `<tr class="mixrow"><td colspan="3"><div class="mix" aria-hidden="true">${parts.map((p) => `<i class="${p.cls}" style="width:${share(p.v).toFixed(1)}%"></i>`).join("")}</div>
    <p class="mix-key">${parts.map((p) => `<span><i class="${p.cls}"></i>${esc(p.name)} ${n0(share(p.v))}%</span>`).join("")}</p></td></tr>`;
}

function ledger(x_: ExplainInput, b: Breakdown, roll: Roll): string {
  const { c, monster, rs, skill, ammo } = x_;
  const a = b.numbers;
  const magic = roll.action === "magic";
  const skillName = skill?.name ?? tr("Đánh thường", "Basic attack");
  const out: string[] = [];
  let part = 1;

  if (roll.points) {
    const q = roll.points;
    const secondName = rs.weapons[c.weapon].secondary.join(" + ");
    const how = tr(`${weaponWord(rs, c.weapon)} khi ${actionWord(roll.action, c.weapon)}`, `${weaponWord(rs, c.weapon)} ${actionWord(roll.action, c.weapon)}`);
    const own = skill?.name === "Lucky Seven";
    const close = q.perHit !== 100;
    const why = own
      ? tr(`Lucky Seven có hệ số riêng ${x(q.W)}, cao hơn ném thường (${x(rs.weapons.claw.mult.shoot![0]!.value)}).`, `Lucky Seven has its own ${x(q.W)}, above an ordinary throw (${x(rs.weapons.claw.mult.shoot![0]!.value)}).`)
      : tr(`${x(q.W)} là hệ số của ${how}${close ? ", yếu hơn bắn hay ném nhiều" : ""}.`, `${x(q.W)} is the multiplier of a ${how}${close ? ", far below a shot" : ""}.`);
    const worth = q.W === 1 ? "" : ` ${tr(`1 ${q.mainName} đáng bằng ${n2(q.W)} ${secondName.replace(" + ", " hay ")}.`, `1 ${q.mainName} is worth ${n2(q.W)} ${secondName.replace(" + ", " or ")}.`)}`;
    const low = own
      ? tr(`Lần ra thấp nhất luôn tính ${prob(q.M)} ${q.mainName}, dù Claw Mastery bao nhiêu.`, `The lowest roll always counts ${prob(q.M)} of your ${q.mainName}, whatever your Claw Mastery.`)
      : tr(`Lần ra thấp nhất chỉ tính ${prob(q.M)} ${q.mainName}${c.masteryLevel > 0 ? " (mastery của bạn)" : " (chưa có mastery)"}.`, `The lowest roll counts only ${prob(q.M)} of your ${q.mainName}${c.masteryLevel > 0 ? " (your mastery)" : " (no mastery yet)"}.`);
    out.push(head(part++, tr("Chỉ số đổi thành điểm", "Stats become points")));
    out.push(row(`${q.mainName} ${n0(q.main)} ${chip(x(q.W))}`, n1(q.fromMain.min), n1(q.fromMain.max), `${esc(why)}${esc(worth)} ${esc(low)}`));
    out.push(row(tr("Có sẵn", "Built in"), n0(q.base.min), n0(q.base.max), tr("Ai cũng có. Mỗi hit game bốc ngẫu nhiên trong khoảng này.", "Everyone has it. The game draws a number in this range for every hit.")));
    out.push(row(`${esc(secondName)} ${n0(q.second)} ${chip("×1")}`, n0(q.second), n0(q.second)));
    if (q.attackPower) out.push(row(`Attack Power ${n0(q.attackPower)} ${chip(x(q.perAttackPower))}`, n0(q.attackPower * q.perAttackPower), n0(q.attackPower * q.perAttackPower), tr("Từ buff, thuốc hoặc Claw Mastery.", "From buffs, potions or Claw Mastery.")));
    out.push(row(tr("Cộng lại", "Total"), n1(q.sum.min), n1(q.sum.max), "", "sum"));
    out.push(mix(q, secondName));
    out.push(head(part++, tr("Nhân với W.ATK", "Times W.ATK")));
    const win = x_.window;
    const shown = whole(roll.raw);
    const same = win && shown.min === win.min && shown.max === win.max;
    out.push(row(`W.ATK ${n0(c.totalWatk)} ${chip(`÷${q.perHit}`)}`, n0(shown.min), n0(shown.max),
      `${ammo?.watk ? `${tr("Gồm", "Includes")} ${esc(ammo.name)} +${ammo.watk}. ` : ""}${tr(`Cứ ${q.perHit} điểm thì đánh ra một lần W.ATK.`, `Every ${q.perHit} points deal your W.ATK once.`)} ${same
        ? `<span class="tag good">${tr("= ATTACK trong bảng nhân vật", "= ATTACK in your stat window")}</span>`
        : win ? tr(`Bảng nhân vật hiện ${range(win)}, tính cho đòn đánh thường và chưa có buff.`, `The stat window shows ${range(win)}: the basic attack, without buffs.`) : ""}`, "sum"));
  } else if (roll.spell) {
    const q = roll.spell;
    out.push(head(part++, tr("INT và M.ATK thành sức phép", "INT and M.ATK become spell power")));
    out.push(row(`INT ${n0(c.stats.INT)} ${chip("÷2")}`, n0(q.halfInt), n0(q.halfInt)));
    out.push(row("+ M.ATK", n0(q.matk), n0(q.matk), x_.buffPts ? `${tr("Gồm buff", "Includes buffs")} +${n0(x_.buffPts)}.` : ""));
    out.push(row(tr("Cộng lại", "Total"), n0(q.total), n0(q.total), "", "sum"));
    out.push(head(part++, tr("INT nhân thêm lần nữa", "INT counts once more")));
    out.push(row(`INT ${n0(c.stats.INT)} ${chip("1 + INT ÷ 125")}`, x(q.bonus.min), x(q.bonus.max), tr(`Lần ra thấp nhất chỉ tính ${prob(q.M)} INT, theo mastery của chính phép này.`, `The lowest roll counts only ${prob(q.M)} of your INT, from the spell's own mastery.`)));
    out.push(row(tr("Sức phép", "Spell power"), n0(whole(roll.raw).min), n0(whole(roll.raw).max), "", "sum"));
  }

  // skill and monster
  out.push(head(part++, tr("Skill và quái", "Skill and monster")));
  let cur = roll.raw;
  const step = (label: string, k: number, note: string) => {
    cur = { min: cur.min * k, max: cur.max * k };
    out.push(row(label, n0(whole(cur).min), n0(whole(cur).max), note));
  };
  const pc = (k: number) => `×${n0(k * 100)}%`;
  if (skill) step(`${esc(skillName)} ${chip(pc(b.S))}`, b.S, magic ? tr(`Basic Attack ${n0(b.S * 100)} của phép ở lv ${x_.spec.skillLevel}.`, `The spell's Basic Attack ${n0(b.S * 100)} at lv ${x_.spec.skillLevel}.`) : tr(`% damage của skill ở lv ${x_.spec.skillLevel}.`, `The skill's damage at lv ${x_.spec.skillLevel}.`));
  const def = magic ? monster.mdef : monster.wdef;
  if (a.mods.defense !== 1) step(`${magic ? "MDEF" : "WDEF"} ${n0(def)} ${chip(pc(a.mods.defense))}`, a.mods.defense, tr(`${esc(monster.name)} đỡ bớt: 100 ÷ (100 + ${n0(def)}).`, `${esc(monster.name)} blocks some: 100 ÷ (100 + ${n0(def)}).`));
  if (a.mods.levelGap !== 1) step(`${tr("Quái hơn", "Monster is")} ${monster.level - c.level} ${tr("level", "levels higher")} ${chip(pc(a.mods.levelGap))}`, a.mods.levelGap, tr("Quái cao level hơn bạn thì bạn đánh yếu đi.", "You hit weaker against monsters above your level."));
  if (a.mods.element !== 1) step(`${tr("Nguyên tố", "Element")} ${chip(pc(a.mods.element))}`, a.mods.element, a.mods.element > 1 ? tr("Quái yếu nguyên tố của phép.", "The monster is weak to the spell's element.") : tr("Quái kháng nguyên tố của phép.", "The monster resists the spell's element."));
  if (a.mods.pierce !== 1) step(`${tr("Mục tiêu thứ", "Target")} ${(x_.spec.targetIndex ?? 0) + 1} ${chip(pc(a.mods.pierce))}`, a.mods.pierce, tr("Mỗi con phía sau nhận 80% của con trước.", "Each later target takes 80% of the one before."));
  if (b.critRate < 1) out.push(row(tr("Hit thường", "Plain hit"), n0(roll.normal.min), n0(roll.normal.max), tr("Bỏ phần lẻ. Đây là số nhảy lên trong game.", "Decimals cut. This is the number that pops up in game."), "sum"));
  if (b.critRate > 0) out.push(row(`Crit ${chip(x(a.mods.critHit))}`, n0(roll.crit.min), n0(roll.crit.max), b.critRate >= 1 ? tr("Đòn này luôn crit.", "This attack always crits.") : tr(`${prob(b.critRate)} số hit, theo CRIT. DAMAGE ${n0(c.critDamagePct)}%.`, `${prob(b.critRate)} of hits, from CRIT. DAMAGE ${n0(c.critDamagePct)}%.`), "sum"));

  // averages
  out.push(head(part++, tr("Tính trung bình", "On average")));
  const two = b.rolls.length > 1;
  out.push(wide(tr("Mỗi hit", "Per hit"), n0(a.perHit.expected), [
    two ? b.rolls.map((r) => `${prob(r.p)} ${actionWord(r.action, c.weapon)}`).join(" + ") : "",
    b.critRate > 0 && b.critRate < 1 ? tr(`${prob(1 - b.critRate)} hit thường + ${prob(b.critRate)} crit`, `${prob(1 - b.critRate)} plain + ${prob(b.critRate)} crits`) : "",
  ].filter(Boolean).join(", "), "sum"));
  if (a.hitsPerCast > 1) out.push(wide(`${tr("Mỗi lần dùng", "Per cast")} ${chip(`×${a.hitsPerCast} hit`)}`, n0(a.perHit.expected * a.hitsPerCast)));
  if (a.hitRate < 1) out.push(wide(`${tr("Tỉ lệ trúng", "Chance to hit")} ${chip(`×${prob(a.hitRate)}`)}`, n0(a.perCast.expected), tr(`ACC ${n0(totalAccuracy(c) ?? 0)} của bạn so với AVOID ${monster.eva ?? 0}.`, `Your ACC ${n0(totalAccuracy(c) ?? 0)} against AVOID ${monster.eva ?? 0}.`)));
  if (Number.isFinite(x_.casts90)) out.push(wide(`HP ${n0(monster.hp)}`, tr(`${n0(x_.casts90)} lần`, x_.casts90 === 1 ? "1 cast" : `${n0(x_.casts90)} casts`), tr("Để 9/10 con chết. Tính từ cả dải trên, không phải từ số trung bình.", "For 9 in 10 to die. From the whole range above, not from the average."), "sum"));

  return `<table class="ledger"><thead><tr><th scope="col"><span class="sr-only">${tr("Bước", "Step")}</span></th><th scope="col">${tr("Thấp nhất", "Lowest")}</th><th scope="col">${tr("Cao nhất", "Highest")}</th></tr></thead><tbody>${out.join("")}</tbody></table>`;
}

export function explainCard(x_: ExplainInput): string {
  const b = breakdown(x_.c, x_.mob, x_.rs, x_.spec);
  if (!b) return "";
  const now = Math.min(shownRoll, b.rolls.length - 1);
  const name = x_.skill?.name ?? tr("Đánh thường", "Basic attack");
  const toggle = b.rolls.length > 1 ? `
      <p class="small roll-note">${tr("Mỗi đòn game tự chọn một trong hai kiểu. Bấm để xem từng kiểu:", "The game picks one of two ways for each attack. Click to see either:")}</p>
      <div class="seg wide" role="group" aria-label="${esc(tr("Kiểu đánh", "Attack type"))}">${b.rolls.map((r, i) => `<button type="button" data-roll="${i}" aria-pressed="${i === now}">${esc(cap(actionWord(r.action, x_.c.weapon)))} ${x(r.points?.W ?? 1)}<small>${tr(`${prob(r.p)} số đòn · TB ${n0(r.expected)}`, `${prob(r.p)} of attacks · avg ${n0(r.expected)}`)}</small></button>`).join("")}</div>` : "";
  return `
    <div class="card" id="explain">
      <div class="card-head"><div><h2>${tr("Damage này từ đâu ra?", "Where does this damage come from?")}</h2>
        <p class="desc">${tr(`${esc(name)} lên ${esc(x_.monster.name)}, tính bằng chỉ số của bạn. Ô màu là hệ số nhân.`, `${esc(name)} on ${esc(x_.monster.name)}, with your own stats. Coloured boxes are multipliers.`)}</p></div></div>
      ${spread(b)}
      ${toggle}
      ${b.rolls.map((r, i) => `<div data-ledger="${i}" ${i === now ? "" : "hidden"}>${ledger(x_, b, r)}</div>`).join("")}
    </div>`;
}

/** "×2.5", or "swing ×1.5" and "stab ×3.5" when an attack can go two ways. */
function scalesOf(b: Breakdown, weapon: WeaponType): string[] {
  if (!b.rolls[0]!.points) return [];
  if (b.rolls.length === 1 || b.rolls.every((r) => r.points!.W === b.rolls[0]!.points!.W)) return [x(b.rolls[0]!.points.W)];
  return b.rolls.map((r) => `${actionWord(r.action, weapon)} ${x(r.points!.W)}`);
}

/** Every attack of the class with this weapon: its multipliers and what they come to. */
export function attacksCard(x_: ExplainInput): string {
  const { data, c, mob, monster, rs, job, spec } = x_;
  const list = [undefined, ...attackSkillsFor(job, data.skills, c.weapon)].flatMap((skill) => {
    const mine = (skill?.id ?? 0) === (x_.skill?.id ?? 0);
    const s: AttackSpec = mine ? { ...spec, targetIndex: 0 } : { skill, skillLevel: skill?.levels.length ?? 1, meleeAction: spec.meleeAction, targetIndex: 0 };
    const r = computeAttack(c, mob, rs, s);
    const b = breakdown(c, mob, rs, s);
    return r.ok && b ? [{ skill, mine, level: s.skillLevel, r: r.main, b, cast: r.main.perHit.expected * r.main.hitsPerCast }] : [];
  }).sort((p, q) => q.cast - p.cast);
  if (list.length < 2) return "";
  const magic = list.every((l) => l.b.rolls[0]!.spell);
  const main = rs.weapons[c.weapon].primary;
  return `
    <div class="card" id="attacks">
      <div class="card-head"><div><h2>${tr(`Hệ số các đòn của ${esc(job.label)}`, `Multipliers of ${esc(job.label)} attacks`)}</h2>
        <p class="desc">${magic ? "" : tr(`Ô màu nhân vào ${main}; phần % và số hit nhân vào kết quả. `, `The coloured box multiplies ${main}; the % and the hits multiply the result. `)}${tr(`Damage trung bình lên ${esc(monster.name)}${list[0]!.r.hitRate < 1 ? ", chưa trừ đánh trượt" : ""}. Bấm một đòn để xem cách tính.`, `Average damage on ${esc(monster.name)}${list[0]!.r.hitRate < 1 ? ", misses not counted" : ""}. Click an attack to see how it adds up.`)}</p></div></div>
      <table class="attacks clickable">
        <thead><tr><th scope="col">${tr("Đòn", "Attack")}</th><th scope="col">${tr("Mỗi hit", "Per hit")}</th><th scope="col">${tr("Mỗi lần dùng", "Per cast")}</th></tr></thead>
        <tbody>${list.map(({ skill, mine, level, r, b, cast }) => {
          const targets = skill ? skill.levels[level - 1]?.mobCount ?? 1 : 1;
          const facts = [
            skill ? `${n0(b.S * 100)}%` : "", r.hitsPerCast > 1 ? `${r.hitsPerCast} hit` : "",
            targets > 1 ? tr(`tối đa ${targets} con`, `up to ${targets} monsters`) : "", skill ? `lv ${level}` : "",
            skill && /^Final Attack/.test(skill.name) ? tr("khi được kích hoạt", "when unlocked") : "",
          ].filter(Boolean).join(" · ");
          return `<tr data-attack="${skill?.id ?? 0}" data-lv="${level}" tabindex="0" class="${mine ? "sel" : ""}" ${mine ? 'aria-current="true"' : ""}>
            <th scope="row"><span class="what">${skill ? iconOf(skill, 28) : `<span class="ico-gap"></span>`}<span>${esc(skill?.name ?? tr("Đánh thường", "Basic attack"))}<small>${scalesOf(b, c.weapon).map((s) => `${chip(s)} `).join("")}${facts}</small></span></span></th>
            <td>${n0(r.perHit.expected)}</td><td><b>${n0(cast)}</b></td></tr>`;
        }).join("")}</tbody>
      </table>
    </div>`;
}

export function wireExplain(el: HTMLElement, pick: (skillId: number, level: number) => void): void {
  el.querySelectorAll<HTMLButtonElement>("[data-roll]").forEach((btn) => on(btn, "click", () => {
    shownRoll = Number(btn.dataset.roll);
    el.querySelectorAll("[data-roll]").forEach((o) => o.setAttribute("aria-pressed", String(o === btn)));
    el.querySelectorAll<HTMLElement>("[data-ledger]").forEach((o) => { o.hidden = Number(o.dataset.ledger) !== shownRoll; });
  }));
  el.querySelectorAll<HTMLTableRowElement>("[data-attack]").forEach((r) => {
    const go = () => pick(Number(r.dataset.attack), Number(r.dataset.lv));
    on(r, "click", go);
    on(r, "keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}
