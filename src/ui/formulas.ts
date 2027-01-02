import {
  actionOdds, basicAction, computeAttack, getRuleset, masteryFactor, resolveAction, resolveOverride, RULESET_V2_1_0, RULESETS, weaponMultipliers,
  type AttackSpec, type CharacterInput, type Confidence, type MonsterInput, type Ruleset, type StatName, type WeaponType,
} from "../engine";
import { findMasterySkill, isMage, JOBS, mainSpell, masteryAttackPower, skillFitsWeapon, type JobDef } from "../classes";
import type { GameData, SkillData, Weapon } from "../data";
import { tr, tx } from "../i18n";
import { JOB1_GUIDES, RECS } from "../recs";
import { currentJob, currentSkill, currentSpec, state, toCharacter } from "./calc";
import { esc, iconOf, n0, n1, n2 } from "./dom";
import { actionWord } from "./explain";
import { saveView, view } from "./view";

const MEOWDB_DMG = "https://meowdb.com/msclassic/formulas/damage";
const DUMMY: MonsterInput = { name: "Dummy", level: 1, hp: 1e9, wdef: 0, mdef: 0 };

let sampleLevel = view().sampleLevel ?? 50;

const confLabel = (c: Confidence) => ({
  verified: tr("đã kiểm chứng", "verified"), published: tr("nguồn công bố", "published"),
  inferred: tr("suy luận", "inferred"), model: tr("mô hình", "model"),
})[c];

