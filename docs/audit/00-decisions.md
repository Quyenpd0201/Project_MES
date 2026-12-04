# 00 — Các quyết định đã chốt

> File này là **nguồn ưu tiên cao nhất** khi có xung đột với 9 file audit hay 2 file trong `docs/specs/`.
> Mỗi quyết định ghi: ngày chốt, nội dung, lý do, và việc phải làm theo. Đã chốt thì **không đề xuất lại**.

## Đã chốt

### D1 — Câu báo lỗi khi lệnh đã Hoàn thành mà gửi dòng phân công MỚI
- **Ngày:** 2026-12-02
- **Chốt:** Giữ nguyên code hiện tại. Không đổi thứ tự các chốt chặn.
- **Nghĩa là:** chốt chặn "chưa xuất NVL nên chưa thêm dòng Thổi/Cắt được" (`productionController.js:1402-1404`) chạy **trước** chốt "lệnh đã hoàn thành". Nên lệnh đã Hoàn thành, đã trả hết NVL, nếu gửi **dòng mới** thì nhận câu "chưa xuất NVL…". Quyết định R9 trước đây (ngày 2026-11-25) **chỉ còn áp dụng cho dòng đã có sẵn**.
- **Đã làm theo:** sửa 6 test theo hành vi này; thêm test `R9b` khóa lại hành vi mới (`tests/nvl.review1.api.test.js`). Không sửa code nghiệp vụ.

### D2 — Test `M3` (migration tự đổi tên công ty)
- **Ngày:** 2026-12-02
- **Chốt:** Xóa test `M3: giá trị cũ → đổi sang giá trị mới`.
- **Lý do:** khối `M3` trong `schema_consolidated.sql` đã được cố ý làm trống ngày 2026-11-23, vì nó chạy lại mỗi lần phát hành và ghi đè tên/địa chỉ công ty mà người dùng tự sửa ở màn Cài đặt. Test đang kiểm một hành vi đã bị bỏ.
- **Đã làm theo:** xóa đúng test đó, giữ test `M3: giá trị đã chỉnh tay → giữ nguyên` (chính test này mới khóa đúng quyết định). Thông tin công ty **chỉ** sửa ở màn Cài đặt; migrate chỉ `INSERT … ON CONFLICT DO NOTHING`.

### D3 — Bộ test backend không đưa vào git
- **Ngày:** 2026-12-02
- **Chốt:** Giữ `backend/tests/` **chỉ ở máy**. Không sửa `.gitignore`.
- **Hệ quả đã biết, chấp nhận:** dọn thư mục hay mất máy là mất toàn bộ 223 test; chưa làm được CI (task P3-09 trong lộ trình bị chặn); người khác clone repo sẽ không chạy được `npm test`.
- **Đã làm theo:** `scripts/run-tests.js` báo lỗi rõ ràng khi không có thư mục `tests/`, kèm hướng dẫn. Task **S1-01 trong lộ trình coi như đã quyết là KHÔNG làm**.
- **Xem lại khi:** muốn làm CI, hoặc có người thứ hai cùng code.

### D4 — 6 script test lẻ cũ ở gốc `backend/`
- **Ngày:** 2026-12-02
- **Chốt:** Xóa hết.
- **Đã xóa:** `test_dot1.js`, `test_dot2.js`, `test_dot3_5.js`, `test_ecc.js`, `test_roll_btp.js`, `test_roll_btp_backup.js`. Đều là script kiểm thử một lần của các đợt trước, đã được `backend/tests/` thay thế. Các file này bị gitignore nên **không lấy lại được từ git**.

