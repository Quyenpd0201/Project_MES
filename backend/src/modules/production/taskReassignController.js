// Giao lại việc cho người khác (docs/specs/phan-quyen-cong-doan.md): người cũ giữ phần đã làm, người mới nhận phần còn lại.
const db = require('../../core/db');
const { requirePerm } = require('../../core/requireAuth');
const { allocRollCode } = require('../../core/lib/rolls');
const { stockErrorResponse } = require('../../core/lib/stock');
const { UUID_RE } = require('../../core/lib/hrScope');
const { roundQty } = require('../../core/lib/qty');
const { assertCanRecordOutput, gateErrorResponse } = require('./materialGate');
const { stageScope, assertStage, stageError } = require('./stageScope');
const production = require('./productionController');

const rollNote = (code) => `Cuộn ghi trên mobile — việc ${code}`;

/** Tổ trưởng của công đoạn đi qua; người khác phải có quyền sửa sản xuất (admin luôn có). */
exports.canReassign = async (req, res, next) => {
  try {
    if ((await stageScope(req)).leaderUnitIds.length) return next();
    return requirePerm('production:edit')(req, res, next);
  } catch (err) { return next(err); }
};

async function loadTask(conn, taskId, lock) {
  const { rows: [po] } = await conn.query(
    `SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, po.status, po.quantity, po.nvl_strict, p.product_type, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id
      WHERE po.is_deleted = FALSE AND po.id = (SELECT production_order_id FROM production_tasks WHERE id = $1)
      ${lock ? 'FOR UPDATE OF po' : ''}`, [taskId]);
  const t = po && (await conn.query(`SELECT * FROM production_tasks WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [taskId])).rows[0];
  if (!t) throw stageError(404, 'Không tìm thấy việc — có thể vừa được sửa, hãy tải lại.');
  const { rows: [r] } = await conn.query(
    'SELECT COALESCE(SUM(actual_qty), 0) AS s FROM production_tasks WHERE production_order_id = $1 AND note = $2', [po.id, rollNote(t.task_code)]);
  const actual = Number(t.actual_qty) || 0;
  const done = roundQty(actual + Number(r.s));
  return { po, t, actual, done, remaining: Math.max(roundQty(Number(t.quantity) - done), 0) };
}

// GET /api/production/tasks/:taskId/reassign — số đã làm / còn lại + những người nhận được việc này
exports.options = async (req, res) => {
  try {
    const { po, t, done, remaining } = await loadTask(db, req.params.taskId, false);
    await assertStage(req, t.stage);
    const { leaderUnitIds } = await stageScope(req);
    const { rows } = await db.query(
      `SELECT e.id, e.name, e.employee_code, u.name AS unit_name FROM employees e JOIN org_units u ON u.id = e.org_unit_id
        WHERE e.is_deleted = FALSE AND e.status = 'Hoạt động' AND u.is_deleted = FALSE AND u.stage = $1
          AND e.id IS DISTINCT FROM $2 AND (cardinality($3::uuid[]) = 0 OR u.id = ANY($3::uuid[]))
        ORDER BY u.name, e.name`, [t.stage, t.assigned_worker_id, leaderUnitIds]);
    res.json({ task: { id: t.id, task_code: t.task_code, order_code: po.order_code, stage: t.stage, unit: po.unit,
      quantity: Number(t.quantity), assigned_worker: t.assigned_worker, status: t.status }, done, remaining, employees: rows });
  } catch (err) { if (gateErrorResponse(res, err)) return; throw err; }
};

// POST /api/production/tasks/:taskId/reassign { employee_id }
exports.reassign = async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { po, t, actual, done, remaining } = await loadTask(client, req.params.taskId, true);
    await assertStage(req, t.stage);
    if (['Hoàn thành', 'Đã hủy'].includes(po.status)) throw stageError(400, `Lệnh ${po.order_code} đang "${po.status}" — không giao lại việc được.`);
    if (['Hoàn thành', 'Đã hủy'].includes(t.status)) throw stageError(400, `Việc này đã "${t.status}" — không giao lại được. Hãy tải lại danh sách.`);

    const empId = String(req.body?.employee_id || '');
    if (!UUID_RE.test(empId)) throw stageError(400, 'Vui lòng chọn người nhận việc.');
    const { rows: [e] } = await client.query(
      `SELECT e.id, e.name, e.factory, e.status, e.org_unit_id, u.stage FROM employees e LEFT JOIN org_units u ON u.id = e.org_unit_id
        WHERE e.id = $1 AND e.is_deleted = FALSE FOR SHARE OF e`, [empId]);
    if (!e || e.status !== 'Hoạt động') throw stageError(400, 'Người nhận không tồn tại hoặc đang ngừng hoạt động.');
    const { leaderUnitIds } = await stageScope(req);
    if (leaderUnitIds.length && !leaderUnitIds.includes(e.org_unit_id)) throw stageError(403, 'Tổ trưởng chỉ giao việc cho người trong tổ của mình.');
    if (e.stage !== t.stage) throw stageError(400, `${e.name} không thuộc tổ ${t.stage} — không nhận việc ${t.stage} được.`);
    if (t.assigned_worker_id === e.id) throw stageError(400, `Việc này đang giao cho ${e.name} rồi.`);
    if (done > 0 && !(remaining > 0)) {
      throw stageError(400, `${t.assigned_worker || 'Người cũ'} đã làm đủ ${done}/${Number(t.quantity)} — không còn phần để giao. Hãy kết thúc (Hoàn thành) việc này.`);
    }

    let code = t.task_code;
    if (done > 0) {
      const { rows: [mx] } = await client.query(
        `SELECT COALESCE(MAX(seq), 0)::int AS seq, COALESCE(MAX((substring(task_code from '-(\\d+)$'))::int), 0)::int AS suffix
           FROM production_tasks WHERE production_order_id = $1`, [po.id]);
      code = `${po.order_code}-${mx.suffix + 1}`;
      if (actual > 0) {
        // SL ghi trên chính dòng việc: chốt dòng này cho người cũ (Hoàn thành + nhập kho), tạo dòng mới cho phần còn lại
        if (!t.machine_id || !t.assigned_worker) throw stageError(400, 'Việc này đã có sản lượng nhưng chưa gán máy / công nhân — nhờ quản lý bổ sung trên web trước.');
        await assertCanRecordOutput(client, po);
        const outQty = await production._postTaskStock(client, po, t, []);
        await client.query(
          `UPDATE production_tasks SET status = 'Hoàn thành', quantity = $2, posted_qty = $3, updated_at = now() WHERE id = $1`, [t.id, actual, outQty]);
        await client.query(
          `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, scrap_qty, machine_id, shift, planned_date, planned_end_date,
             assigned_team, assigned_worker, assigned_worker_id, status, seq, note, posted_qty, output_product_id, roll_code)
           VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9,$10,$11,'Chờ',$12,$13,0,$14,$15)`,
          [po.id, code, t.stage, remaining, t.machine_id, t.shift, t.planned_date, t.planned_end_date, e.factory || t.assigned_team,
            e.name, e.id, mx.seq + 1, `Nhận tiếp từ ${t.assigned_worker} (${t.task_code})`, t.output_product_id, await allocRollCode(client, po.id, t.stage)]);
      }
    }
    if (!(actual > 0)) {
      // Chưa có SL trên dòng việc. Đã ghi cuộn thì đổi mã dòng: các cuộn cũ (gắn theo mã cũ) ở lại với người cũ, người mới tính từ 0
      await client.query(
        `UPDATE production_tasks SET assigned_worker = $2, assigned_worker_id = $3, assigned_team = COALESCE($4, assigned_team),
                task_code = $5, quantity = $6, status = 'Chờ', updated_at = now() WHERE id = $1`,
        [t.id, e.name, e.id, e.factory, code, remaining]);
    }
    await client.query(
      `INSERT INTO production_task_transfers (production_order_id, stage, from_task_code, to_task_code, from_worker_id, from_worker,
         to_worker_id, to_worker, kept_qty, moved_qty, created_by, created_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [po.id, t.stage, t.task_code, code, t.assigned_worker_id, t.assigned_worker, e.id, e.name, done, remaining,
        req.user.id, req.user.full_name || req.user.username]);
    await production._recomputeOrder(client, po.id);
    await client.query('COMMIT');
    res.json({ message: done > 0 ? `${t.assigned_worker} giữ ${done}, ${e.name} nhận ${remaining} ${po.unit || ''}`.trim() : `Đã giao việc cho ${e.name}`,
      task_code: code, kept: done, remaining });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (gateErrorResponse(res, err)) return;
    console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi giao lại việc' });
  } finally { client.release(); }
};
