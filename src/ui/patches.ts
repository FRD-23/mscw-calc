import { loadPatch, type GameData, type PatchDiff, type PatchEntry, type PatchSection } from "../data";
import { tr } from "../i18n";
import { esc, n0, safeImg } from "./dom";
import { saveView, view } from "./view";

// Official Nexon notes per game version (filled by hand or by a future fetcher).
// Numbers in the diff come from the client; these links cover server-side
// changes the client cannot show (weapon multipliers, drop rates, events).
const OFFICIAL_NOTES: Record<string, Array<{ title: string; url: string }>> = {
  "3.0.0": [
    { title: "December Update: Hearth and Hollow Patch Notes", url: "https://www.nexon.com/maplestory/news/update/49578/december-update-hearth-and-hollow-patch-notes" },
    { title: "Classic World Cash Shop Update (Dec 9)", url: "https://www.nexon.com/maplestory/news/sale/49176/classic-world-cash-shop-update-dec-9" },
  ],
  "3.1.0": [
    { title: "Scheduled Minor Patch – December 17, 2026", url: "https://www.nexon.com/maplestory/news/maintenance/50498/scheduled-minor-patch-december-17-2026" },
  ],
};

const GROUPS: Array<{ key: string; label: () => string; sections: string[] }> = [
  { key: "all", label: () => tr("Tất cả", "All"), sections: [] },
  { key: "monsters", label: () => tr("Quái", "Monsters"), sections: ["monsters"] },
  { key: "maps", label: () => "Map", sections: ["maps"] },
  { key: "skills", label: () => "Skill", sections: ["skills"] },
  { key: "equipment", label: () => tr("Trang bị", "Equipment"), sections: ["equipment"] },
  { key: "items", label: () => "Item", sections: ["items", "crafting"] },
  { key: "quests", label: () => "Quest", sections: ["quests"] },
  { key: "fashion", label: () => "Fashion / Cash Shop", sections: ["cash_shop", "beauty"] },
  { key: "text", label: () => tr("Chữ trong game", "Game text"), sections: ["client_text"] },
];

let selectedId: string | null = view().patch?.selectedId ?? null;
let group = view().patch?.group ?? "all";

const KIND = ["added", "changed", "removed"] as const;
const kindLabel = (k: (typeof KIND)[number]) => ({ added: tr("Mới", "New"), changed: tr("Thay đổi", "Changed"), removed: tr("Bị xoá", "Removed") })[k];

function entryCard(e: PatchEntry, kind: (typeof KIND)[number]): string {
  const fields = e.fields ?? [];
  const meta = (e.meta ?? []).filter((m) => m.value).map((m) => `${esc(m.label)}: ${esc(m.value)}`).join(" · ");
  return `
  <div class="entry ${kind}">
    <div class="entry-head">
      ${safeImg(e.image, e.name)}
      <div>
        <b>${esc(e.name)}</b> <span class="tag ${kind === "added" ? "good" : kind === "removed" ? "bad" : ""}">${kindLabel(kind)}</span>
        ${(e.badges ?? []).map((b) => `<span class="tag">${esc(b)}</span>`).join("")}
        ${e.group ? `<span class="muted"> · ${esc(e.group)}</span>` : ""}
        ${meta ? `<div class="muted small">${meta}</div>` : ""}
      </div>
    </div>
    ${fields.length ? `<table class="diff">${fields.slice(0, 40).map((f) => (f.long || (f.before ?? "").length > 40 || (f.after ?? "").length > 40)
      ? `<tr><th>${esc(f.label)}</th><td colspan="2"><details><summary>${tr("Xem thay đổi chữ", "Show text change")}</summary><div class="before">${esc(f.before)}</div><div class="after">${esc(f.after)}</div></details></td></tr>`
      : `<tr><th>${esc(f.label)}</th><td class="before">${esc(f.before ?? "–")}</td><td class="after">→ ${esc(f.after ?? "–")}</td></tr>`).join("")}
      ${fields.length > 40 ? `<tr><td colspan="3" class="muted">${tr(`… và ${fields.length - 40} dòng nữa`, `… and ${fields.length - 40} more lines`)}</td></tr>` : ""}</table>` : ""}
    ${e.description && kind === "added" ? `<p class="muted small">${esc(e.description)}</p>` : ""}
  </div>`;
}

function sectionBlock(s: PatchSection): string {
  const total = s.counts.added + s.counts.changed + s.counts.removed;
  if (!total) return "";
  const list = (["changed", "added", "removed"] as const).flatMap((k) => (s[k] ?? []).map((e) => entryCard(e, k)));
  return `
  <details class="section" ${total <= 30 ? "open" : ""}>
    <summary><b>${esc(s.label)}</b> <span class="muted small">${tr(`${s.counts.changed} thay đổi · ${s.counts.added} mới · ${s.counts.removed} xoá`, `${s.counts.changed} changed · ${s.counts.added} new · ${s.counts.removed} removed`)}</span></summary>
    ${s.note ? `<p class="hint">${esc(s.note)}</p>` : ""}
    <div class="entries">${list.join("")}</div>
  </details>`;
}

