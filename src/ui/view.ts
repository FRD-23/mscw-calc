// "Continue where you left off": which tab, how far down, and the list
// filters, kept in this browser next to the build (mscw-calc.build.v1).

import { storage } from "./dom";

const KEY = "mscw-calc.view.v1";

export interface ViewState {
  tab?: string;
  scroll?: Record<string, number>; // window.scrollY per tab
  monsters?: {
    query: string; minLv: number; maxLv: number; sortKey: string; sortDir: 1 | -1; hideBoss: boolean;
    region?: string; weak?: string[]; maxCasts?: number | null; hideVariants?: boolean; undead?: boolean; targets?: number; open?: boolean;
  };
  patch?: { selectedId: string | null; group: string };
  sampleLevel?: number;
}

let v: ViewState = storage.get<ViewState>(KEY, {});

export function view(): ViewState { return v; }

export function saveView(patch: Partial<ViewState>): void {
  v = { ...v, ...patch };
  storage.set(KEY, v);
}

export function saveScroll(tab: string, y: number): void {
  saveView({ scroll: { ...(v.scroll ?? {}), [tab]: Math.max(0, Math.round(y)) } });
}