### D5 — Ghi TÊN người đóng lệnh / duyệt hao hụt (lỗi phát hiện khi viết test S1-10)
- **Ngày:** 2026-12-02
- **Lỗi:** `closingController.js` (3 chỗ) và `core/lib/monthClose.js` (2 chỗ) đọc `req.user.name`, nhưng `requireAuth.js:25-32` chỉ nạp `full_name`/`username`. Hệ quả: `closed_by_name`, `approved_by_name`, `created_by_name`, `decided_by_name` **luôn NULL, kể cả trên PRD** — không biết ai đã đóng lệnh hay ai duyệt hao hụt NVL.
- **Chốt:** Sửa ngay, bằng **một hàm dùng chung** `userName(user)` ở `src/core/requestContext.js` (luật 10 — một định nghĩa cho một quy tắc), thay cho việc viết lại biểu thức ở từng controller. `requireAuth.js:58` cũng chuyển sang dùng hàm này.
- **Đã làm theo:** test `closing.api.test.js` — "Đóng lệnh ghi đủ TÊN người thao tác ở cả 3 bảng" khóa lại cả 3 cột. `npm test` = 247/247 đạt.
- **Lưu ý về dữ liệu cũ:** các lệnh đã đóng **trước** bản sửa này vẫn NULL — không khôi phục được. Muốn truy được người đóng từ nay trở đi thì dùng cột `closed_by` (vẫn luôn có ID). Việc làm **nhật ký đầy đủ** vẫn là câu hỏi **Q3** và task **S1-22**.

### D6 — Q11: ô "Tổng công nợ" ở Báo cáo giám đốc CÓ tính nợ đầu kỳ
- **Ngày:** 2026-12-03
- **Chốt:** **Tính cả nợ đầu kỳ**, cho khớp Dashboard và Báo cáo công nợ.
- **Lỗi đã phát hiện:** `core/lib/receivables.js` đã có hàm dùng chung `receivableTotals()`, ghi rõ trong comment là "MỘT công thức cho mọi màn". Dashboard dùng đúng, nhưng Báo cáo giám đốc chỉ **dùng một nửa**: "Phải thu / Đã thu / Trả trước" lấy từ hàm dùng chung (nên có nợ đầu kỳ), còn "Tổng công nợ", số khách, quá hạn / trong hạn, tuổi nợ và danh sách theo khách lại lấy từ **hai câu SQL viết riêng ngay trong `reportController.js`** chỉ đọc `delivery_notes`. Hệ quả: cùng một màn mà ô "Phải thu" có nợ đầu kỳ, ô "Tổng công nợ" lại không — và lệch so với Dashboard.
- **Đã làm theo:** **không sửa con số ở báo cáo**, mà **bỏ hai câu SQL trùng** và lấy tất cả từ hàm dùng chung; phần còn thiếu (tuổi nợ) được bổ sung vào chính hàm dùng chung nên mọi màn sau này dùng chung một nguồn. `reportController.js` giảm 38 dòng.
- **Hai chỗ phải tự quyết, đều theo định nghĩa ĐÃ CÓ, không đặt ra giá trị nghiệp vụ mới:**
  1. Nợ đầu kỳ xếp vào khoảng tuổi theo **tuổi của chính nó** (`CURRENT_DATE − cutoff_date`) — đúng tuổi mà `customerDebts()` đang dùng để xếp nó quá hạn hay chưa.
  2. ~~`overdue_count` đếm số khoản~~ → **chủ dự án chốt cùng ngày: đếm SỐ KHÁCH** đang có tiền quá hạn, cho thống nhất với `customer_count` (cũng đếm khách). Khách có 3 phiếu quá hạn vẫn tính là 1. Nhãn trên web đổi theo: "N khách quá X ngày" thay vì "N phiếu giao". Đã bỏ luôn phần đếm khoản trong SQL vì không còn ai dùng. Kiểm chứng: 2 test mới (khách có 2 phiếu quá hạn + khách chỉ có nợ đầu kỳ quá hạn → tăng đúng 2, không phải 3); kiểm ngược lệch 1 đơn vị → đỏ lại. `npm test` **343/343**, `npm run build` xanh.
- **Đã kiểm chứng:** 6 test mới trong `tests/receivables.totals.api.test.js` (đỏ trước, xanh sau), trong đó có test khoá "Σ 4 khoảng tuổi nợ = Tổng công nợ". Hai test cũ khoá hiện trạng sai đã bỏ đúng theo chỉ dẫn ghi trong chính chúng. `npm test` = **341/341** đạt. Kiểm ngược 2 chiều: bỏ phần nợ đầu kỳ khỏi tuổi nợ → 3 test đỏ; để "Tổng công nợ" lệch 1 đồng khỏi nguồn chung → 3 test đỏ.
- **Lưu ý:** thay đổi này đụng hàm tiền dùng chung mà **chốt chặn hạn mức nợ khi giao hàng** (`debtBlockMessage`) cũng gọi. Chỉ **THÊM** cột tuổi nợ, không sửa `debt`/`overdue_debt`/`credit` — các số cũ giữ nguyên từng đồng (cả bộ test là lưới chặn).

