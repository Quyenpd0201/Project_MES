# Phân quyền theo công đoạn + giao lại việc (chủ dự án duyệt 2026-12-29)

## Quy tắc
1. Mỗi tổ có một công đoạn (`org_units.stage`: Thổi / Cắt / trống). Tổ trưởng và người thuộc tổ chỉ thấy, chỉ ghi
   việc của công đoạn đó. Admin và tài khoản không gắn tổ nào có công đoạn: không bị giới hạn.
2. Kiểm ở máy chủ (danh sách việc, Gantt, tra mã, đổi trạng thái, ghi cuộn, hoàn thành, lưu phân công) → sai công đoạn: 403.
3. Không giao việc công đoạn này cho người của tổ công đoạn khác → 400. Người chưa xếp tổ có công đoạn: chưa chặn.
   Dòng cũ đang giao chéo mà không đổi người thì vẫn lưu được lệnh.
4. Chuyển người sang tổ khác công đoạn (hoặc bỏ khỏi tổ): phải hết việc. "Còn việc" = mọi dòng chưa Hoàn thành / Đã hủy
   (kể cả "Chờ") của lệnh chưa Hoàn thành / Đã hủy. Chuyển giữa hai tổ cùng công đoạn: không chặn.
5. Giao lại việc: tổ trưởng của công đoạn (chỉ giao cho người trong tổ mình), admin, hoặc người có quyền sửa sản xuất.
   - Người cũ giữ phần đã làm. SL ghi trên dòng việc → dòng đó Hoàn thành + nhập kho; cuộn đã ghi trên mobile giữ nguyên.
   - Người mới nhận phần còn lại (SL kế hoạch − đã làm). Chưa làm gì → chỉ đổi người.
   - Đã làm đủ → không giao lại, bấm kết thúc việc.
6. Lưu vết: `production_task_transfers` (giao lại việc), `hr_audit_logs` (đổi tổ, đổi công đoạn của tổ).

## API
- `GET  /api/production/tasks/:taskId/reassign` → `{ task, done, remaining, employees }`
- `POST /api/production/tasks/:taskId/reassign` `{ employee_id }`
- `GET  /api/production/execution`: thêm `needs_worker` (chưa giao, hoặc người đang giao không thuộc tổ công đoạn này).
- `PUT  /api/hr/org-units/:id`: nhận thêm `stage`.

## Gỡ
Quay lại code cũ là đủ (cột / bảng mới không ảnh hưởng code cũ). Câu gỡ hẳn ghi ở migration mục 41.
