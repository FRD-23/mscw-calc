// "Your level" card on the Damage tab: what the next levels change against the
// chosen monster, how many kills the next level takes.

import {
  castsAtConfidence, expToNext, hitModel, killChance, LEVEL_CAP, levelUp, meanCasts,
  type AttackSpec, type CharacterInput, type MonsterInput, type Ruleset, type StatName,
} from "../engine";
import type { Monster } from "../data";
import { tr } from "../i18n";
import { compact, esc, n0, prob } from "./dom";

const STEPS = [0, 1, 2, 3, 5, 10];
const castsText = (n: number) => (Number.isFinite(n) ? tr(`${n0(n)} lần`, n === 1 ? "1 cast" : `${n0(n)} casts`) : tr("không trúng", "no hits"));

export function levelCard(x: {
  c: CharacterInput; mob: MonsterInput; monster: Monster; rs: Ruleset; spec: AttackSpec;
  main: StatName; target: number; mp: number;
}): string {
  const { c, mob, monster, rs, spec, main } = x;
  const hp = Math.max(1, monster.hp);
  const at = (ch: CharacterInput) => {
    const m = hitModel(ch, mob, rs, spec);
    return m ? { hit: m.hitRate, c90: castsAtConfidence(m, hp, 0.9), p: killChance(m, hp, x.target), mean: meanCasts(m, hp) } : null;
  };
  const rows = STEPS.filter((n) => c.level + n <= LEVEL_CAP).map((n) => ({ n, r: at(levelUp(c, n, main)) })).filter((y) => y.r);
  const now = rows[0]?.r;
  if (!now) return "";
  const need = expToNext(c.level);
  const kills = need && monster.exp > 0 && Number.isFinite(now.mean) ? Math.ceil(need / monster.exp) : null;
  const expLine = need === null
    ? tr(`Bạn đã ở level tối đa (${LEVEL_CAP}).`, `You are at the level cap (${LEVEL_CAP}).`)
    : `${tr(`Lv ${c.level} → ${c.level + 1} cần <b>${n0(need)}</b> EXP.`, `Lv ${c.level} → ${c.level + 1} takes <b>${n0(need)}</b> EXP.`)}${kills
      ? ` ${tr(`Đánh ${esc(monster.name)} (${n0(monster.exp)} EXP) thì khoảng <b>${n0(kills)} con</b>, ${compact(kills * now.mean)} lần dùng nếu mỗi lần chỉ trúng 1 con${x.mp ? `, ${compact(kills * now.mean * x.mp)} MP` : ""}.`, `On ${esc(monster.name)} (${n0(monster.exp)} EXP) that is about <b>${n0(kills)} kills</b>, ${compact(kills * now.mean)} casts if each hits one monster${x.mp ? `, ${compact(kills * now.mean * x.mp)} MP` : ""}.`)}`
      : ""}`;
  return `
    <div class="card" id="level-card">
      <div class="card-head"><div><h2>${tr(`Level ${c.level} và các level tới`, `Level ${c.level} and the next ones`)}</h2>
        <p class="desc">${expLine}</p></div></div>
      <div class="table-wrap"><table class="dt compact">
        <thead><tr><th scope="col">Level</th><th scope="col" class="num">${tr("Trúng", "Hit")}</th><th scope="col" class="num">${tr("Hạ 9/10 con", "Kills 9 in 10")}</th><th scope="col" class="num">${tr(`Hạ trong ${castsText(x.target)}`, `Within ${castsText(x.target)}`)}</th></tr></thead>
        <tbody>${rows.map(({ n, r }, i) => `<tr><th scope="row">${c.level + n}${n ? "" : ` <span class="muted small">${tr("bây giờ", "now")}</span>`}</th><td class="num">${prob(r!.hit)}</td><td class="num">${i && r!.c90 < rows[i - 1]!.r!.c90 ? `<b>${castsText(r!.c90)}</b>` : castsText(r!.c90)}</td><td class="num">${prob(r!.p)}</td></tr>`).join("")}</tbody>
      </table></div>
      <p class="hint" style="margin-top:8px">${tr(`Giữ nguyên đồ, mỗi level cộng 5 AP vào ${main}. Đã tính phần level tự cho: Accuracy và chênh level với quái.`, `Same gear, 5 AP into ${main} each level. Includes what the level itself gives: Accuracy and a smaller level gap.`)}</p>
    </div>`;
}
