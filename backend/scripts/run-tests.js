// scripts/run-tests.js — chạy bộ test backend.
//
// Vì sao cần runner riêng thay cho `node --test tests/*.test.js`:
// Nhóm test HR (chấm công / kiosk) đòi `src/modules/hr/` và `src/core/lib/` của nhánh `mobile-hr`.
// Trên `main` những module đó CHƯA CÓ, nên các file này lỗi ngay khi nạp — 40+ lỗi che mất lỗi thật.
// Runner tự bỏ qua chúng KHI VÀ CHỈ KHI code HR không có. Gộp nhánh `mobile-hr` xong là chúng
// tự chạy lại, không phải sửa gì ở đây. KHÔNG sửa nội dung file test HR (để gộp nhánh không xung đột).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TESTS_DIR = path.join(__dirname, '../tests');
const HR_MODULE_DIR = path.join(__dirname, '../src/modules/hr');
const HR_TEST = /^(hr\.|employees\.pin-hidden\.)/; // nhóm test cần code HR

// Bộ test hiện CHỈ GIỮ Ở MÁY (`.gitignore` bỏ qua `*.test.js`), nên bản clone mới không có thư mục này.
if (!fs.existsSync(TESTS_DIR)) {
  console.error('Không có thư mục backend/tests — bộ test chỉ giữ ở máy, không nằm trong git.\n'
    + 'Xin bản test từ chủ dự án, hoặc xem docs/specs/01-execution-roadmap.md (task S1-01).');
  process.exit(1);
}

const hrAvailable = fs.existsSync(HR_MODULE_DIR);
const all = fs.readdirSync(TESTS_DIR).filter((f) => f.endsWith('.test.js')).sort();
if (!all.length) {
  console.error(`Không tìm thấy file *.test.js nào trong ${TESTS_DIR}.`);
  process.exit(1);
}
const skipped = hrAvailable ? [] : all.filter((f) => HR_TEST.test(f));
const files = all.filter((f) => !skipped.includes(f));

if (skipped.length) {
  console.log(`Bỏ qua ${skipped.length} file test HR: chưa có src/modules/hr trên nhánh này `
    + '(code ở nhánh mobile-hr). Gộp nhánh xong chúng tự chạy lại.');
}
console.log(`Chạy ${files.length} file test.\n`);

// Lọc đối số người dùng truyền thêm (vd --test-name-pattern=...), bỏ đối số rỗng.
const extra = process.argv.slice(2).filter(Boolean);
const args = ['--test', '--test-concurrency=1', ...extra, ...files.map((f) => path.join('tests', f))];
const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: path.join(__dirname, '..') });
process.exit(r.status === null ? 1 : r.status);
