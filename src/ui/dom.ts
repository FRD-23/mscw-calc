// Tiny DOM helpers. Every string that comes from data goes through esc().

import { locale, tr } from "../i18n";

export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Icon from a data record: prefer the copy shipped with the site (img), else
 * the remote URL (icon). Space is reserved so the layout does not jump, and a
 * failed image leaves a neutral placeholder with the first letter.
 */
export function iconOf(rec: { img?: string | null; icon?: string | null; name: string }, size = 32, cls = ""): string {
  const local = rec.img && /^data\/img\/[a-z]+\/[0-9]+\.(png|webp)$/.test(rec.img) ? `./${rec.img}` : null;
  const remote = rec.icon && /^https:\/\//.test(rec.icon) ? rec.icon : null;
  const src = local ?? remote;
  const letter = esc((rec.name || "?").trim().charAt(0).toUpperCase());
  return `<span class="ico ${cls}" style="--s:${size}px" data-l="${letter}" aria-hidden="true">${src
    ? `<img src="${esc(src)}" alt="" width="${size}" height="${size}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">`
    : ""}</span>`;
}

/** Only allow http(s) image URLs from data. */
export function safeImg(url: string | null | undefined, alt = "", cls = "icon"): string {
  if (!url || !/^https:\/\//.test(url)) return "";
  return `<img class="${cls}" src="${esc(url)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">`;
}

// Number formats follow the page language (vi-VN: 1.234,5 · en-US: 1,234.5).
const cache = new Map<string, Intl.NumberFormat>();
function nf(digits: number, sign = false): Intl.NumberFormat {
  const key = `${locale()}|${digits}|${sign}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale(), { maximumFractionDigits: digits, signDisplay: sign ? "exceptZero" : "auto" });
    cache.set(key, f);
  }
  return f;
}
export const n0 = (x: number) => nf(0).format(x);
export const n1 = (x: number) => nf(1).format(x);
export const n2 = (x: number) => nf(2).format(x);
export const signed = (x: number, d = 1) => nf(d, true).format(x);
export const pct = (x: number, d = 1) => `${nf(d, true).format(x)}%`;
/** A probability 0..1 as a percentage: 0.912 → "91%", 0.0004 → "<0,1%". */
export const prob = (p: number) => {
  if (p >= 0.9995 && p < 1) return `>${nf(1).format(99.9)}%`;
  if (p > 0 && p < 0.001) return `<${nf(1).format(0.1)}%`;
  const v = p * 100;
  return `${nf(v > 0 && v < 10 ? 1 : 0).format(v)}%`;
};

/** Counts the short way: 493, 2,7k, 10k. */
export const compact = (x: number) => (x < 1e3 ? n0(x) : x < 1e6 ? `${nf(x < 1e4 ? 1 : 0).format(x / 1e3)}k` : `${nf(1).format(x / 1e6)}m`);

/** A date as "30/12" (vi) or "Dec 30" (en), in the reader's time zone. */
export function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale(), { day: "numeric", month: locale().startsWith("vi") ? "numeric" : "short" }).format(d);
}

/** Meso the way players write it: 450k, 2,05m, 1,2b. */
export function meso(x: number): string {
  const a = Math.abs(x);
  if (a < 1e3) return n0(x);
  if (a < 1e6) return `${nf(a < 1e4 ? 1 : 0).format(x / 1e3)}k`;
  if (a < 1e9) return `${nf(a < 1e7 ? 2 : 1).format(x / 1e6)}m`;
  return `${nf(2).format(x / 1e9)}b`;
}

/**
 * A change shown with sign, arrow and words, never colour alone. `better`
 * says which direction is good (fewer hits and lower cost are good).
 */
export function delta(x: number, text: string, better: "up" | "down" = "up"): string {
  if (Math.abs(x) < 1e-9) return `<span class="delta flat">= ${esc(text)}</span>`;
  const good = better === "up" ? x > 0 : x < 0;
  return `<span class="delta ${good ? "good" : "bad"}"><span aria-hidden="true">${x > 0 ? "▲" : "▼"}</span> ${esc(text)}</span>`;
}

export function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el as HTMLElement;
}

/** A monster's element with the word, not only the colour: "Fire · yếu". */
export function elementTag(name: string, res: "Weak" | "Strong" | "Immune"): string {
  return `<span class="el ${res.toLowerCase()}">${esc(name)} · ${esc(tr({ Weak: "yếu", Strong: "kháng", Immune: "miễn" }[res], { Weak: "weak", Strong: "strong", Immune: "immune" }[res]))}</span>`;
}

/** "today" / "yesterday" by the reader's calendar, not by 24-hour blocks. */
export function timeAgo(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return tr("không rõ", "unknown");
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((day(new Date()) - day(t)) / 86400000);
  if (days <= 0) return tr("hôm nay", "today");
  if (days === 1) return tr("hôm qua", "yesterday");
  return tr(`${days} ngày trước`, `${days} days ago`);
}

export const storage = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(key);
      return v ? { ...fallback, ...JSON.parse(v) } : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

/**
 * One floating tooltip for every element with data-tip. Shown on hover and on
 * keyboard focus; text is inserted with textContent (data can contain names).
 */
let tipEl: HTMLDivElement | null = null;
export function initTooltips(): void {
  if (tipEl) return;
  tipEl = document.createElement("div");
  tipEl.className = "tip";
  tipEl.setAttribute("role", "tooltip");
  tipEl.hidden = true;
  document.body.appendChild(tipEl);
  const show = (target: HTMLElement) => {
    const text = target.dataset.tip;
    if (!text || !tipEl) return;
    tipEl.textContent = text;
    tipEl.hidden = false;
    const r = target.getBoundingClientRect();
    const w = tipEl.offsetWidth;
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
    const top = r.top - tipEl.offsetHeight - 8;
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top < 8 ? r.bottom + 8 : top}px`;
  };
  const hide = () => { if (tipEl) tipEl.hidden = true; };
  const find = (e: Event) => (e.target as HTMLElement | null)?.closest?.("[data-tip]") as HTMLElement | null;
  document.addEventListener("pointerover", (e) => { const t = find(e); if (t) show(t); });
  document.addEventListener("pointerout", (e) => { if (find(e)) hide(); });
  document.addEventListener("focusin", (e) => { const t = find(e); if (t) show(t); else hide(); });
  document.addEventListener("focusout", hide);
  window.addEventListener("scroll", hide, { passive: true });
}
