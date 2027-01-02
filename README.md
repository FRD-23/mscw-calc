# MSCW Damage Calculator (unofficial)

Trang cá nhân, phi thương mại để tính damage, xác suất hạ quái trong N lần đánh, quy đổi chỉ số, lên kế hoạch ép sớ theo số slot và ngân sách, và xem patch notes của **MapleStory Classic World**. Có tiếng Việt và tiếng Anh: lần đầu mở, web chọn theo ngôn ngữ và múi giờ của máy (`?lang=en` để mở thẳng bản tiếng Anh). Web đang chạy ở <https://mscw-calc.pages.dev> và <https://frd-23.github.io/mscw-calc/>. Không liên quan tới Nexon.

- **Dữ liệu quái, skill, vũ khí, so sánh patch:** [OSMS Data Explorer](https://osmsdataexplorer.com), CC BY 4.0 (trích từ file game).
- **Công thức damage:** [MeowDB / NiaDB](https://meowdb.com/msclassic/formulas/damage), viết lại trong `src/engine/`.
- MapleStory và mọi tên, hình ảnh, chỉ số trong game © Nexon.

## Cấu trúc

| Thư mục | Nội dung |
|---|---|
| `src/engine/` | Engine tính toán, TypeScript thuần (không DOM): công thức, ruleset theo patch, đòn đánh vs quái, so sánh nâng cấp |
| `src/engine/killchance.ts` | Xác suất hạ quái trong N lần: cộng dồn chính xác phân bố damage từng hit (2 lần roll, crit riêng từng hit) |
| `src/engine/leveling.ts` | Bảng EXP lên cấp, nhân vật sau N level |
| `src/engine/planner.ts` | Kế hoạch sớ: tìm cách ép làm tăng tỉ lệ hạ quái trong N lần nhiều nhất cho mỗi meso (quy hoạch động theo slot, sớ trượt vẫn mất slot), rồi kiểm lại bằng công thức đầy đủ |
| `src/ui/planner-thread.ts`, `planner-worker.ts` | Chạy phần tìm kế hoạch và bảng "muốn hạ nhanh hơn thì cần gì" ở luồng riêng để trang không bị đứng |
| `src/engine/breakdown.ts`, `src/ui/explain.ts` | Tách công thức damage thành từng bước với số của người dùng, và hệ số từng đòn của class |
| `src/ui/track.ts` | Thanh theo dõi ở mọi tab: số lần hạ, damage mỗi hit, chỉ số |
| `src/ui/swap.ts` | So vũ khí đang cầm với vũ khí muốn đổi |
| `src/ui/chars.ts` | Lưu nhiều nhân vật trong trình duyệt |
| `src/ui/` | Giao diện: Tính damage, Kế hoạch sớ, Quái, Công thức, Patch notes, Nguồn |
| `src/ui/paint.ts` | Vẽ lại tab sau mỗi lần sửa số mà không làm mất ô đang gõ hay cú bấm đang dở |
| `src/i18n.ts` | Tiếng Việt / tiếng Anh: mọi chữ viết dạng `tr(vi, en)` ngay chỗ dùng |
| `src/prices.json` | Giá sớ mặc định (nhập tay, 2 nguồn). Sửa trên web rồi bấm "Copy JSON giá nhập tay" để cập nhật file này |
| `scripts/sync-osms.mjs` | Đồng bộ dữ liệu OSMS: chỉ tải file đổi sha256, kiểm tra, rồi mới ghi (fail-closed) |
| `scripts/check-data.mjs` | Kiểm dữ liệu và giá mới tải về có hợp lý không; thấy lạ thì giữ bản cũ |
| `public/data/` | Dữ liệu web dùng (do script sync tạo) |
| `data/` | Trạng thái sync + bản gốc OSMS để lần sau chỉ tải phần thay đổi |
| `tests/` | Golden test (dải ATTACK trong game), property test. `tests/data/` kiểm dữ liệu đang dùng thật (`npm run test:data`) |
| `.github/workflows/sync-deploy.yml` | Tự đồng bộ mỗi ngày + nút "Run workflow", test, build, đưa lên GitHub Pages và Cloudflare Pages |

## Đưa lên GitHub Pages (một lần)

1. Tạo repo mới trên GitHub (public để Actions miễn phí), rồi push toàn bộ thư mục này lên nhánh `main`.
2. Vào **Settings → Pages → Build and deployment → Source**, chọn **GitHub Actions**.
3. Vào tab **Actions → Sync data & deploy → Run workflow** để chạy lần đầu.
4. Trang sẽ có ở `https://<tên-github>.github.io/<tên-repo>/`.

Sau đó workflow tự chạy theo lịch 4 lần mỗi ngày (2:17, 8:17, 14:17, 20:17 giờ Việt Nam). GitHub hay chạy trễ hoặc bỏ bớt lượt khi bận, nên để dư lượt; không có gì mới thì lượt đó không đổi gì. Sau mỗi patch có thể bấm **Run workflow** để cập nhật ngay.

Khi có trục trặc:

- Dữ liệu game và giá chợ độc lập với nhau: một bên lỗi hoặc trông không hợp lý thì bên đó giữ bản cũ, phần còn lại vẫn cập nhật. Bước **Report** báo đỏ và GitHub gửi email.
- Patch lớn thật sự làm dữ liệu đổi nhiều hơn bình thường thì xem lượt chạy lỗi, rồi bấm **Run workflow** và chọn "Accept data or prices that changed more than usual".
- Test hoặc build lỗi thì không đưa lên, trang giữ bản cũ.

Bản Cloudflare Pages (`mscw-calc.pages.dev`) cần hai secret của repo: `CLOUDFLARE_API_TOKEN` và `CLOUDFLARE_ACCOUNT_ID`. Không có thì bước đó tự bỏ qua.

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
4. `npm test` phải xanh. Tab Tính damage có phần "Đối chiếu dải ATTACK trong game" để kiểm tra nhanh.

## Độ tin cậy

- **verified:** khớp số trong game. Hiện có hệ số nỏ 2.7 (sau 9/12) và 2.5 (trước), mastery 0.77.
- **published:** MeowDB công bố, chưa có ảnh đối chiếu.
- **inferred / model:** suy luận. Khi các nguồn lệch nhau, trang hiện cảnh báo và tính cả hai phương án.
- Không có: drop rate, shop, thời gian hồi quái (nằm ở server), tỉ lệ đánh trúng quái.

## Giá chợ tự động

`scripts/sync-market.mjs` tải file công khai `https://maplestory-classic.com/market.json` khoảng một lần mỗi ngày (GitHub Actions; bản đang có chưa quá 23 giờ thì không tải), giữ các dòng sớ, ghép theo tên sang ID sớ và ghi `public/data/market.json`. Tải lỗi, file sai định dạng hoặc giá nhảy bất thường thì giữ bản cũ. Trên web, giá chợ là cột "Giá chợ (tự động)"; giá nhập tay trong `src/prices.json` cũ hơn 7 ngày so với giá chợ thì không tính vào trung bình. Chạy tay: `npm run sync:market` (hoặc `MARKET_FILE=đường/dẫn.json npm run sync:market` với bản tải sẵn).
