// Repainting a tab without getting in the reader's way.
//
// Tabs are rebuilt from an HTML string on every edit. The browser reports an
// edit ("change") while the reader is already on the way to the next field or
// button, so rebuilding on the spot destroyed that field or button before it
// got the focus, the click or the next digits. Two rules prevent that:
// - rerenderSoon waits until the click that is under way has finished;
// - paint replaces everything except the control that has the focus, so its
//   text, cursor, phone keyboard and half-composed word (Telex) stay intact.

/** Attributes that name a control, for finding it again in the new HTML. */
const NAMES = ["data-k", "data-slot", "data-conf", "data-budget", "data-pick", "data-level", "data-goal", "data-mode", "data-scroll-pick", "data-casts", "data-attack", "data-roll", "data-buff", "data-buff-lv", "data-item", "data-weak", "data-sort", "data-id"];

const typing = new WeakSet<EventTarget>(); // controls holding text that is not committed yet

function selectorOf(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${CSS.escape(el.id)}`;
  const names = el.hasAttribute("data-scroll") ? ["data-scroll", "data-src"] : NAMES.filter((n) => el.hasAttribute(n)).slice(0, 1);
  return names.length ? tag + names.map((n) => `[${n}="${CSS.escape(el.getAttribute(n) ?? "")}"]`).join("") : null;
}

/** The elements from just under `top` down to `el`. */
function pathTo(el: Element, top: ParentNode): Element[] {
  const out: Element[] = [];
  for (let x: Element | null = el; x && x !== top; x = x.parentElement) out.unshift(x);
  return out;
}

function syncAttributes(el: Element, next: Element): void {
  for (const { name } of [...el.attributes]) {
    // never fold a <details> the reader is working in
    if (!next.hasAttribute(name) && !(name === "open" && el.tagName === "DETAILS")) el.removeAttribute(name);
  }
  for (const { name, value } of [...next.attributes]) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function syncControl(el: Element, next: Element): void {
  if (el.tagName === "INPUT") {
    const a = el as HTMLInputElement;
    const b = next as HTMLInputElement;
    if (a.type === "checkbox") a.checked = b.checked;
    else if (!typing.has(a) && a.value !== b.value) a.value = b.value;
  } else if (el.tagName === "SELECT") {
    const a = el as HTMLSelectElement;
    const b = next as HTMLSelectElement;
    const value = b.value;
    const same = a.length === b.length && [...a.options].every((o, i) => o.value === b.options[i]!.value && o.text === b.options[i]!.text);
    if (!same) a.replaceChildren(...b.childNodes);
    if (a.value !== value) a.value = value;
  } else if (el.innerHTML !== next.innerHTML) el.replaceChildren(...next.childNodes);
}

/** Like root.innerHTML = html, but the focused control (found by id or data-*) stays the same element. */
export function paint(root: HTMLElement, html: string): void {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const active = document.activeElement;
  const sel = active && active !== root && root.contains(active) ? selectorOf(active) : null;
  const twin = sel ? tpl.content.querySelector(sel) : null;
  const kept = active && twin ? pathTo(active, root) : [];
  const fresh = twin ? pathTo(twin, tpl.content) : [];
  if (!kept.length || kept.length !== fresh.length || kept.some((el, i) => el.tagName !== fresh[i]!.tagName)) {
    root.replaceChildren(tpl.content);
    return;
  }
  // Walk down to the control, swapping the neighbours at each step.
  let from: Element = root;
  let to: ParentNode = tpl.content;
  kept.forEach((el, i) => {
    const next = fresh[i]!;
    for (const n of [...from.childNodes]) if (n !== el) n.remove();
    let passed = false;
    for (const n of [...to.childNodes]) {
      if (n === next) passed = true;
      else from.insertBefore(n, passed ? null : el);
    }
    syncAttributes(el, next);
    from = el;
    to = next;
  });
  syncControl(active!, twin!);
}

const bound = new WeakMap<Element, Map<string, EventListener>>();
/** addEventListener for painted HTML: replaces the previous paint's handler, since the focused control outlives it. */
export function on<K extends keyof HTMLElementEventMap>(el: Element | null | undefined, type: K, fn: (e: HTMLElementEventMap[K]) => void): void {
  if (!el) return;
  const types = bound.get(el) ?? new Map<string, EventListener>();
  bound.set(el, types);
  const old = types.get(type);
  if (old) el.removeEventListener(type, old);
  types.set(type, fn as EventListener);
  el.addEventListener(type, fn as EventListener);
}

let pressed = false;
let timer = 0;
const waiting = new Set<() => void>();

function flush(): void {
  if (pressed) return;
  const jobs = [...waiting];
  waiting.clear();
  jobs.forEach((f) => f());
}
function flushSoon(): void {
  clearTimeout(timer);
  timer = window.setTimeout(flush);
}

/** Render after the current click, tap or key press is done. */
export function rerenderSoon(fn: () => void): void {
  waiting.add(fn);
  flushSoon();
}

export function initPaint(): void {
  const release = () => {
    pressed = false;
    if (waiting.size) flushSoon();
  };
  window.addEventListener("pointerdown", (e) => {
    // An open drop-down swallows the release, so a press on a <select> does not count.
    pressed = e.button === 0 && !(e.target as Element | null)?.closest?.("select");
  }, true);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("pointermove", (e) => { if (pressed && !e.buttons) release(); }, true); // released outside the window
  window.addEventListener("blur", release);
  window.addEventListener("input", (e) => { if (e.target) typing.add(e.target); }, true);
  for (const type of ["change", "focusout"]) window.addEventListener(type, (e) => { if (e.target) typing.delete(e.target); }, true);
}
