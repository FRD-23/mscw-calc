// What a level brings: the EXP it costs, 5 AP, more accuracy and a smaller
// level gap. EXP curve from the game data, as listed by ms-classic.com and NiaDB.

import type { CharacterInput, StatName } from "./types";

export const LEVEL_CAP = 100;
export const AP_PER_LEVEL = 5;

const EXP: number[] = [0];
for (let l = 1; l < LEVEL_CAP; l++) {
  const q = Math.floor((l * l) / 3);
  EXP[l] = l <= 5 ? (Math.floor((l * l) / 2) + 15) * l
    : l <= 50 ? (q + 19) * q
      : Math.trunc(EXP[l - 1]! * (l < 90 ? 1.0548 : 2.1) + 1e-6);
}

/** EXP from `level` to the next one; null at the cap. */
export function expToNext(level: number): number | null {
  return level >= 1 && level < LEVEL_CAP ? EXP[Math.floor(level)]! : null;
}

/** The same character `n` levels later: same gear, every new AP in `main`. */
export function levelUp(char: CharacterInput, n: number, main: StatName): CharacterInput {
  return { ...char, level: char.level + n, stats: { ...char.stats, [main]: char.stats[main] + AP_PER_LEVEL * n } };
}
