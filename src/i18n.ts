// Vietnamese / English. Every UI string is written as tr(vi, en) next to where
// it is used, so a missing translation is impossible. Engine text arrives as
// { vi, en } and goes through tx(). The choice is kept in localStorage. A
// ?lang=vi|en in the URL picks the language for that visit (handy for sharing a
// link in one language) and goes away once the reader picks one here.

import type { Text } from "./engine";

export type Lang = "vi" | "en";
const KEY = "mscw-calc.lang";

function initial(): Lang {
  try {
    const q = new URLSearchParams(location.search).get("lang");
    if (q === "vi" || q === "en") return q;
    const v = localStorage.getItem(KEY);
    if (v === "vi" || v === "en") return v;
    if (Object.keys(localStorage).some((k) => k.startsWith("mscw-calc."))) return "vi"; // has used the site before there was a choice
    const vietnamese = navigator.languages.some((l) => l.toLowerCase().startsWith("vi")) || /Ho_Chi_Minh|Saigon/.test(Intl.DateTimeFormat().resolvedOptions().timeZone);
    return vietnamese ? "vi" : "en";
  } catch { /* no storage or URL */ }
  return "vi";
}

let lang: Lang = initial();
const listeners: Array<() => void> = [];

export function getLang(): Lang { return lang; }
export function locale(): string { return lang === "vi" ? "vi-VN" : "en-US"; }

export function setLang(l: Lang): void {
  try {
    localStorage.setItem(KEY, l);
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) { url.searchParams.delete("lang"); history.replaceState(null, "", url); }
  } catch { /* ignore */ }
  if (l === lang) return;
  lang = l;
  applyDocumentLang();
  listeners.forEach((f) => f());
}

export function onLangChange(fn: () => void): void { listeners.push(fn); }

export function applyDocumentLang(): void {
  document.documentElement.lang = lang;
}

/** Pick the string for the current language. */
export function tr(vi: string, en: string): string {
  return lang === "en" ? en : vi;
}

/** Engine text ({ vi, en }) or a plain string. */
export function tx(t: Text | string | null | undefined): string {
  if (t == null) return "";
  return typeof t === "string" ? t : lang === "en" ? t.en : t.vi;
}
