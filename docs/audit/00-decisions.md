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

## Chưa chốt

Q1–Q11 ở `docs/specs/00-target-architecture.md` §8 **vẫn đang mở**. Các task trong `docs/specs/01-execution-roadmap.md` có ghi "Chờ Q…" chưa làm được.

Nhắc lại ngắn: Q1 phạm vi dữ liệu theo nhà máy · Q2 tách quyền xem/sửa tiền · Q3 nhật ký đóng/hủy đóng lệnh · Q4 chặn tạm công đoạn Cắt · Q5 nhánh `mobile-hr` · Q6 QC và OEE · Q7 phiếu giao/công nợ thuộc MES hay ERP · Q8 role xem báo cáo · Q9 trạng thái "Đang vận chuyển" · Q10 mỗi khách một DB hay dùng chung · Q11 ô "Tổng công nợ" ở Báo cáo giám đốc có tính nợ đầu kỳ hay không.
