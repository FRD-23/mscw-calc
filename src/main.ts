import "./style.css";
import { loadData, type GameData } from "./data";
import { applyDocumentLang, getLang, onLangChange, setLang, tr, type Lang } from "./i18n";
import { onStateChange, renderCalc, repairBuild } from "./ui/calc";
import { $, esc, initTooltips, shortDate, timeAgo } from "./ui/dom";
import { renderFormulas } from "./ui/formulas";
import { renderMonsters } from "./ui/monsters";
import { initPaint, paint, rerenderSoon } from "./ui/paint";
import { renderPatches } from "./ui/patches";
import { onPlanChange, renderPlanner } from "./ui/planner";
import { onPricesChange, setMarket } from "./ui/prices";
import { renderSources } from "./ui/sources";
import { saveScroll, saveView, view } from "./ui/view";
import { renderHome } from "./ui/home";
import { renderAbout } from "./ui/about";
import { renderTrack } from "./ui/track";
import { bootDone, bootFailed, bootProgress, bootStart } from "./ui/boot";

type Tab = "home" | "calc" | "planner" | "monsters" | "formulas" | "patches" | "sources" | "about";
const TAB_KEYS: Tab[] = ["home", "calc", "planner", "monsters", "formulas", "patches", "sources", "about"];
const tabLabel = (t: Tab): string => ({
  home: tr("Trang chính", "Home"),
  about: tr("Giới thiệu", "About"),
  calc: tr("Tính damage", "Damage"),
  planner: tr("Kế hoạch sớ", "Scroll planner"),
  monsters: tr("Quái", "Monsters"),
  formulas: tr("Công thức", "Formulas"),
  patches: tr("Patch notes", "Patch notes"),
  sources: tr("Nguồn", "Sources"),
})[t];

let data: GameData | null = null;
let checkedAt: string | null = null;
const fromHash = location.hash.slice(1) as Tab;
// The link's #tab wins; otherwise reopen the tab used last time.
const lastTab = view().tab as Tab | undefined;
let tab: Tab = TAB_KEYS.includes(fromHash) ? fromHash : lastTab && TAB_KEYS.includes(lastTab) ? lastTab : "home";

