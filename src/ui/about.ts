// About page: what the site is, how it works, what it cannot do, and privacy.

import type { GameData } from "../data";
import { tr } from "../i18n";
import { esc } from "./dom";

export function renderAbout(root: HTMLElement, data: GameData, goSources: () => void): void {
  root.innerHTML = `
  <div class="card prose about">
    <div class="card-head"><div><h2>${tr("Giới thiệu", "About")}</h2>
      <p class="desc">${tr("Công cụ cá nhân, miễn phí, cho người chơi MapleStory Classic World (Global).", "A free, personal tool for MapleStory Classic World (Global) players.")}</p></div></div>

    <section>
      <h3>${tr("Web này làm gì", "What it does")}</h3>
      <ul>
        <li>${tr("Tính damage mỗi hit và <b>xác suất hạ quái trong N lần</b>, tính chính xác từ phân bố damage chứ không lấy trung bình.", "Works out damage per hit and the <b>chance to kill in N casts</b>, exactly from the damage distribution rather than an average.")}</li>
        <li>${tr("Đổi chỉ số ra W.ATK để biết nên nâng gì; tính cả buff party, thuốc và mũi tên/phi tiêu.", "Converts stats into W.ATK so you know what to raise; party buffs, potions and arrows/stars included.")}</li>
        <li>${tr("Kế hoạch sớ: tìm cách đập sớ rẻ nhất để đạt số hit bạn muốn, theo giá chợ cập nhật mỗi ngày.", "Scroll planner: the cheapest way to reach the hit count you want, at market prices updated daily.")}</li>
        <li>${tr("Bảng quái, công thức, và thay đổi dữ liệu game qua từng bản.", "Monster table, formulas, and game-data changes build by build.")}</li>
      </ul>
    </section>

    <section>
      <h3>${tr("Tính thế nào", "How it computes")}</h3>
      <p>${tr("Công thức damage theo MeowDB/NiaDB (Classic World), viết lại trong code và kiểm bằng dải ATTACK trong game. Chỉ số quái, skill, đồ lấy từ dữ liệu client qua OSMS Data Explorer, tự đồng bộ mỗi ngày. Mọi con số đều do code tính; không có số nào đoán tay.", "Damage formulas follow MeowDB/NiaDB (Classic World), rewritten in code and checked against the in-game ATTACK range. Monster, skill and item stats come from the client data via OSMS Data Explorer, synced daily. Every number is computed by code; none is guessed.")}</p>
    </section>

    <section>
      <h3>${tr("Chưa làm được", "What it cannot do yet")}</h3>
      <ul>
        <li>${tr("Chưa tính tỉ lệ đánh trượt (accuracy với avoid của quái).", "Miss chance (accuracy vs avoid) is not modelled yet.")}</li>
        <li>${tr("Kế hoạch sớ bỏ qua sớ Chaos (nổ đồ).", "The planner leaves out Chaos scrolls (they can destroy the item).")}</li>
        <li>${tr("Giá chợ là median giá bán gần đây của trang khác; giá thật lúc bạn mua có thể khác.", "Market prices are another site's median of recent sales; what you pay can differ.")}</li>
        <li>${tr("Một vài skill (Final Attack, Arrow Bomb, Poison Breath) chưa đủ dữ liệu.", "A few skills (Final Attack, Arrow Bomb, Poison Breath) lack data.")}</li>
      </ul>
    </section>

    <section>
      <h3>${tr("Dữ liệu của bạn", "Your data")}</h3>
      <p>${tr("Build, kế hoạch, giá bạn sửa và vị trí đang xem chỉ lưu trong trình duyệt của bạn. Web không có tài khoản, không có server, không theo dõi. Xoá lúc nào cũng được ở tab Nguồn.", "Your build, plan, edited prices and view position stay in your browser. There are no accounts, no server and no tracking. Clear them any time on the Sources tab.")}</p>
    </section>

    <section>
      <h3>${tr("Nguồn và bản quyền", "Sources and rights")}</h3>
      <p>${tr("Dữ liệu game: OSMS Data Explorer (CC BY 4.0). Công thức: MeowDB/NiaDB. Giá chợ: maplestory-classic.com. MapleStory, tên, hình ảnh và chỉ số trong game © Nexon. Trang phi thương mại, không liên quan Nexon.", "Game data: OSMS Data Explorer (CC BY 4.0). Formulas: MeowDB/NiaDB. Market prices: maplestory-classic.com. MapleStory and all in-game names, images and stats © Nexon. Non-commercial, not affiliated with Nexon.")}
        <button type="button" class="btn-link" id="to-sources">${tr("Xem đầy đủ ở tab Nguồn", "Full list on the Sources tab")}</button></p>
      <p class="hint">${tr(`Dữ liệu hiện tại: build ${esc(data.meta.clientBuild.slice(0, 8))}.`, `Current data: build ${esc(data.meta.clientBuild.slice(0, 8))}.`)}</p>
    </section>
  </div>`;
  root.querySelector("#to-sources")?.addEventListener("click", goSources);
}