function link(url: string, text: string): string {
  return `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
}

/** Expected damage per cast against a target with no defense (crit included). */
function value(char: CharacterInput, rs: Ruleset, spec: AttackSpec): number | null {
  const r = computeAttack(char, DUMMY, rs, spec);
  return r.ok ? r.main.perCast.expected : null;
}

interface Equiv { perWatk: number | null; perSecondary: number | null; perCrit: number | null; magic: boolean }

/** "1 W.ATK (or M.ATK) is worth N points of X" at this build. */
function equivalences(char: CharacterInput, rs: Ruleset, spec: AttackSpec): Equiv {
  const magic = spec.skill?.kind === "magic";
  const base = value(char, rs, spec);
  if (base === null) return { perWatk: null, perSecondary: null, perCrit: null, magic };
  const d = (c: CharacterInput) => (value(c, rs, spec) ?? base) - base;
  const primary: StatName = magic ? "INT" : rs.weapons[char.weapon].primary;
  const dAtk = magic ? d({ ...char, totalMatk: char.totalMatk + 1 }) : d({ ...char, totalWatk: char.totalWatk + 1 });
  // INT feeds floor(INT / 2), so step by 2 and halve to avoid odd/even jumps.
  const step = magic ? 2 : 1;
  const dPrim = d({ ...char, stats: { ...char.stats, [primary]: char.stats[primary] + step } }) / step;
  const sec = magic ? null : rs.weapons[char.weapon].secondary[0]!;
  const dSec = sec ? d({ ...char, stats: { ...char.stats, [sec]: char.stats[sec] + 1 } }) : 0;
  const dCrit = d({ ...char, critRatePct: char.critRatePct + 1 });
  return {
    perWatk: dPrim > 0 ? dAtk / dPrim : null,
    perSecondary: dSec > 0 ? dPrim / dSec : null,
    perCrit: dAtk > 0 ? dCrit / dAtk : null,
    magic,
  };
}

const MAX_GEAR_LEVEL = 55; // NiaDB: most level 60 and 70 gear waits for Ossyria to open
function bestWeapon(weapons: Weapon[], type: WeaponType, level: number, magic: boolean): Weapon | undefined {
  return weapons
    .filter((w) => w.type === type && w.reqLevel <= Math.min(level, MAX_GEAR_LEVEL))
    .sort((a, b) => b.reqLevel - a.reqLevel || (magic ? b.matk - a.matk : b.watk - a.watk))[0];
}

/** A rough sample build: every AP into the main stat after weapon requirements. */
function sampleBuild(job: JobDef, type: WeaponType, level: number, data: GameData, rs: Ruleset):
  { char: CharacterInput; spec: AttackSpec; weapon: Weapon } | null {
  const magic = isMage(job);
  const w = bestWeapon(data.weapons, type, level, magic);
  if (!w) return null;
  const pool = 5 * level + 36;
  const gear = Math.round(level / 2);
  const stats: Record<StatName, number> = { STR: 4, DEX: 4, INT: 4, LUK: 4 };
  const rule = rs.weapons[type];
  const primary: StatName = magic ? "INT" : rule.primary;
  for (const k of ["STR", "DEX", "INT", "LUK"] as StatName[]) if (k !== primary) stats[k] = Math.max(4, w.req[k] ?? 0);
  stats[primary] = pool - (Object.values(stats).reduce((t, v) => t + v, 0) - stats[primary]) + gear;
  const char: CharacterInput = {
    level, stats, totalWatk: w.watk + 5, totalMatk: w.matk, weapon: type,
    masteryLevel: job.id % 100 === 0 ? 0 : 10, critRatePct: 5, critDamagePct: 120,
    attackPower: masteryAttackPower(findMasterySkill(job, type, data.skills), 20),
  };
  const spell = mainSpell(job, data.skills);
  const spec: AttackSpec = spell ? { skill: spell, skillLevel: spell.levels.length } : { skillLevel: 1 };
  return { char, spec, weapon: w };
}

function multCell(rs: Ruleset, type: WeaponType, act: "swing" | "stab" | "shoot" | "mixed", prev: Ruleset): string {
  const list = rs.weapons[type].mult[act];
  if (!list?.length) return `<td class="num muted">–</td>`;
  const v = list.map((x) => x.value).join(" / ");
  const p = prev.weapons[type].mult[act]?.[0]?.value;
  const changed = p !== undefined && p !== list[0]!.value;
  const conf = list[0]!.confidence;
  const tip = list.map((x) => `${x.value}: ${x.source} (${confLabel(x.confidence)})${x.note ? ` – ${x.note}` : ""}`).join("\n");
  return `<td class="num ${changed ? "chg" : ""}" data-tip="${esc(tip)}" tabindex="0">
    ${esc(v)}${changed ? ` <span class="muted small">(${tr("trước", "was")} ${p})</span>` : ""}${conf !== "published" ? ` <span class="badge ${conf}">${esc(confLabel(conf))}</span>` : ""}</td>`;
}

function scrollMatrix(data: GameData): string {
  const stats: Array<[string, string]> = [["incWAT", "W.ATK"], ["incMAD", "M.ATK"], ["incSTR", "STR"], ["incDEX", "DEX"], ["incINT", "INT"], ["incLUK", "LUK"], ["incCRT", "Crit rate"], ["incCRD", "Crit dmg"]];
  const slots = ["Glove", "Cape", "Overall", "Earring"];
  const slotLabel: Record<string, string> = { Glove: tr("Găng", "Gloves"), Cape: tr("Áo choàng", "Cape"), Overall: tr("Áo overall", "Overall"), Earring: tr("Bông tai", "Earrings") };
  const has = (slot: string, key: string) => data.scrolls.filter((s) => !s.accountShared && s.slot === slot && key in s.gain);
  const weaponSlots = [...new Set(data.scrolls.filter((s) => !slots.includes(s.slot)).map((s) => s.slot))];
  const tiers = ["Lesser", "Intermediate", "Greater", "Chaos"];
  const gainsFor = (list: typeof data.scrolls, key: string) => tiers.map((t) => {
    const s = list.find((x) => x.tier === t);
    return s ? `${s.gain[key]}` : "–";
  }).join(" / ");
  return `
  <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Sớ theo món", "Scrolls by item"))}"><table class="dt">
    <thead><tr><th scope="col">${tr("Món đồ", "Item")}</th>${stats.map(([, l]) => `<th scope="col" class="num">${l}</th>`).join("")}</tr></thead>
    <tbody>
      ${slots.map((slot) => `<tr><th scope="row">${slotLabel[slot]}</th>${stats.map(([k]) => {
        const list = has(slot, k);
        return list.length ? `<td class="num yes">${gainsFor(list, k)}</td>` : `<td class="num muted">–</td>`;
      }).join("")}</tr>`).join("")}
      <tr><th scope="row">${tr(`Vũ khí (${weaponSlots.length} loại)`, `Weapons (${weaponSlots.length} types)`)}</th>${stats.map(([k]) => {
        const list = data.scrolls.filter((s) => !s.accountShared && weaponSlots.includes(s.slot) && k in s.gain);
        if (!list.length) return `<td class="num muted">–</td>`;
        const sample = list.filter((s) => s.slot === list[0]!.slot);
        return `<td class="num yes">${gainsFor(sample, k)}</td>`;
      }).join("")}</tr>
    </tbody>
    <caption>${tr("Mỗi ô: cộng thêm khi thành công ở 4 cấp Lesser / Intermediate / Greater / Chaos. Tỉ lệ: 100% / 60% / 10% / 10% (Chaos trượt: 50% nổ đồ). Sớ trượt vẫn mất slot.", "Each cell: what a success adds at Lesser / Intermediate / Greater / Chaos. Rates: 100% / 60% / 10% / 10% (a failed Chaos destroys the item half the time). A failed scroll still uses the slot.")}</caption>
  </table></div>
  <p class="hint" style="margin-top:8px">${tr("Mũ, áo trên, quần, giày, khiên <b>không có sớ tăng chỉ số damage</b> trong Classic (chỉ ACC, HP, MP, DEF, tốc độ…). Nguồn: dữ liệu client (OSMS).", "Hats, tops, bottoms, shoes and shields have <b>no damage-stat scrolls</b> in Classic (only ACC, HP, MP, DEF, speed…). Source: client data (OSMS).")}</p>`;
}

/** Which multiplier each attack skill uses, job by job, as the calculation applies it. */
function skillMatrix(data: GameData, rs: Ruleset): string {
  const rows = JOBS.flatMap((job) => data.skills.filter((s) => s.attack && s.jobId === job.id && s.kind === "weapon").flatMap((s) => {
    const fits = job.weapons.filter((w) => skillFitsWeapon(s, w));
    const ov = resolveOverride(rs, s);
    const seen = new Map<string, string[]>(); // same way of hitting → the weapons it holds for
    for (const w of fits) {
      const char: CharacterInput = { level: 1, stats: { STR: 1, DEX: 1, INT: 1, LUK: 1 }, totalWatk: 1, totalMatk: 1, weapon: w, masteryLevel: 10, critRatePct: 0, critDamagePct: 100 };
      const how = actionOdds(rs, w, resolveAction(char, rs, { skill: s, skillLevel: 1 }))
        .map((o) => `${actionWord(o.action, w)}${o.p < 1 ? ` ${Math.round(o.p * 100)}%` : ""} ×${n2(ov.weaponMult ?? weaponMultipliers(rs, w, o.action)[0]!.value)}`).join(", ");
      seen.set(how, [...(seen.get(how) ?? []), rs.weapons[w].label]);
    }
    const top = s.levels.at(-1)!;
    const hits = (top.attackCount ?? 1) * (top.bulletCount ?? 1);
    if (!top.damage || !seen.size) return [];
    return [`<tr class="${currentJob().line.includes(job.id) ? "sel" : ""}"><th scope="row"><span class="namecell">${iconOf(s, 24)}${esc(s.name)}</span></th><td>${esc(job.label)}</td>
      <td class="wrap">${[...seen].map(([how, weapons]) => `${seen.size > 1 ? `<span class="muted">${esc(weapons.join(", "))}:</span> ` : ""}${esc(how)}`).join("<br>")}</td>
      <td class="num">${ov.fixedMastery !== undefined ? tr(`luôn ${n0(ov.fixedMastery * 100)}%`, `always ${n0(ov.fixedMastery * 100)}%`) : tr("theo mastery", "by mastery")}</td>
      <td class="num">${n0(top.damage)}%${hits > 1 ? ` × ${hits}` : ""}</td></tr>`];
  }));
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Hệ số theo skill", "Multipliers by skill"))}"><table class="dt" id="skill-matrix">
    <thead><tr><th scope="col">Skill</th><th scope="col">${tr("Nghề", "Job")}</th><th scope="col">${tr("Kiểu đánh và hệ số W", "How it hits, and W")}</th><th scope="col" class="num">${tr("Thấp nhất tính", "Lowest roll counts")}</th><th scope="col" class="num">${tr("Damage ở level tối đa", "Damage at max level")}</th></tr></thead>
    <tbody>${rows.join("")}</tbody>
    <caption>${tr("Dòng có vạch cam: skill nghề bạn dùng được. Phép không dùng hệ số vũ khí nên không có ở đây.", "Rows with an orange edge: skills your job can use. Spells use no weapon multiplier, so they are not listed.")}</caption></table></div>`;
}

