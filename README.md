# MSCW Damage Calculator (unofficial)

Trang cá nhân, phi thương mại để tính damage, xác suất hạ quái trong N lần đánh, quy đổi chỉ số, lên kế hoạch đập sớ theo số hit và ngân sách, và xem patch notes của **MapleStory Classic World**. Có tiếng Việt và tiếng Anh (`?lang=en` để mở thẳng bản tiếng Anh). Không liên quan tới Nexon.

- **Dữ liệu quái, skill, vũ khí, so sánh patch:** [OSMS Data Explorer](https://osmsdataexplorer.com), CC BY 4.0 (trích từ file game).
- **Công thức damage:** [MeowDB / NiaDB](https://meowdb.com/msclassic/formulas/damage), viết lại trong `src/engine/`.
- MapleStory và mọi tên, hình ảnh, chỉ số trong game © Nexon.

## Cấu trúc

| Thư mục | Nội dung |
|---|---|
| `src/engine/` | Engine tính toán, TypeScript thuần (không DOM): công thức, ruleset theo patch, đòn đánh vs quái, so sánh nâng cấp |
| `src/engine/killchance.ts` | Xác suất hạ quái trong N lần: cộng dồn chính xác phân bố damage từng hit (2 lần roll, crit riêng từng hit) |
| `src/engine/planner.ts` | Kế hoạch sớ: đổi chỉ số ra W.ATK theo mốc, quy hoạch động theo slot (sớ trượt vẫn mất slot), 3 cách đập, mô phỏng chi phí |
| `src/ui/` | Giao diện: Tính damage, Kế hoạch sớ, Quái, Công thức, Patch notes, Nguồn |
| `src/ui/paint.ts` | Vẽ lại tab sau mỗi lần sửa số mà không làm mất ô đang gõ hay cú bấm đang dở |
| `src/i18n.ts` | Tiếng Việt / tiếng Anh: mọi chữ viết dạng `tr(vi, en)` ngay chỗ dùng |
| `src/prices.json` | Giá sớ mặc định (nhập tay, 2 nguồn). Sửa trên web rồi bấm "Copy JSON giá" để cập nhật file này |
| `scripts/sync-osms.mjs` | Đồng bộ dữ liệu OSMS: chỉ tải file đổi sha256, kiểm tra, rồi mới ghi (fail-closed) |
| `public/data/` | Dữ liệu web dùng (do script sync tạo) |
| `data/` | Trạng thái sync + bản gốc OSMS để lần sau chỉ tải phần thay đổi |
| `tests/` | Golden test (dải ATTACK trong game), property test, test dữ liệu |
| `.github/workflows/sync-deploy.yml` | Tự đồng bộ 2 ngày/lần + nút "Run workflow", test, build, deploy GitHub Pages |

## Đưa lên GitHub Pages (một lần)

1. Tạo repo mới trên GitHub (public để Actions miễn phí), rồi push toàn bộ thư mục này lên nhánh `main`.
2. Vào **Settings → Pages → Build and deployment → Source**, chọn **GitHub Actions**.
3. Vào tab **Actions → Sync data & deploy → Run workflow** để chạy lần đầu.
4. Trang sẽ có ở `https://<tên-github>.github.io/<tên-repo>/`.

Sau đó workflow tự chạy 2 ngày một lần (03:17 giờ Việt Nam). Sau mỗi patch có thể bấm **Run workflow** để cập nhật ngay. Nếu sync, test hoặc build lỗi thì không deploy, trang giữ bản cũ.

## Chạy trên máy

```bash
npm install
npm run sync      # tải dữ liệu OSMS (lần sau chỉ tải phần thay đổi)
npm test          # golden + property + data tests
npm run dev       # mở http://localhost:5173
```

## Khi có patch mới làm thay đổi công thức

Nexon thường không công bố hệ số (ví dụ patch 9/12 chỉ ghi "nỏ mạnh hơn"). Cách cập nhật an toàn:

1. Trước và sau patch, chụp bảng CHARACTER STAT (dải ATTACK, chỉ số, tổng W.ATK).
2. Thêm ruleset mới trong `src/engine/rulesets.ts` (không sửa ruleset cũ).
3. Thêm golden test vào `tests/golden/attack-range.json` với ảnh chụp mới.
4. `npm test` phải xanh. Tab Tính damage có ô "So với dải ATTACK trong game" để kiểm tra nhanh.

## Độ tin cậy

- **verified:** khớp số trong game. Hiện có hệ số nỏ 2.7 (sau 9/12) và 2.5 (trước), mastery 0.77.
- **published:** MeowDB công bố, chưa có ảnh đối chiếu.
- **inferred / model:** suy luận. Khi các nguồn lệch nhau, trang hiện cảnh báo và tính cả hai phương án.
- Không có: drop rate, shop, thời gian hồi quái (nằm ở server), tỉ lệ đánh trúng quái.

## Giá chợ tự động

`scripts/sync-market.mjs` tải file công khai `https://maplestory-classic.com/market.json` mỗi ngày một lần (GitHub Actions, 13:17 UTC), giữ các dòng sớ, ghép theo tên sang ID sớ và ghi `public/data/market.json`. Tải lỗi thì giữ bản cũ. Trên web, giá chợ là cột "Giá chợ (tự động)"; giá nhập tay trong `src/prices.json` cũ hơn 7 ngày so với giá chợ thì không tính vào trung bình. Chạy tay: `npm run sync:market` (hoặc `MARKET_FILE=đường/dẫn.json npm run sync:market` với bản tải sẵn).
