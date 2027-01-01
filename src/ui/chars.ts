// Several characters in one browser. The one in use lives in the usual saved
// build and plan; the others wait here with their own stats, goal and slots.

import { characterName, newBuild, setState, state, type BuildState } from "./calc";
import { storage } from "./dom";
import { loadPlan, planState, type PlanState } from "./planner";

interface Stored { id: number; label: string; build: BuildState; plan: PlanState }
interface Box { active: number; list: Stored[] } // `list` in the order they were added, the active one included

const KEY = "mscw-calc.chars.v1";
const read = (): Box => {
  const b = storage.get<Box>(KEY, { active: 1, list: [] });
  return { active: b.active, list: Array.isArray(b.list) ? b.list.filter((c) => c && c.build) : [] };
};
/** The box with the character in use brought up to date. */
function current(): Box {
  const b = read();
  const me: Stored = { id: b.active, label: characterName(), build: state, plan: planState() };
  const i = b.list.findIndex((c) => c.id === b.active);
  if (i < 0) b.list.push(me); else b.list[i] = me;
  return b;
}
function use(b: Box, c: Pick<Stored, "id" | "build"> & { plan: PlanState | null }): void {
  storage.set(KEY, { ...b, active: c.id });
  loadPlan(c.plan);
  setState(c.build);
}

export const characters = (): Array<{ id: number; label: string; active: boolean }> => {
  const b = current();
  return b.list.map((c) => ({ id: c.id, label: c.label, active: c.id === b.active }));
};
export function addCharacter(): void {
  const b = current();
  const id = Math.max(0, ...b.list.map((c) => c.id)) + 1;
  use(b, { id, build: newBuild(), plan: null });
}
export function switchCharacter(id: number): void {
  const b = current();
  const c = b.list.find((x) => x.id === id);
  if (c && id !== b.active) use(b, c);
}
/** Removes the character in use and goes to its neighbour. */
export function removeCharacter(): void {
  const b = current();
  if (b.list.length < 2) return;
  const i = b.list.findIndex((c) => c.id === b.active);
  const list = b.list.filter((c) => c.id !== b.active);
  use({ ...b, list }, list[Math.max(0, i - 1)]!);
}