### D7 — Q4: công đoạn Cắt khi THIẾU cuộn — cho phép làm, nhưng ghi ngoại lệ
- **Ngày:** 2026-12-03 (làm xong 2026-12-04)
- **Chốt:** **Cho phép cắt** (xưởng phải chạy được: sai số cân, cuộn nhập sau...), nhưng **mỗi lần phải để lại vết tra được**.
- **Hiện trạng đã sửa:** `productionController.js` nhánh `task.stage === 'Cắt'` bị "TẠM BỎ CHẶN" từ trước: kho BTP chỉ có 300 kg cuộn mà nhập 500 kg bao bì thì hệ thống **vẫn nhập đủ 500 kg** và chỉ trừ 300 kg — **200 kg thành phẩm sinh ra từ không khí**, tồn kho và giá thành đều lệch. Vết duy nhất là `console.warn`, **mất khi khởi động lại máy chủ**.
- **Đã làm:** bảng mới `production_cut_exceptions` (migration mục 44) ghi mỗi lần cắt thiếu: lệnh nào, dòng công đoạn nào, cuộn gì, thông số gì, **cần / có / thiếu** bao nhiêu, ai làm, lúc nào. Ghi bằng **chính `client` của lần nhập kho** (cùng transaction) → nhập kho lỗi và rollback thì không để lại vết rác. **Hành vi nghiệp vụ không đổi một dòng nào.**
- **Ba điểm phải tự quyết** (đã hỏi, chủ dự án không chọn thêm nên lấy mặc định đã đề xuất trong plan):
  1. **Không bắt nhập lý do** — không làm chậm công nhân, không phải sửa màn Cắt trên web. Muốn thêm sau thì chỉ cần thêm cột, không đụng luồng.
  2. **Hiện ở Báo cáo giám đốc** (ngoài việc lưu CSDL): thẻ "Cắt thiếu cuộn" trong tab Sản xuất — số lần, tổng kg thiếu, 5 lần gần nhất. **Không có lần nào trong kỳ thì không hiện gì** để báo cáo không bị làm nhiễu.
  3. **Không thêm quyền mới** — ai nhập được sản lượng thì cắt được; hệ thống chỉ ghi vết.
- **Đã kiểm chứng:** 7 test mới trong `backend/tests/cut.shortage.api.test.js`, trong đó có test khoá "nhập kho lỗi thì không để lại vết rác" (cùng transaction) và test khoá ghi đủ TÊN người thao tác (lưới chặn lỗi D5). `npm test` = **350/350** đạt, chạy 2 lượt. Kiểm ngược: bỏ đoạn ghi ngoại lệ → **5 test đỏ**, phục hồi → xanh lại.
- **Lỗi bắt được nhờ test báo cáo:** câu truy vấn mới ban đầu bị đặt **giữa** mảng `Promise.all` của `reportController.js` trong khi biến nhận nó (`cutExQ`) là biến **cuối** — mọi biến sau đó lệch một bậc, số đếm vẫn đúng nên trông như chạy được, nhưng mọi cột trả về `null`. Đã chuyển câu truy vấn về cuối mảng.
- **Xem lại khi:** muốn chặn hẳn (có cấu hình `app_settings`), hoặc muốn bắt nhập lý do, hoặc muốn một màn riêng xem chung các loại ngoại lệ (cùng `production_material_losses`).

## Chưa chốt

Q1–Q3, Q5–Q10 ở `docs/specs/00-target-architecture.md` §8 **vẫn đang mở** (Q11 đã chốt — xem D6; Q4 đã chốt — xem D7). Các task trong `docs/specs/01-execution-roadmap.md` có ghi "Chờ Q…" chưa làm được.

Nhắc lại ngắn: Q1 phạm vi dữ liệu theo nhà máy · Q2 tách quyền xem/sửa tiền · Q3 nhật ký đóng/hủy đóng lệnh · ~~Q4 chặn tạm công đoạn Cắt~~ (đã chốt, D7) · Q5 nhánh `mobile-hr` · Q6 QC và OEE · Q7 phiếu giao/công nợ thuộc MES hay ERP · Q8 role xem báo cáo · Q9 trạng thái "Đang vận chuyển" · Q10 mỗi khách một DB hay dùng chung.
