// Khóa sửa lệnh sản xuất: mỗi lệnh chỉ một người ở chế độ Sửa (docs/specs/khoa-sua-lenh-san-xuat.md).
//  - assertHeld: các cửa LƯU của màn chi tiết lệnh — phải đang giữ khóa;
//  - assertFree: thao tác lẻ (đổi người, đổi máy, trạng thái…) — chỉ chặn khi NGƯỜI KHÁC đang giữ khóa.
// Trong transaction thì gọi SAU khi FOR UPDATE lệnh: vào Sửa cũng khóa dòng lệnh nên không ai chen giữa.
const { randomUUID } = require('crypto');
const db = require('../../core/db');
const { getAppSettings } = require('../../core/lib/settings');
const { UUID_RE } = require('../../core/lib/hrScope');
const { ROLL_NOTE_PREFIX } = require('../../core/lib/rolls');
const { gateErrorResponse } = require('./materialGate');
const { stageError } = require('./stageScope');

const LIVE_SQL = `(l.seen_at > now() - interval '2 minutes' AND l.active_at > now() - make_interval(mins => l.idle_minutes))`;
const SINCE_SQL = `to_char(l.started_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI')`;

const tokenOf = (req) => { const t = String(req.get?.('X-Edit-Lock') || ''); return UUID_RE.test(t) ? t : null; };

/** Khóa còn hiệu lực của lệnh: { user_id, user_name, since, mine } hoặc null. */
async function currentLock(conn, req, poId) {
  const { rows: [l] } = await conn.query(
    `SELECT l.user_id, l.user_name, ${SINCE_SQL} AS since, l.token IS NOT DISTINCT FROM $2::uuid AS mine
       FROM production_edit_locks l WHERE l.production_order_id = $1 AND ${LIVE_SQL}`, [poId, tokenOf(req)]);
  return l || null;
}

async function assertFree(conn, req, poId) {
  const l = await currentLock(conn, req, poId);
  if (!l || l.mine) return;
  throw stageError(409, l.user_id === req.user?.id
    ? `Bạn đang mở sửa lệnh này ở một cửa sổ khác từ ${l.since}. Hãy lưu hoặc thoát ở đó trước.`
    : `${l.user_name} đang sửa lệnh này từ ${l.since}. Hãy chờ người đó lưu hoặc thoát rồi thử lại.`);
}

/** Phải đang giữ khóa; đồng thời gia hạn khóa (đang lưu = đang thao tác). */
async function assertHeld(conn, req, poId) {
  const { rowCount } = await conn.query(
    `UPDATE production_edit_locks l SET seen_at = now(), active_at = now()
      WHERE l.production_order_id = $1 AND l.token = $2::uuid AND ${LIVE_SQL}`, [poId, tokenOf(req)]);
  if (rowCount) return;
  await assertFree(conn, req, poId);
  throw stageError(409, 'Bạn chưa vào chế độ Sửa hoặc đã hết quyền sửa lệnh này. Hãy bấm Sửa rồi lưu lại (không thấy thì tải lại trang).');
}

/** Middleware của hai hàm trên cho route chưa chạy trong transaction. */
const guard = (check) => async (req, res, next) => {
  try { await check(db, req, req.params.id); return next(); } catch (err) { return gateErrorResponse(res, err) ? undefined : next(err); }
};

/** Dấu vân tay nội dung lệnh + phân công + NVL (bỏ qua cuộn đã ghi trên app) — biết lệnh có bị đổi trong lúc mất khóa không. */
async function orderStamp(conn, poId) {
  const { rows: [r] } = await conn.query(
    `SELECT md5(concat_ws('~',
        (SELECT jsonb_build_array(product_id, customer_id, quantity, unit, specs, due_date, note, priority, material_type, mix_ratio, finishing,
                  machine_id, planned_date, shift, assigned_team, assigned_worker)::text FROM production_orders WHERE id = $1),
        (SELECT jsonb_agg(jsonb_build_array(task_code, stage, quantity, actual_qty, scrap_qty, machine_id, shift, planned_date, planned_end_date,
                  assigned_team, assigned_worker, assigned_worker_id, status, note, output_product_id) ORDER BY task_code)::text
           FROM production_tasks WHERE production_order_id = $1 AND NOT (status = 'Hoàn thành' AND starts_with(COALESCE(note, ''), $2))),
        (SELECT jsonb_agg(jsonb_build_array(material_id, qty, unit, note) ORDER BY material_id, id)::text
           FROM production_order_materials WHERE production_order_id = $1))) AS stamp`, [poId, ROLL_NOTE_PREFIX]);
  return r.stamp;
}

/** Vào Sửa. prevStamp: dấu lúc giữ khóa lần trước (Sửa tiếp) → changed = lệnh đã bị đổi trong lúc mất khóa. */
async function acquire(req, poId, prevStamp) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [po] } = await client.query(
      'SELECT status FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE', [poId]);
    if (!po) throw stageError(404, 'Không tìm thấy lệnh sản xuất');
    if (po.status === 'Đã hủy') throw stageError(400, 'Lệnh đã Hủy — không thể sửa.');
    await assertFree(client, req, poId);
    const { edit_lock_idle_min: idle } = await getAppSettings(client);
    const token = randomUUID();
    await client.query(
      `INSERT INTO production_edit_locks (production_order_id, token, user_id, user_name, idle_minutes) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (production_order_id) DO UPDATE SET token = EXCLUDED.token, user_id = EXCLUDED.user_id, user_name = EXCLUDED.user_name,
         idle_minutes = EXCLUDED.idle_minutes, started_at = now(), seen_at = now(), active_at = now()`,
      [poId, token, req.user.id, req.user.full_name || req.user.username, idle]);
    const stamp = await orderStamp(client, poId);
    await client.query('COMMIT');
    return { token, stamp, idle_minutes: idle, changed: !!prevStamp && prevStamp !== stamp };
  } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
}

/**
 * Cuộn công nhân ghi trên app sau khi web tải bảng phân công: thêm lại vào danh sách sắp lưu (không coi là web xóa),
 * và dòng việc vừa được bắt đầu nhờ ghi cuộn thì không kéo ngược về "Chờ". Sửa trực tiếp mảng tasks.
 */
function keepNewRolls(prevRows, tasks) {
  const sent = new Set(tasks.map((t) => t.task_code).filter(Boolean));
  const rolls = prevRows.filter((r) => r.status === 'Hoàn thành' && String(r.note || '').startsWith(ROLL_NOTE_PREFIX) && !sent.has(r.task_code))
    .sort((a, b) => a.seq - b.seq);
  const from = new Set(rolls.map((r) => r.note.slice(ROLL_NOTE_PREFIX.length)));
  const started = new Set(prevRows.filter((r) => r.status === 'Đang sản xuất' && from.has(r.task_code)).map((r) => r.task_code));
  for (const t of tasks) if (t.status === 'Chờ' && started.has(t.task_code)) t.status = 'Đang sản xuất';
  tasks.push(...rolls);
}

module.exports = { LIVE_SQL, SINCE_SQL, tokenOf, currentLock, assertFree, assertHeld, acquire, keepNewRolls, requireFree: guard(assertFree), requireHeld: guard(assertHeld) };