let tabsHtml = "";
function renderChrome(): void {
  const tabs = TAB_KEYS.map((k) => `<button type="button" role="tab" class="tab" id="tab-${k}" data-tab="${k}"
    aria-selected="${k === tab}" aria-controls="main" tabindex="${k === tab ? 0 : -1}">${esc(tabLabel(k))}</button>`).join("");
  if (tabs !== tabsHtml) {
    tabsHtml = tabs;
    paint($("#tabs"), tabs);
    document.getElementById(`tab-${tab}`)?.scrollIntoView({ block: "nearest", inline: "center" });
    fadeTabs();
  }
  $("#main").setAttribute("aria-labelledby", `tab-${tab}`);
  document.querySelectorAll<HTMLButtonElement>("#lang button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === getLang())));
  $("#footer").textContent = tr(
    "Trang cá nhân, phi thương mại, không liên quan tới Nexon. Dữ liệu: OSMS Data Explorer (CC BY 4.0). Giá chợ: maplestory-classic.com. Công thức: MeowDB/NiaDB. MapleStory © Nexon.",
    "Personal, non-commercial page, not affiliated with Nexon. Data: OSMS Data Explorer (CC BY 4.0). Market prices: maplestory-classic.com. Formulas: MeowDB/NiaDB. MapleStory © Nexon.",
  );
  document.title = `${tabLabel(tab)} · MSCW Damage Calculator`;
  if (data) {
    const day = (iso: string) => esc(shortDate(iso));
    $("#freshness").textContent = tr(
      `Dữ liệu game ${day(data.meta.dataUpdatedAt)}${checkedAt ? ` · kiểm tra ${timeAgo(checkedAt)}` : ""}${data.market ? ` · giá chợ ${day(data.market.updatedAt)}` : ""}`,
      `Game data ${day(data.meta.dataUpdatedAt)}${checkedAt ? ` · checked ${timeAgo(checkedAt)}` : ""}${data.market ? ` · market prices ${day(data.market.updatedAt)}` : ""}`,
    );
  } else $("#freshness").textContent = tr("Đang tải dữ liệu…", "Loading data…");
}

/** Phones: the tab bar scrolls sideways; fade the side that hides more tabs. */
function fadeTabs(): void {
  const bar = $("#tabs");
  bar.classList.toggle("more-left", bar.scrollLeft > 4);
  bar.classList.toggle("more-right", bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 4);
}

let shown: Tab | null = null; // the tab #main holds right now
let edited = false; // an edit has not been drawn yet
function render(): void {
  renderChrome();
  if (!data) return;
  const main = $("#main");
  if (shown !== tab) main.replaceChildren(); // another tab starts from scratch
  shown = tab;
  edited = false;
  try {
    if (tab === "home") renderHome(main, data, (t) => go(t));
    else if (tab === "about") renderAbout(main, data, () => go("sources"));
    else if (tab === "calc") renderCalc(main, data, () => go("planner"));
    else if (tab === "planner") renderPlanner(main, data, () => go("calc"));
    else if (tab === "monsters") renderMonsters(main, data, () => go("calc"));
    else if (tab === "formulas") renderFormulas(main, data, () => openExplain());
    else if (tab === "patches") renderPatches(main, data);
    else renderSources(main, data);
  } catch (e) {
    main.innerHTML = `<div class="notice bad"><span class="ic">!</span><p>${esc(tr("Lỗi hiển thị", "Display error"))}: ${esc((e as Error).message)}</p></div>`;
    console.error(e);
  }
  track();
}

/** The bar with casts and damage that stays in sight on every tab. */
function track(): void {
  if (data) renderTrack(data, tab, (t, section) => (section ? openExplain() : go(t)));
}

/** Re-render the current tab but keep the scroll position (input edits). */
function refresh(): void {
  const y = window.scrollY;
  render();
  window.scrollTo({ top: y, behavior: "instant" });
}

const refreshEdited = () => { if (edited) refresh(); };
/** Show an edit once the click or key press behind it is done (unless a tab change drew it first). */
function refreshSoon(): void {
  edited = true;
  rerenderSoon(refreshEdited);
}

function go(t: Tab, focusTab = false): void {
  if (t !== tab) {
    saveScroll(tab, window.scrollY); // the Back button returns to this spot
    history.pushState(null, "", `${location.search}#${t}`);
  }
  tab = t;
  saveView({ tab: t });
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (focusTab) document.getElementById(`tab-${t}`)?.focus();
}

/** The Damage tab, at the card that takes the formula apart. */
function openExplain(): void {
  go("calc");
  (document.getElementById("explain") ?? document.getElementById("results"))?.scrollIntoView({ behavior: "instant" });
}

async function start(): Promise<void> {
  applyDocumentLang();
  initTooltips();
  initPaint();
  renderChrome();
  $("#tabs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-tab]");
    if (b) go(b.dataset.tab as Tab);
  });
  $("#tabs").addEventListener("keydown", (e) => {
    // Tabs pattern (APG): arrows move and activate, Home/End jump.
    const i = TAB_KEYS.indexOf(tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % TAB_KEYS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TAB_KEYS.length) % TAB_KEYS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TAB_KEYS.length - 1;
    if (next >= 0) { e.preventDefault(); go(TAB_KEYS[next]!, true); }
  });
  $("#lang").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-lang]");
    if (b) setLang(b.dataset.lang as Lang);
  });
  $("#tabs").addEventListener("scroll", fadeTabs, { passive: true });
  window.addEventListener("resize", fadeTabs);
  onLangChange(refresh);
  history.scrollRestoration = "manual"; // tabs are drawn by script: restoreScroll does it
  bootStart();
  try {
    data = await loadData(bootProgress);
    setMarket(data.market);
    repairBuild(data);
  } catch (e) {
    console.error(e);
    bootFailed();
    return;
  }
  fetch("./data/status.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((st: { checkedAt?: string } | null) => { if (st?.checkedAt) { checkedAt = st.checkedAt; renderChrome(); } })
    .catch(() => { /* status.json is optional */ });
  onStateChange(() => { if (tab === "calc" || tab === "planner") refreshSoon(); else track(); });
  onPlanChange(() => { if (tab === "planner") refreshSoon(); });
  onPricesChange(() => { if (tab === "planner") refreshSoon(); });
  window.addEventListener("hashchange", () => {
    const h = location.hash.slice(1) as Tab;
    if (!TAB_KEYS.includes(h) || h === tab) return;
    tab = h;
    saveView({ tab: h });
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    restoreScroll();
  });
  history.replaceState(null, "", `${location.search}#${tab}`);
  render();
  void bootDone();
  restoreScroll();
  let timer = 0;
  window.addEventListener("scroll", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => saveScroll(tab, window.scrollY), 250);
  }, { passive: true });
}

/**
 * Back to where the reader was on this tab last time. Parts of a tab render a
 * moment later (the planner), so wait until the page is tall enough, up to 2 s,
 * and stop as soon as the reader scrolls on their own.
 */
function restoreScroll(): void {
  const y = view().scroll?.[tab] ?? 0;
  if (y <= 0) return;
  const t0 = performance.now();
  let userMoved = false;
  const stop = () => { userMoved = true; };
  window.addEventListener("wheel", stop, { once: true, passive: true });
  window.addEventListener("touchstart", stop, { once: true, passive: true });
  window.addEventListener("keydown", stop, { once: true });
  const tick = () => {
    if (userMoved) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (max >= y || performance.now() - t0 > 2000) { window.scrollTo({ top: Math.min(y, Math.max(0, max)), behavior: "instant" }); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

start();
