/**
 * Danh sách EXTENSION ĐANG BẬT — docs/specs/00-target-architecture.md §2. P2-08 (2026-12-08).
 *
 * Hiện GÕ CỨNG. Bật / tắt theo cấu hình là việc của P2-09 (lộ trình). Đừng tắt 'film-bag' ở đây
 * khi chưa có quyết định: tắt nó thì công đoạn Thổi / Cắt KHÔNG GHI KHO NỮA (lõi chạy trung tính).
 *
 * Nạp MỘT LẦN lúc dựng app (src/routes.js). Mỗi extension tự đăng ký hook vào core/hooks.
 */
const hooks = require('../core/hooks');

const ENABLED = ['film-bag'];   // in bao bì màng: Thổi nhập cuộn BTP, Cắt trừ cuộn nhập TP

let done = false;
function load() {
  if (done) return;
  for (const name of ENABLED) require(`./${name}`).register(hooks);
  hooks.markLoaded();
  done = true;
}

module.exports = { ENABLED, load };
