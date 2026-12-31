// Is freshly built data believable? A source can change its format, publish half
// a file or switch units without any error, and the site would then show wrong
// numbers with a straight face. These checks run before the files are written:
// a problem keeps the previous files, and the workflow run ends red, so GitHub
// sends an e-mail.
//
// A patch can be bigger than these limits. After looking at it, run the workflow
// by hand with "accept big changes" ticked (ACCEPT_BIG_CHANGES=1).

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const attackPct = (s) => Math.max(0, ...s.levels.map((l) => Math.max(l.damage ?? 0, l.mad ?? 0)));

/** Things that would break the site or make its numbers wrong. `prev` may be null (first run). */
export function dataProblems(next, prev) {
  const bad = [];
  const { monsters, skills, weapons, scrolls, buffs, ammo } = next;
  const alive = monsters.filter((m) => m.hp > 0);

  // broken on its own
  const badMob = alive.find((m) => !m.name || ![m.hp, m.level, m.exp, m.wdef, m.mdef, m.eva].every((x) => finite(x) && x >= 0));
  if (badMob) bad.push(`monster ${badMob.id} (${badMob.name}) has a missing or negative number`);
  if (!alive.some((m) => m.isBoss)) bad.push("no monster is marked as a boss");
  if (!alive.some((m) => m.undead)) bad.push("no monster is marked as undead");
  if (alive.filter((m) => m.maps.length).length < alive.length * 0.3) bad.push("most monsters have no map");
  if (!alive.some((m) => Object.values(m.elements).includes("Weak"))) bad.push("no monster is weak to anything");
  if (!skills.some((s) => s.kind === "magic" && attackPct(s) > 0)) bad.push("no magic attack has damage");
  if (!skills.some((s) => s.kind === "weapon" && attackPct(s) > 0)) bad.push("no weapon attack has damage");
  if (!skills.some((s) => s.levels.some((l) => finite(l.mastery)))) bad.push("no mastery skill");
  const badScroll = scrolls.find((s) => !(s.successRate > 0 && s.successRate <= 100) || !Object.values(s.gain).every(finite));
  if (badScroll) bad.push(`scroll ${badScroll.id} (${badScroll.name}) has an impossible success rate or gain`);
  for (const [name, list] of Object.entries({ weapons, scrolls, buffs, ammo })) if (!list.length) bad.push(`no ${name}`);
  if (!prev) return bad;

  // compared with the files on the site now
  const count = {
    monsters: (d) => d.monsters.filter((m) => m.hp > 0).length,
    bosses: (d) => d.monsters.filter((m) => m.isBoss).length,
    "undead monsters": (d) => d.monsters.filter((m) => m.undead).length,
    "monsters with a map": (d) => d.monsters.filter((m) => m.maps.length).length,
    "elemental monsters": (d) => d.monsters.filter((m) => Object.keys(m.elements).length).length,
    "attack skills with damage": (d) => d.skills.filter((s) => attackPct(s) > 0).length,
    weapons: (d) => d.weapons.length,
    scrolls: (d) => d.scrolls.length,
  };
  for (const [what, n] of Object.entries(count)) {
    const [a, b] = [n(prev), n(next)];
    if (a >= 5 && b < a * 0.7) bad.push(`${what}: ${a} → ${b}`);
  }
  const ratio = (list, value) => {
    const old = new Map(prev[list].map((x) => [x.id, value(x)]));
    return median(next[list].filter((x) => old.get(x.id) > 0 && value(x) > 0).map((x) => value(x) / old.get(x.id)));
  };
  for (const [what, r] of [["monster HP", ratio("monsters", (m) => m.hp)], ["skill damage", ratio("skills", attackPct)], ["weapon attack", ratio("weapons", (w) => w.watk || w.matk)]]) {
    if (!(r >= 0.5 && r <= 2)) bad.push(`${what}: typical value changed ×${Number(r).toFixed(2)}`);
  }
  return bad;
}

/** Same for market prices: a price file in other units or mixed-up rows shows as most prices jumping at once. */
export function priceProblems(next, prev) {
  const bad = [];
  if (Number.isNaN(Date.parse(next.updatedAt))) bad.push(`unreadable date ${next.updatedAt}`);
  if (Date.parse(next.updatedAt) > Date.now() + 86400000) bad.push(`dated in the future (${next.updatedAt})`);
  const days = prev ? (Date.parse(next.updatedAt) - Date.parse(prev.updatedAt)) / 86400000 : Infinity;
  if (days < 0) bad.push(`older than the copy in use (${next.updatedAt})`);
  if (days > 14) return bad; // nothing recent to compare with
  const jumps = Object.entries(next.items).filter(([id]) => prev.items[id]).map(([id, m]) => Math.abs(Math.log(m.p / prev.items[id].p)));
  const wild = jumps.filter((x) => x > Math.log(3)).length;
  if (jumps.length >= 10 && wild > jumps.length * 0.3) bad.push(`${wild} of ${jumps.length} prices changed more than 3× in ${days.toFixed(1)} days`);
  if (Object.keys(prev.items).length >= 20 && jumps.length < Object.keys(prev.items).length * 0.6) bad.push(`only ${jumps.length} of ${Object.keys(prev.items).length} scrolls still have a price`);
  return bad;
}

export const acceptAnything = () => process.env.ACCEPT_BIG_CHANGES === "1";
