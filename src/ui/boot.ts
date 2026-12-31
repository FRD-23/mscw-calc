// Loading screen: Jr. Pepe walks along a coloured bar while the data files
// arrive. The walking animation (public/loader/jr-pepe.webp) is the game's own
// sprite, supplied by the site owner; with reduced motion on, it stands still.

import { tr } from "../i18n";

const MIN_MS = 600; // long enough to see it, short enough not to wait for it
const t0 = performance.now();

const el = (id: string) => document.getElementById(id);

export function bootStart(): void {
  const runner = el("boot-runner") as HTMLImageElement | null;
  if (runner) {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    runner.src = still ? "./loader/jr-pepe.png" : "./loader/jr-pepe.webp";
    runner.onerror = () => { runner.style.visibility = "hidden"; };
  }
  const label = el("boot-label");
  if (label) label.textContent = tr("Đang tải dữ liệu…", "Loading data…");
  bootProgress(0, 1);
}

export function bootProgress(done: number, total: number): void {
  const pct = Math.round((done / Math.max(1, total)) * 100);
  el("boot-fill")?.style.setProperty("width", `${pct}%`);
  el("boot-runner")?.style.setProperty("left", `${pct}%`);
  const p = el("boot-pct");
  if (p) p.textContent = `${pct}%`;
}

export async function bootDone(): Promise<void> {
  bootProgress(1, 1);
  const wait = MIN_MS - (performance.now() - t0);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const boot = el("boot");
  if (!boot) return;
  boot.classList.add("done");
  setTimeout(() => boot.remove(), 350);
}

export function bootFailed(message: string): void {
  const label = el("boot-label");
  if (label) label.textContent = message;
  el("boot")?.classList.add("failed");
}
