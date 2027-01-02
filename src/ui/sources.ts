import { RULESETS, STALE_DAYS } from "../engine";
import type { GameData } from "../data";
import { tr, tx } from "../i18n";
import { esc, n0, timeAgo } from "./dom";

export function renderSources(root: HTMLElement, data: GameData): void {
  const m = data.meta;
  root.innerHTML = `
  <div class="card prose">
    <div class="card-head"><div><h2>${tr("Dữ liệu và nguồn", "Data and sources")}</h2></div></div>
    <table class="kv" style="max-width:640px">
      <tr><th>${tr("Build client", "Client build")}</th><td><code>${esc(m.clientBuild.slice(0, 12))}</code></td></tr>
      <tr><th>${tr("Dữ liệu OSMS cập nhật", "OSMS data updated")}</th><td>${esc(m.dataUpdatedAt)}</td></tr>
      <tr><th>${tr("File trên web đổi lần cuối", "Files here last changed")}</th><td>${esc(m.syncedAt)} (${timeAgo(m.syncedAt)})</td></tr>
      <tr><th>${tr("Số lượng", "Counts")}</th><td>${tr(`${n0(m.counts.monsters ?? 0)} quái · ${n0(m.counts.skills ?? 0)} skill · ${n0(m.counts.weapons ?? 0)} vũ khí · ${n0(m.counts.scrolls ?? 0)} sớ · ${n0(m.counts.patches ?? 0)} bản so sánh patch`, `${n0(m.counts.monsters ?? 0)} monsters · ${n0(m.counts.skills ?? 0)} skills · ${n0(m.counts.weapons ?? 0)} weapons · ${n0(m.counts.scrolls ?? 0)} scrolls · ${n0(m.counts.patches ?? 0)} patch diffs`)}</td></tr>
    </table>

    <section>
      <h3>${tr("Nguồn", "Sources")}</h3>
      <ul>
        <li><b>${tr("Chỉ số quái, skill, vũ khí, sớ, so sánh patch", "Monster, skill, weapon and scroll stats, patch diffs")}:</b> Data from <a href="https://osmsdataexplorer.com" target="_blank" rel="noopener">OSMS Data Explorer</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>. ${tr("Dữ liệu được trích từ file game (WZ) bởi OSMS; trang này chỉ tải bản công khai của họ. <b>Đã chỉnh sửa:</b> lọc bớt trường, đổi định dạng cho máy tính damage, sao chép icon về trang.", "OSMS extracts the data from the game files (WZ); this page only downloads their public copy. <b>Changes made:</b> fewer fields, reshaped for the calculator, icons copied onto this site.")}</li>
        <li><b>${tr("Công thức damage", "Damage formulas")}:</b> MeowDB / NiaDB, <a href="https://meowdb.com/msclassic/formulas/damage" target="_blank" rel="noopener">Damage formulas</a> ${tr("và", "and")} <a href="https://meowdb.com/msclassic/patch-notes/2026-12-09" target="_blank" rel="noopener">${tr("phân tích patch 9/12", "the Dec 9 patch analysis")}</a>. ${tr("Công thức được viết lại trong code, không sao chép trang.", "The formulas are rewritten in code, not copied.")}</li>
        <li><b>${tr("Đối chiếu công thức và hệ số", "Formulas and multipliers, cross-checked")}:</b> ${tr(`<a href="https://osmsdataexplorer.com" target="_blank" rel="noopener">OSMS</a> (đọc từ client v3.0.0), <a href="https://henesys.gg/guides/formulas" target="_blank" rel="noopener">henesys.gg</a> và <a href="https://ms-classic.com/guides/damage-formula-explained" target="_blank" rel="noopener">ms-classic.com</a> (ví dụ tính sẵn). Cả ba khớp với công thức của trang, xem ngày 2/1/2027.`, `<a href="https://osmsdataexplorer.com" target="_blank" rel="noopener">OSMS</a> (read from the v3.0.0 client), <a href="https://henesys.gg/guides/formulas" target="_blank" rel="noopener">henesys.gg</a> and <a href="https://ms-classic.com/guides/damage-formula-explained" target="_blank" rel="noopener">ms-classic.com</a> (worked examples). All three agree with this page, checked Jan 2, 2027.`)}</li>
        <li><b>${tr("Hệ số nỏ 2.7", "Crossbow multiplier 2.7")}:</b> ${tr("đã đối chiếu với dải ATTACK trong game (637–815 sau patch, 585–747 trước patch).", "checked against the in-game ATTACK range (637–815 after the patch, 585–747 before).")}</li>
        <li><b>${tr("Giá chợ (tự động)", "Market prices (automatic)")}:</b> ${tr(`median giá bán gần đây từ <a href="https://maplestory-classic.com/market" target="_blank" rel="noopener">maplestory-classic.com</a>, lấy từ file công khai market.json khoảng một lần mỗi ngày (lịch chạy GitHub, có thể trễ vài giờ). Chỉ giữ các dòng sớ. Trang đó không nói họ thu thập giá thế nào.`, `median of recent sales from <a href="https://maplestory-classic.com/market" target="_blank" rel="noopener">maplestory-classic.com</a>, read from its public market.json about once a day (GitHub schedule, which can be a few hours late). Only scroll rows are kept. That site does not say how it collects prices.`)}</li>
        <li><b>${tr("Giá nhập tay", "Hand-typed prices")}:</b> ${tr(`meso.watch và NiaDB Market (không có API công khai; NiaDB cần xin phép nếu lấy tự động), giá NPC. Giá nhập tay cũ hơn ${STALE_DAYS} ngày so với giá chợ thì không tính.`, `meso.watch and NiaDB Market (no public API; NiaDB asks for permission before automated access), NPC prices. Hand-typed prices more than ${STALE_DAYS} days older than the market price are not counted.`)}</li>
      </ul>
    </section>

    <section>
      <h3>${tr("Bản công thức (ruleset)", "Formula versions (rulesets)")}</h3>
      <ul>${RULESETS.map((r) => `<li><b>${esc(tx(r.patch))}</b> (${tr("từ", "from")} ${esc(r.effectiveFrom)}): ${esc(tx(r.notes))}</li>`).join("")}</ul>
    </section>

    <section>
      <h3>${tr("Độ tin cậy", "Confidence")}</h3>
      <ul>
        <li><b>verified</b>: ${tr("đã đối chiếu với số trong game. Hiện có: hệ số nỏ, mastery 0.77.", "checked against in-game numbers. So far: crossbow multiplier, mastery 0.77.")}</li>
        <li><b>published</b>: ${tr("có nguồn công bố, chưa có ảnh chụp đối chiếu.", "published by a source, no screenshot check yet.")}</li>
        <li><b>inferred / model</b>: ${tr("suy luận hoặc mô hình. Trang sẽ cảnh báo và hiện cả hai phương án khi các nguồn lệch nhau.", "inferred or modelled. The page warns and shows both readings when sources disagree.")}</li>
        <li>${tr("Muốn nâng độ tin cậy cho class khác: chụp bảng CHARACTER STAT (dải ATTACK + chỉ số + W.ATK) trước và sau mỗi patch.", "To raise confidence for other classes: screenshot the CHARACTER STAT window (ATTACK range + stats + W.ATK) before and after each patch.")}</li>
      </ul>
    </section>

    <section>
      <h3>${tr("Chưa có / chưa chắc", "Missing or unsure")}</h3>
      <ul>
        <li>${tr("Drop rate, shop NPC, thời gian hồi quái: nằm ở server, không có trong file game.", "Drop rates, NPC shops, respawn times: server-side, not in the game files.")}</li>
        <li>${tr("Tỉ lệ đánh trúng: công thức NiaDB, khớp các ví dụ của họ, mới có một ảnh trong game (Crossbowman lv 64: công thức ra 128, game hiện 131 gồm cả đồ), chưa đếm số lần trượt thật. Phép cũng có thể trượt theo bản mới nhất của NiaDB; một số trang khác vẫn ghi phép luôn trúng.", "Hit chance: NiaDB's formula, which matches their own examples with one in-game screenshot so far (lv 64 Crossbowman: 128 by formula, 131 shown with gear) and no counted misses. Spells can miss too per NiaDB's latest version; some other sites still say they never do.")}</li>
        <li>${tr("EXP có bị giảm khi quái lệch level nhiều hay không: chưa nguồn nào xác nhận, trang dùng EXP gốc.", "Whether EXP drops when the monster is far from your level: no source confirms it, so base EXP is used.")}</li>
        <li>${tr("Tỉ lệ 60% chém / 40% đâm và +20 Attack Power của Claw Mastery: theo NiaDB và file game, chưa có ảnh trong game để đối chiếu.", "The 60% swing / 40% stab odds and Claw Mastery's +20 Attack Power: from NiaDB and the game files, not yet checked against a screenshot.")}</li>
      </ul>
    </section>

    <section>
      <h3>${tr("Dữ liệu lưu trên máy này", "Saved on this device")}</h3>
      <p>${tr("Build, kế hoạch sớ, giá bạn sửa, tab và vị trí đang xem được lưu trong trình duyệt này để lần sau mở lại đúng chỗ cũ. Không gửi đi đâu; người khác dùng link này có bản lưu riêng của họ.", "Your build, scroll plan, edited prices, tab and scroll position are kept in this browser so the page reopens where you left it. Nothing is sent anywhere; other people using this link get their own saves.")}</p>
      <button type="button" class="btn" id="clear-saved">${tr("Xoá dữ liệu đã lưu và bắt đầu lại", "Clear saved data and start over")}</button>
    </section>

    <p class="hint" style="margin-top:16px">${tr("Trang cá nhân, phi thương mại, không liên quan tới Nexon. MapleStory và mọi tên, hình ảnh, chỉ số trong game © Nexon.", "Personal, non-commercial page, not affiliated with Nexon. MapleStory and all in-game names, images and stats © Nexon.")}</p>
  </div>`;
  // Two clicks instead of confirm(): dialogs can be blocked where the page is embedded.
  const clear = root.querySelector<HTMLButtonElement>("#clear-saved");
  clear?.addEventListener("click", () => {
    if (clear.dataset.armed !== "1") {
      clear.dataset.armed = "1";
      clear.textContent = tr("Bấm lần nữa để xoá", "Click again to clear");
      setTimeout(() => { if (clear.isConnected) { clear.dataset.armed = ""; clear.textContent = tr("Xoá dữ liệu đã lưu và bắt đầu lại", "Clear saved data and start over"); } }, 4000);
      return;
    }
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith("mscw-calc.")) localStorage.removeItem(k);
    } catch { /* storage unavailable */ }
    location.hash = "";
    location.reload();
  });
}