export function renderFormulas(root: HTMLElement, data: GameData, onExplain: () => void): void {
  const rs = getRuleset(state.ruleset);
  const prev = rs.id === RULESET_V2_1_0.id ? rs : RULESET_V2_1_0;
  const types = Object.keys(rs.weapons).filter((t) => t !== "barehand") as WeaponType[];
  const myChar = toCharacter(data);
  const mySpec = currentSpec(data);
  const myEq = equivalences(myChar, rs, mySpec);
  const mySkill: SkillData | undefined = currentSkill(data);
  const myPrimary = mySpec.skill?.kind === "magic" ? "INT" : rs.weapons[myChar.weapon].primary;
  const mySecondary = rs.weapons[myChar.weapon].secondary.join("+");

  const rows: string[] = [];
  for (const job of JOBS.filter((j) => j.id % 100 !== 0)) {
    for (const type of job.weapons) {
      const sb = sampleBuild(job, type, sampleLevel, data, rs);
      if (!sb) continue;
      const eq = equivalences(sb.char, rs, sb.spec);
      const magic = eq.magic;
      const rule = rs.weapons[type];
      const W = magic ? "—" : n2(actionOdds(rs, type, basicAction(type)).reduce((s, o) => s + o.p * weaponMultipliers(rs, type, o.action)[0]!.value, 0));
      const p = magic ? "INT" : rule.primary;
      rows.push(`<tr class="${job.id === currentJob().id ? "sel" : ""}">
        <th scope="row">${esc(job.label)}</th>
        <td><span class="namecell">${iconOf(sb.weapon, 24)}${esc(rule.label)}</span></td>
        <td class="num">${W}</td>
        <td>${esc(p)}${magic ? "" : ` / ${esc(rule.secondary.join("+"))}`}</td>
        <td class="small">${esc(sb.weapon.name)} · ${esc(p)} ${sb.char.stats[p as StatName]} · ${magic ? `M.ATK ${sb.char.totalMatk}` : `W.ATK ${sb.char.totalWatk}`}</td>
        <td class="num"><b>${eq.perWatk !== null ? n1(eq.perWatk) : "–"}</b> ${esc(p)}</td>
        <td class="num">${eq.perSecondary !== null ? `${n1(eq.perSecondary)} ${esc(rule.secondary[0]!)}` : "–"}</td>
        <td class="num">${eq.perCrit !== null ? `${n2(eq.perCrit)} ${magic ? "M.ATK" : "W.ATK"}` : "–"}</td>
      </tr>`);
    }
  }

  const sections: Array<[string, string]> = [
    ["f-phys", tr("Damage vật lý", "Physical damage")], ["f-magic", tr("Damage phép", "Magic damage")], ["f-mob", tr("Phía quái", "Monster side")],
    ["f-kill", tr("Số lần để hạ", "Casts to kill")], ["f-acc", tr("Đánh trúng, EXP", "Hit chance, EXP")], ["f-weapon", tr("Hệ số vũ khí", "Weapon multipliers")], ["f-skills", tr("Hệ số theo skill", "By skill")], ["f-equiv", tr("Quy đổi theo class", "Conversions by class")],
    ["f-scroll", tr("Sớ", "Scrolls")], ["f-recs", tr("Ưu tiên đồ", "Gear priorities")], ["f-unknown", tr("Chưa chắc", "Unsure")],
  ];

  root.innerHTML = `
  <div class="card prose">
    <div class="card-head"><div><h2>${tr("Công thức và quy đổi", "Formulas and conversions")}</h2>
      <p class="desc">${tr(`Mọi công thức lấy từ ${link(MEOWDB_DMG, "MeowDB: Damage formulas")} (Classic World, khác bản v83 cũ), viết lại trong code của trang. Số đã kiểm chứng trong game được ghi rõ.`, `Every formula comes from ${link(MEOWDB_DMG, "MeowDB: Damage formulas")} (Classic World, not the old v83), rewritten in this page's code. Numbers checked in game are marked.`)}</p></div></div>
    <nav class="toc" aria-label="${esc(tr("Mục lục", "Contents"))}">${sections.map(([id, l]) => `<a href="#formulas" data-go="${id}">${esc(l)}</a>`).join("")}</nav>

    <section id="f-phys">
      <h3>${tr("Damage vật lý (mỗi hit, trước khi tính quái)", "Physical damage (per hit, before the monster)")}</h3>
      <pre>MAX = S × W.ATK × (1.0 + (${tr("Chính", "Main")} × W + ${tr("Phụ", "Second")}) / 100 + AP / 50)
MIN = S × W.ATK × (0.8 + (${tr("Chính", "Main")} × M × W + ${tr("Phụ", "Second")}) / 100 + AP / 50)
M   = (Mastery / 10 + 0.1) × 0.7       → mastery 10 = 0.77, ${tr("chưa có", "none")} = 0.07</pre>
      <ul>
        <li>${tr("<b>S</b> = % damage của skill / 100 (đánh thường = 1). <b>W</b> = hệ số vũ khí theo kiểu đánh (bảng bên dưới).", "<b>S</b> = skill damage % / 100 (basic attack = 1). <b>W</b> = weapon multiplier for the attack type (table below).")}</li>
        <li>${tr("<b>Chính / Phụ</b> theo vũ khí, không theo nghề: kiếm, rìu, chùy, thương, giáo, đũa/gậy đánh thường → STR / DEX; cung, nỏ → DEX / STR; dao găm, vuốt → LUK / STR + DEX.", "<b>Main / second</b> stats follow the weapon, not the job: swords, axes, blunts, spears, polearms, wands/staves swung → STR / DEX; bows, crossbows → DEX / STR; daggers, claws → LUK / STR + DEX.")}</li>
        <li>${tr("<b>AP</b> = Attack Power từ buff và thuốc (Rage, Warrior Potion…) và từ Claw Mastery. Nó cộng ở đây, không cộng vào W.ATK.", "<b>AP</b> = Attack Power from buffs and potions (Rage, Warrior Potion…) and from Claw Mastery. It is added here, not to W.ATK.")}</li>
        <li>${tr("Mỗi hit gồm <b>2 lần roll độc lập</b>: một trong khoảng 0.8–1.0, một cho mastery. Vì vậy damage dồn về giữa, không chia đều từ min tới max.", "Each hit is <b>two independent rolls</b>: one in 0.8–1.0 and one for mastery. So damage bunches toward the middle instead of spreading evenly from min to max.")}</li>
        <li>${tr("Đánh cận bằng vũ khí tầm xa (quái áp sát, Power Knockback): W = 1.0 và mẫu số 300 thay cho 100. Cung quật, vuốt đâm, nỏ một nửa quật một nửa đâm.", "Ranged weapons hitting up close (monster on top of you, Power Knockback): W = 1.0 and divisor 300 instead of 100. Bows swing, claws stab, crossbows do either half the time.")}</li>
        <li>${tr("Vũ khí cận chiến có hai kiểu đánh: mỗi đòn có <b>60% là chém, 40% là đâm</b> (NiaDB), mỗi kiểu một hệ số W. Vài skill cố định: Double Stab, Savage Blow, Final Attack: Spear luôn đâm; Steal, Final Attack: Axe, Blunt, Polearm luôn chém; Rush dùng số ở giữa.", "Melee weapons attack in two ways: each attack is <b>a swing 60% of the time and a stab 40%</b> (NiaDB), each with its own W. Some skills are fixed: Double Stab, Savage Blow and Final Attack: Spear always stab; Steal and Final Attack: Axe, Blunt and Polearm always swing; Rush uses the midpoint.")}</li>
        <li>${tr("Dải <b>ATTACK</b> trong bảng nhân vật = MIN–MAX của đánh thường, làm tròn xuống; vũ khí vừa chém vừa đâm thì lấy từ MIN thấp nhất tới MAX cao nhất. Đã khớp đúng với game: 637–815 (DEX 312, STR 40, W.ATK 83, nỏ W = 2.7) và 585–747 (DEX 304, W = 2.5 trước 9/12).", "The <b>ATTACK</b> range in the stat window = basic attack MIN–MAX, rounded down; for weapons that swing and stab, the lowest MIN to the highest MAX. It matches the game exactly: 637–815 (DEX 312, STR 40, W.ATK 83, crossbow W = 2.7) and 585–747 (DEX 304, W = 2.5 before Dec 9).")}</li>
      </ul>
      <p>${tr("Build của bạn", "Your build")}: ${esc(currentJob().label)}, ${esc(rs.weapons[myChar.weapon].label)}, mastery ${myChar.masteryLevel} → M = ${n2(masteryFactor(myChar.masteryLevel, rs))}.</p>
    </section>

    <section id="f-magic">
      <h3>${tr("Damage phép", "Magic damage")}</h3>
      <pre>${tr("Phép tổng", "Magic total")} = floor(INT / 2) + M.ATK
MAX = S × ${tr("Phép tổng", "Magic total")} × (1 + INT / 125)
MIN = S × ${tr("Phép tổng", "Magic total")} × (1 + INT × M / 125)</pre>
      <ul>
        <li>${tr("<b>S</b> = Basic Attack của phép / 100 (Cold Beam lv 30 = 180 → 1.8). Mastery lấy từ chính skill phép.", "<b>S</b> = the spell's Basic Attack / 100 (Cold Beam lv 30 = 180 → 1.8). Mastery comes from the spell itself.")}</li>
        <li>${tr("W.ATK và hệ số vũ khí không ảnh hưởng damage phép. Damage phép là một lần roll đều từ min tới max.", "W.ATK and weapon multipliers do nothing for spells. Spell damage is one even roll from min to max.")}</li>
      </ul>
    </section>

    <section id="f-mob">
      <h3>${tr("Phía quái (áp dụng theo thứ tự)", "Monster side (in this order)")}</h3>
      <pre>× 100 / (DEF + 100)                  ${tr("DEF = WDEF (vật lý) hoặc MDEF (phép), cắt phần lẻ", "DEF = WDEF (physical) or MDEF (magic), truncated")}
× ${tr("chênh level", "level gap")}                        ${tr("quái cao hơn 1–9 lv: 1 / (1 + chênh² × 0.005); từ 10 lv: 1 / (1 + chênh × 0.05)", "monster 1–9 levels higher: 1 / (1 + gap² × 0.005); 10+: 1 / (1 + gap × 0.05)")}
× ${tr("nguyên tố (phép)", "element (magic)")}                   ${tr("miễn nhiễm 0 · kháng 0.75 · thường 1 · yếu 1.25", "immune 0 · strong 0.75 · neutral 1 · weak 1.25")}
× ${tr("xuyên mục tiêu (Iron Arrow)", "pierce (Iron Arrow)")}        ${tr("mỗi con sau nhận 80% của con trước: 100, 80, 64, 51, 41, 33%", "each later target takes 80% of the one before: 100, 80, 64, 51, 41, 33%")}
× crit                               ${tr("khi crit: × CRIT. DAMAGE%; kỳ vọng: 1 + tỉ lệ × (CRIT. DAMAGE% − 100%)", "on a crit: × CRIT. DAMAGE%; expected: 1 + rate × (CRIT. DAMAGE% − 100%)")}
→ ${tr("cắt phần lẻ, giới hạn 1 – 99,999", "truncate, clamp to 1 – 99,999")}</pre>
      <p class="hint">${tr("CRIT. DAMAGE trong bảng nhân vật đã gồm 20% gốc. Ví dụ Crossbowman: 20% gốc + 15% Critical Shot + 20% Crossbow Mastery + 2% bông tai = 57% → hiện 157%.", "CRIT. DAMAGE in the stat window already includes the base 20%. Crossbowman example: 20% base + 15% Critical Shot + 20% Crossbow Mastery + 2% earrings = 57% → shows 157%.")}</p>
    </section>

    <section id="f-kill">
      <h3>${tr("Số lần dùng để hạ và mốc", "Casts to kill and goals")}</h3>
      <ul>
        <li>${tr("Xác suất hạ trong N lần dùng = xác suất tổng damage của N lần ≥ HP. Trang tính <b>chính xác</b> bằng cách cộng dồn phân bố damage từng hit (crit roll riêng mỗi hit), không ước lượng bằng trung bình.", "Chance to kill within N casts = chance that N casts total at least the HP. The page computes it <b>exactly</b> by adding up the per-hit damage distribution (crit rolled per hit), not from averages.")}</li>
        <li>${tr("“Chắc chắn” = N × damage thấp nhất ≥ HP (không cần crit). “9/10 lần” và “một nửa” dùng phân bố.", "“Always” = N × the lowest damage ≥ HP (no crit needed). “9 in 10” and “half” use the distribution.")}</li>
        <li>${tr("Kế hoạch sớ tìm cách ép làm tăng <b>tỉ lệ hạ quái trong số lần dùng bạn chọn</b>, rồi mới xét tới mốc “luôn chết”.", "The scroll planner looks for the scrolls that raise <b>the chance to kill within the casts you picked</b>, and only then for “always”.")}</li>
        <li>${tr("Mỗi hit trượt tính là 0 damage và vẫn tốn một lần dùng. Mỗi hit roll trúng/trượt riêng.", "A missed hit counts as 0 damage and still uses the cast. Each hit rolls hit or miss on its own.")}</li>
      </ul>
    </section>

    <section id="f-acc">
      <h3>${tr("Đánh trúng, level và EXP", "Hit chance, level and EXP")}</h3>
      <pre>${tr("Gốc", "Base")} = 1.2 × DEX + 2 × level + 0.6 × LUK   ${tr("(Magician: INT thay DEX)", "(Magicians: INT instead of DEX)")}
ACC  = ${tr("Gốc", "Base")} / k + c                       Warrior /2.5 +10 · Bowman /4.8 +20 · Thief /4 +15 · Magician /5.1 +20
A    = ACC × 100 / (10 × L + 255)         ${tr("L = số level quái hơn bạn (0 nếu bạn cao hơn)", "L = levels the monster has over you (0 if you are higher)")}
f    = 0.15 + 0.20 / (1 + e^((A − AVOID) / 12))
${tr("trúng", "hit")} = (1 + f − AVOID / A) / (2f)        ${tr("giới hạn 0–100%", "kept within 0–100%")}</pre>
      <ul>
        <li>${tr("ACC trên cộng thêm ACC từ đồ và skill. Nhập ACC trong bảng nhân vật thì web tự tách phần đó ra, để khi level hay DEX đổi vẫn đúng.", "Gear and skill ACC add to this. When you enter ACC from the stat window the page separates that part, so it stays right as level or DEX changes.")}</li>
        <li>${tr("Mỗi level: +5 AP, thêm ACC, và bớt chênh level (ảnh hưởng cả damage lẫn đánh trúng).", "Each level: +5 AP, more ACC, and a smaller level gap (which affects both damage and hit chance).")}</li>
        <li>${tr("EXP lên cấp (L = level hiện tại): 6–50: q = ⌊L²/3⌋, (q + 19) × q; 51–89: × 1.0548 mỗi level; 90–99: × 2.1 mỗi level; tối đa 100.", "EXP per level (L = current level): 6–50: q = ⌊L²/3⌋, (q + 19) × q; 51–89: × 1.0548 a level; 90–99: × 2.1 a level; cap 100.")}</li>
        <li>${tr("Nguồn", "Sources")}: <a href="https://meowdb.com/msclassic/formulas" target="_blank" rel="noopener">NiaDB</a>, <a href="https://ms-classic.com/tools/formulas" target="_blank" rel="noopener">ms-classic.com</a>. ${tr("Đây là công thức cộng đồng đo được, Nexon chưa công bố.", "Community-measured formulas; Nexon has not published them.")}</li>
      </ul>
    </section>

    <section id="f-weapon">
      <h3>${tr("Hệ số vũ khí (W)", "Weapon multipliers (W)")} – ${esc(tx(rs.patch))}</h3>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Hệ số vũ khí", "Weapon multipliers"))}"><table class="dt">
        <thead><tr><th scope="col">${tr("Vũ khí", "Weapon")}</th><th scope="col">${tr("Chính / Phụ", "Main / second")}</th><th scope="col" class="num">${tr("Chém", "Swing")}</th><th scope="col" class="num">${tr("Đâm", "Stab")}</th><th scope="col" class="num">${tr("Bắn", "Shoot")}</th><th scope="col" class="num">${tr("Giữa (Rush)", "Midpoint (Rush)")}</th></tr></thead>
        <tbody>${types.map((t) => `<tr><th scope="row">${esc(rs.weapons[t].label)}</th><td>${esc(rs.weapons[t].primary)} / ${esc(rs.weapons[t].secondary.join("+"))}</td>
          ${(["swing", "stab", "shoot", "mixed"] as const).map((a) => multCell(rs, t, a, prev)).join("")}</tr>`).join("")}</tbody>
        <caption>${tr(`Ô tô màu = đổi so với ${esc(tx(prev.patch))}. Rê chuột hoặc chọn ô để xem nguồn.`, `Shaded cells changed since ${esc(tx(prev.patch))}. Hover or focus a cell for its source.`)}</caption>
      </table></div>
      <p class="hint" style="margin-top:8px">${tr("Nexon không công bố số. OSMS đọc bảng này từ client v3.0.0 và henesys.gg cũng ra đúng vậy; số mới xem ở", "Nexon publishes no numbers. OSMS read this table from the v3.0.0 client and henesys.gg has the same; for what changed see")} ${link("https://meowdb.com/msclassic/patch-notes/2026-12-09", tr("phân tích patch 9/12 của MeowDB", "MeowDB's Dec 9 patch analysis"))}${tr(", riêng nỏ đã đối chiếu bằng dải ATTACK trong game.", "; the crossbow value is checked against the in-game ATTACK range.")}
      ${RULESETS.map((r) => `${esc(r.id)}: ${esc(tx(r.notes))}`).join(" ")}</p>
    </section>

    <section id="f-skills">
      <h3>${tr("Skill nào dùng hệ số nào", "Which skill uses which multiplier")}</h3>
      <p>${tr("Hệ số W phụ thuộc <b>kiểu đánh</b> chứ không phụ thuộc tên skill. Ví dụ Spear chém chỉ ×1,5 nhưng đâm ×3,5, nên Final Attack: Spear (luôn đâm) ăn trọn ×3,5. Lucky Seven là ngoại lệ có hệ số riêng ×3.", "W depends on <b>how the attack lands</b>, not on the skill's name. A Spear swings at only ×1.5 but stabs at ×3.5, so Final Attack: Spear, which always stabs, gets the full ×3.5. Lucky Seven is the exception with its own ×3.")} <a href="#calc" data-explain>${tr("Xem với chỉ số của bạn", "See it with your stats")}</a></p>
      ${skillMatrix(data, rs)}
    </section>

    <section id="f-equiv">
      <h3>${tr("Quy đổi chỉ số ra W.ATK / M.ATK", "Stats in W.ATK / M.ATK terms")}</h3>
      <div class="me">
        ${mySkill ? iconOf(mySkill, 32) : ""}
        <div><b>${tr("Build của bạn", "Your build")}</b> (${esc(mySkill?.name ?? tr("đánh thường", "basic attack"))}):
        ${myEq.perWatk !== null ? `1 ${myEq.magic ? "M.ATK" : "W.ATK"} ≈ <b>${n1(myEq.perWatk)} ${esc(myPrimary)}</b>` : "–"}
        ${myEq.perSecondary !== null ? ` · 1 ${esc(myPrimary)} ≈ ${n1(myEq.perSecondary)} ${esc(mySecondary.split("+")[0]!)}` : ""}
        ${myEq.perCrit !== null ? ` · 1% crit ≈ ${n2(myEq.perCrit)} ${myEq.magic ? "M.ATK" : "W.ATK"}` : ""}</div>
      </div>
      <p style="margin-top:10px">${tr("Tỉ lệ này <b>không cố định</b>: chỉ số chính càng cao thì W.ATK càng đáng giá. Bảng dưới tính cho build mẫu ở level", "These rates <b>are not fixed</b>: the higher the main stat, the more each W.ATK is worth. The table uses a sample build at level")}
        <select id="eq-level" class="input" style="width:auto;display:inline-block;min-height:36px" aria-label="${esc(tr("Level build mẫu", "Sample build level"))}">${[30, 50, 70].map((l) => `<option ${l === sampleLevel ? "selected" : ""}>${l}</option>`).join("")}</select>.</p>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(tr("Quy đổi theo class", "Conversions by class"))}" style="margin-top:10px"><table class="dt sticky-first">
        <thead><tr><th scope="col">${tr("Nghề", "Job")}</th><th scope="col">${tr("Vũ khí", "Weapon")}</th><th scope="col" class="num">W</th><th scope="col">${tr("Chính / Phụ", "Main / second")}</th><th scope="col">${tr("Build mẫu", "Sample build")}</th><th scope="col" class="num">1 W.ATK (M.ATK) =</th><th scope="col" class="num">${tr("1 chỉ số chính =", "1 main stat =")}</th><th scope="col" class="num">1% crit =</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
        <caption>${tr("Ước tính: dồn hết AP vào chỉ số chính sau khi đủ yêu cầu vũ khí, đồ cộng khoảng level/2 chỉ số chính, găng +5 W.ATK, mastery max, crit gốc 5% / 120%. Vũ khí mạnh nhất đeo được ở level đó, tối đa lv 55 vì phần lớn đồ lv 60–70 phải chờ Ossyria mở (NiaDB). Tính bằng đánh thường (nghề phép: phép chính) vào quái không DEF.", "Estimates: all AP into the main stat after weapon requirements, gear adds about level/2 main stat, gloves +5 W.ATK, max mastery, base crit 5% / 120%. Best weapon wearable at that level, up to lv 55 because most lv 60–70 gear waits for Ossyria (NiaDB). Basic attack (mages: main spell) against a monster with no DEF.")}</caption>
      </table></div>
    </section>

    <section id="f-scroll">
      <h3>${tr("Sớ: món nào nhận chỉ số gì", "Scrolls: which item takes which stat")}</h3>
      ${scrollMatrix(data)}
      <p class="hint" style="margin-top:8px">${tr("Giá và kế hoạch đập nằm ở tab Kế hoạch sớ.", "Prices and plans are in the Scroll planner tab.")}</p>
    </section>

    <section id="f-recs">
      <h3>${tr("Ưu tiên đồ theo nghề", "Gear priorities by job")}</h3>
      <p class="hint">${tr("Tóm tắt bằng lời của trang này từ các guide của NiaDB (MeowDB). Bấm tên nghề để mở guide gốc. Ngày là ngày cập nhật của guide lúc đọc.", "Summarised in this page's own words from NiaDB (MeowDB) guides. Click a job to open the original. The date is the guide's own update date when read.")}</p>
      <div class="recs" style="margin-top:10px">${RECS.map((r) => `
        <article class="rec ${r.jobId === currentJob().id ? "on" : ""}">
          <h4>${link(r.source, r.title)} <span class="muted small">${tr("guide", "guide")} ${esc(r.updated)}</span></h4>
          <dl>
            <dt>AP</dt><dd>${esc(tx(r.ap))}</dd>
            <dt>${tr("Vũ khí", "Weapon")}</dt><dd>${esc(tx(r.weapons))}</dd>
            <dt>${tr("Sớ", "Scrolls")}</dt><dd>${esc(tx(r.scrolls))}</dd>
            <dt>${tr("Lưu ý", "Note")}</dt><dd>${esc(tx(r.extra))}</dd>
          </dl>
        </article>`).join("")}</div>
      <p class="hint" style="margin-top:10px">${tr("Nghề 1 (lv 1–30)", "First job (lv 1–30)")}: ${JOB1_GUIDES.map((g) => link(g.url, g.title)).join(" · ")}. ${tr("Thêm", "Also")}: ${link("https://meowdb.com/msclassic/npc-shops/item-efficiency", tr("Best Buy Guide (đồ shop NPC lợi nhất theo nghề)", "Best Buy Guide (best NPC shop gear by job)"))}.</p>
      <p class="hint">${tr("Điểm chung của mọi guide: <b>găng ưu tiên sớ Attack (hoặc Magic Attack) hơn Crit Rate</b>, và chỉ cộng chỉ số phụ vừa đủ yêu cầu đồ.", "What every guide agrees on: <b>gloves take Attack (or Magic Attack) scrolls over Crit Rate</b>, and the second stat only goes up to gear requirements.")}</p>
    </section>

    <section id="f-unknown">
      <h3>${tr("Chưa chắc / chưa có", "Unsure or missing")}</h3>
      <ul>
        <li>${tr("Ngoài nỏ, hệ số sau 9/12 chưa có ảnh chụp game để đối chiếu. Ba nguồn độc lập cho cùng một bảng: OSMS (đọc từ client v3.0.0), henesys.gg và MeowDB.", "Apart from crossbows, post-Dec 9 multipliers have no screenshot check yet. Three independent sources give the same table: OSMS (read from the v3.0.0 client), henesys.gg and MeowDB.")}</li>
        <li>${tr("Steal: client không khoá kiểu chém hay đâm; trang tính theo chém (×1) như NiaDB ghi.", "Steal: the client does not fix it to a swing or a stab; the page counts a swing (×1), as NiaDB lists it.")}</li>
        <li>${tr("Tỉ lệ 60% chém / 40% đâm và Attack Power của Claw Mastery chưa có ảnh chụp game để đối chiếu (theo OSMS, NiaDB và file game).", "The 60% swing / 40% stab odds and Claw Mastery's Attack Power have no screenshot check yet (OSMS, NiaDB and game files used).")}</li>
        <li>${tr("Chảy máu, bỏng, độc, Spear Mastery bỏ qua phòng thủ, và skill giảm phòng thủ quái chưa cộng vào damage.", "Bleeds, burns, poison, Spear Mastery's defense skip and defense debuffs are not added to the damage.")}</li>
      </ul>
    </section>
  </div>`;

  root.querySelector<HTMLSelectElement>("#eq-level")?.addEventListener("change", (e) => {
    sampleLevel = Number((e.target as HTMLSelectElement).value);
    saveView({ sampleLevel });
    renderFormulas(root, data, onExplain);
    root.querySelector("#f-equiv")?.scrollIntoView();
  });
  root.querySelectorAll<HTMLAnchorElement>("[data-go]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    root.querySelector(`#${a.dataset.go}`)?.scrollIntoView({ behavior: "smooth" });
  }));
  root.querySelector("[data-explain]")?.addEventListener("click", (e) => { e.preventDefault(); onExplain(); });
}