function renderDiff(el: HTMLElement, diff: PatchDiff, version: string | null): void {
  const g = GROUPS.find((x) => x.key === group)!;
  const sections = diff.sections.filter((s) => g.key === "all" || g.sections.includes(s.key));
  const official = version ? OFFICIAL_NOTES[version] ?? [] : [];
  el.innerHTML = `
    <div class="card-head"><div><h2>${esc(diff.before.label)} → ${esc(diff.after.label)}</h2>
    <p class="desc">${tr(`Từ ${esc(diff.before.date)}${diff.before.version ? ` (v${esc(diff.before.version)})` : ""} tới ${esc(diff.after.date)}${diff.after.version ? ` (v${esc(diff.after.version)})` : ""}`, `From ${esc(diff.before.date)}${diff.before.version ? ` (v${esc(diff.before.version)})` : ""} to ${esc(diff.after.date)}${diff.after.version ? ` (v${esc(diff.after.version)})` : ""}`)}
      · ${tr(`${n0(diff.totals.changed)} thay đổi · ${n0(diff.totals.added)} mới · ${n0(diff.totals.removed)} xoá`, `${n0(diff.totals.changed)} changed · ${n0(diff.totals.added)} new · ${n0(diff.totals.removed)} removed`)}</p></div></div>
    <div class="notice"><span class="ic">i</span><p>
      ${tr("Danh sách này so sánh <b>file game</b> giữa hai bản, nên số liệu là chính xác. Những thay đổi nằm ở server (hệ số vũ khí, drop rate, sự kiện) không có ở đây.", "This list compares the <b>game files</b> of two versions, so the numbers are exact. Server-side changes (weapon multipliers, drop rates, events) are not here.")}
      ${official.length ? `${tr("Ghi chú chính thức", "Official notes")}: ${official.map((o) => `<a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.title)}</a>`).join(" · ")}` : tr("Chưa có link ghi chú chính thức cho bản này.", "No official notes linked for this version yet.")}
    </p></div>
    <div class="chips" style="margin:14px 0" role="group" aria-label="${esc(tr("Lọc theo mục", "Filter by category"))}">${GROUPS.map((x) => {
      const n = x.key === "all" ? diff.totals.added + diff.totals.changed + diff.totals.removed
        : diff.sections.filter((s) => x.sections.includes(s.key)).reduce((t, s) => t + s.counts.added + s.counts.changed + s.counts.removed, 0);
      return `<button type="button" class="chip" aria-pressed="${x.key === group}" data-g="${x.key}" ${n ? "" : "disabled"}>${esc(x.label())} <span>${n}</span></button>`;
    }).join("")}</div>
    ${sections.map(sectionBlock).join("") || `<p class="hint">${tr("Không có thay đổi ở mục này.", "No changes in this category.")}</p>`}
    <p class="hint" style="margin-top:14px">${tr("Nguồn: OSMS Data Explorer (so sánh dữ liệu client giữa các build), CC BY 4.0. Hình ảnh © Nexon.", "Source: OSMS Data Explorer (client data compared between builds), CC BY 4.0. Images © Nexon.")}</p>`;
  el.querySelectorAll<HTMLButtonElement>(".chip").forEach((b) => b.addEventListener("click", () => { group = b.dataset.g!; renderDiff(el, diff, version); }));
}

export function renderPatches(root: HTMLElement, data: GameData): void {
  saveView({ patch: { selectedId, group } });
  const list = data.patches;
  if (!selectedId && list[0]) selectedId = list[0].id;
  root.innerHTML = `
  <div class="patch-grid">
    <nav class="card patch-list" aria-label="${esc(tr("Các bản cập nhật", "Updates"))}">
      <div class="eyebrow">${tr("Các bản cập nhật", "Updates")}</div>
      ${list.map((p) => `<button type="button" class="patch-item" aria-current="${p.id === selectedId}" data-id="${esc(p.id)}">
        <b>${esc(p.label)}</b><span>${esc(p.phase ?? p.kind)}</span></button>`).join("")}
    </nav>
    <section class="card" id="diff" aria-live="polite"><p class="hint">${tr("Đang tải…", "Loading…")}</p></section>
  </div>`;
  root.querySelectorAll<HTMLButtonElement>(".patch-item").forEach((b) => b.addEventListener("click", () => { selectedId = b.dataset.id!; renderPatches(root, data); }));
  const el = root.querySelector<HTMLElement>("#diff")!;
  const entry = list.find((p) => p.id === selectedId);
  if (!entry) { el.innerHTML = `<p class="hint">${tr("Chưa có dữ liệu patch.", "No patch data yet.")}</p>`; return; }
  loadPatch(entry.id)
    .then((d) => renderDiff(el, d, entry.afterVersion))
    .catch((e: Error) => { el.innerHTML = `<div class="notice bad"><span class="ic">!</span><p>${tr("Không tải được", "Could not load")}: ${esc(e.message)}</p></div>`; });
}
