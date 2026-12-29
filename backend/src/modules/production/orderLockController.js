// Vào / giữ / thoát chế độ Sửa lệnh sản xuất — docs/specs/khoa-sua-lenh-san-xuat.md
const db = require('../../core/db');
const { gateErrorResponse } = require('./materialGate');
const { LIVE_SQL, tokenOf, currentLock, assertHeld, assertFree, acquire } = require('./orderLock');

const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) { if (!gateErrorResponse(res, err)) next(err); }
};

// GET — ai đang sửa (không trả mã khóa)
exports.status = wrap(async (req, res) => {
  const l = await currentLock(db, req, req.params.id);
  res.json({ lock: l && { user_name: l.user_name, since: l.since, mine: l.mine, same_user: l.user_id === req.user.id } });
});

// POST { stamp? } — vào Sửa / Sửa tiếp
exports.open = wrap(async (req, res) => { res.json(await acquire(req, req.params.id, req.body?.stamp)); });

// PUT { active } — tín hiệu mỗi 30 giây; active = có thao tác kể từ lần trước
exports.ping = wrap(async (req, res) => {
  const id = req.params.id;
  if (req.body?.active === true) await assertHeld(db, req, id);
  else {
    const { rowCount } = await db.query(
      `UPDATE production_edit_locks l SET seen_at = now() WHERE l.production_order_id = $1 AND l.token = $2::uuid AND ${LIVE_SQL}`, [id, tokenOf(req)]);
    if (!rowCount) await assertFree(db, req, id).then(() => assertHeld(db, req, id));
  }
  res.json({ ok: true });
});

// DELETE — thoát Sửa (chỉ nhả khóa của chính mình)
exports.close = wrap(async (req, res) => {
  await db.query('DELETE FROM production_edit_locks WHERE production_order_id = $1 AND token = $2::uuid', [req.params.id, tokenOf(req)]);
  res.json({ ok: true });
});

// POST /force-release — Admin mở khóa giúp, có ghi lại
exports.forceRelease = wrap(async (req, res) => {
  if (!req.user?.is_admin) return res.status(403).json({ message: 'Chỉ Admin được mở khóa.' });
  const { rows: [r] } = await db.query(
    `WITH l AS (DELETE FROM production_edit_locks l WHERE l.production_order_id = $1 AND ${LIVE_SQL} RETURNING *)
     INSERT INTO production_edit_unlock_log (production_order_id, locked_user_id, locked_user_name, locked_since, unlocked_by, unlocked_by_name)
     SELECT production_order_id, user_id, user_name, started_at, $2, $3 FROM l RETURNING locked_user_name`,
    [req.params.id, req.user.id, req.user.full_name || req.user.username]);
  if (!r) return res.status(404).json({ message: 'Lệnh này không còn bị khóa.' });
  return res.json({ message: `Đã mở khóa — ${r.locked_user_name} không lưu được phần đang sửa nữa.` });
});
