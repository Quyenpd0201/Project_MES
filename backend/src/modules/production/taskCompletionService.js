// backend/src/modules/production/taskCompletionService.js — Kết thúc lệnh, hoàn thành dòng phân công, hủy hoàn thành dòng.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { buildSpecKey, legacyAttrs, specsFromBody, cleanSpecs, specValuesLabel } = require('../../core/lib/specs');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const rollsLib = require('../../core/lib/rolls');
const { orderSources, remaining, netByProduct, postReturn, materialNeeds, syncPendingSlip } = require('../../core/lib/materialReturns');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { clientMessage } = require('../../core/lib/validate'); // 500: câu chung, không lộ chi tiết CSDL
const { recomputeOrder } = require('./orderRecompute');
const { getRollProductId, locOf, postTaskStock } = require('./stockPostingService');

// POST /api/production-orders/:id/finish — "Kết thúc lệnh" (chỉ lệnh mới, đang SX): còn NVL chưa trả → 400 hướng dẫn trả NVL;
// hết NVL → Hoàn thành (kể cả chưa đủ sản lượng, spec 10.2).
exports.finish = async (req, res) => {
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    // Cùng thứ tự khóa với createMaterialReturn: phiếu xuất của lệnh → lệnh
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(`SELECT id, order_code, status, quantity, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    if (!isNewFlow(po)) return bail(400, { message: `Lệnh ${po.order_code} theo cách cũ — "Kết thúc lệnh" chỉ dùng cho lệnh xuất NVL ngay.` });
    if (po.status !== 'Đang sản xuất') return bail(400, { message: `Lệnh ${po.order_code} đang "${po.status}" — chỉ kết thúc được lệnh Đang sản xuất.` });
    // Spec 10.8: còn dòng phân công đang chạy (RUN_TASK_STATUSES) → chặn, nêu rõ từng dòng
    const running = (await client.query(
      `SELECT t.stage, t.status, t.assigned_worker, t.planned_date::text AS planned_date, m.machine_code
         FROM production_tasks t LEFT JOIN machines m ON m.id = t.machine_id
        WHERE t.production_order_id = $1 AND t.status = ANY($2::text[]) ORDER BY t.seq, t.id`, [poId, [...RUN_TASK_STATUSES]])).rows;
    if (running.length) {
      const desc = running.map((t) => {
        const extra = [t.assigned_worker && `công nhân ${t.assigned_worker}`, t.machine_code && `máy ${t.machine_code}`, t.planned_date && `ngày ${t.planned_date.split('-').reverse().join('/')}`].filter(Boolean);
        return `${t.stage} (${t.status}${extra.length ? ', ' + extra.join(', ') : ''})`;
      }).join('; ');
      return bail(400, { code: 'RUNNING_TASKS', message: `Lệnh ${po.order_code} còn dòng phân công đang chạy — ${desc}. Hãy hoàn thành hoặc hủy các dòng này ở mục Phân công rồi bấm "Kết thúc lệnh" lại.` });
    }
    const { ok, left } = await canComplete(client, po);
    if (!ok) {
      const names = new Map((await client.query(`SELECT id, product_code, product_name, unit FROM products WHERE id = ANY($1)`, [left.map((l) => l.product_id)])).rows.map((p) => [p.id, p]));
      const materials = left.map((l) => { const p = names.get(l.product_id) || {}; return { product_id: l.product_id, product_code: p.product_code, product_name: p.product_name, unit: p.unit, remaining: l.remaining }; });
      const list = materials.map((m) => `${m.product_code} ${m.product_name}: còn ${Number(m.remaining.toFixed(3)).toLocaleString('vi-VN')} ${m.unit || ''}`.trim()).join('; ');
      return bail(400, { message: `Lệnh ${po.order_code} còn NVL chưa trả — ${list}. Hãy lập phiếu trả NVL cho phần còn lại rồi bấm "Kết thúc lệnh" lại.`, materials });
    }
    await client.query(`UPDATE production_orders SET status = 'Hoàn thành' WHERE id = $1`, [poId]);
    await recomputeOrder(client, poId); // đồng bộ đơn hàng (lệnh mới Hoàn thành giữ nguyên)
    await client.query('COMMIT');
    res.json({ message: `Đã kết thúc lệnh ${po.order_code}.` });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err);
    res.status(500).json({ message: 'Lỗi khi kết thúc lệnh' });
  } finally { client.release(); }
};

// POST /api/production-orders/:id/complete-tasks — hoàn thành nhiều dòng phân công trong MỘT transaction.
// Body: { tasks: [{ task_code, roll_finish_lots?: string[] }] }. Thiếu máy/công nhân/SL thực → chặn, không ghi dòng nào.
exports.completeTasks = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    const items = Array.isArray(req.body.tasks) ? req.body.tasks.filter(t => t && t.task_code) : [];
    if (!items.length) return res.status(400).json({ message: 'Chưa chọn dòng nào để hoàn thành.' });
    const finishByCode = new Map(items.map(it => [it.task_code, Array.isArray(it.roll_finish_lots) ? it.roll_finish_lots : []]));

    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const po = (await client.query(
      `SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, po.status, po.nvl_strict, p.product_type, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id
       WHERE po.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');
    if (po.status === 'Đã hủy') return bail(400, 'Lệnh đã Hủy — không hoàn thành được.');
    await assertCanRecordOutput(client, po); // QT3

    const rawCodes = [...finishByCode.keys()];
    const rows = (await client.query(
      `SELECT * FROM production_tasks WHERE production_order_id = $1 AND task_code = ANY($2::text[]) FOR UPDATE`,
      [poId, rawCodes])).rows;
    const byCode = new Map(rows.map(r => [r.task_code, r]));
    // Ghi kho Thổi TRƯỚC Cắt (bất kể thứ tự client gửi): cuộn vừa thổi phải có trong BTP để Cắt cùng đợt trừ được.
    const stageRank = (c) => { const s = byCode.get(c)?.stage; return s === 'Thổi' ? 0 : s === 'Cắt' ? 2 : 1; };
    const codes = [...rawCodes].sort((a, b) => stageRank(a) - stageRank(b));

    // Kiểm tra TẤT CẢ trước (báo gộp), rồi mới ghi — thiếu một dòng thì không dòng nào được ghi.
    const problems = [];
    for (const code of codes) {
      const t = byCode.get(code);
      if (!t) { problems.push(`${code} (không tìm thấy)`); continue; }
      if (t.status === 'Hoàn thành') { problems.push(`${code} (đã hoàn thành)`); continue; }
      const lacks = [];
      if (!t.machine_id) lacks.push('máy');
      if (!t.assigned_worker) lacks.push('công nhân');
      if (!(Number(t.actual_qty) > 0)) lacks.push('SL thực');
      if (lacks.length) problems.push(`${t.stage} ${code} (thiếu: ${lacks.join(', ')})`);
    }
    if (problems.length) return bail(400, `Không thể hoàn thành — các dòng chưa đủ điều kiện: ${problems.join('; ')}.`);

    for (const code of codes) {
      const t = byCode.get(code);
      const outQty = await postTaskStock(client, po, t, finishByCode.get(code) || []);
      await client.query(`UPDATE production_tasks SET status = 'Hoàn thành', posted_qty = $2 WHERE id = $1`, [t.id, outQty]);
    }
    const result = await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.json({ message: `Đã hoàn thành ${codes.length} dòng`, ...result });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi hoàn thành phân công') });
  } finally { client.release(); }
};

// POST /api/production/tasks/:taskId/reopen — Admin "Hủy hoàn thành" một dòng, hoàn kho đúng như đã ghi.
exports.reopenTask = async (req, res) => {
  const client = await db.pool.connect();
  try {
    if (!req.user || !req.user.is_admin) return res.status(403).json({ message: 'Chỉ Admin được hủy hoàn thành.' });
    const taskId = req.params.taskId;
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const row = (await client.query(
      `SELECT t.*, po.order_code, po.product_id, po.specs, po.sales_order_id, p.product_type
       FROM production_tasks t
       JOIN production_orders po ON po.id = t.production_order_id AND po.is_deleted = FALSE
       JOIN products p ON p.id = po.product_id
       WHERE t.id = $1 FOR UPDATE OF t, po`, [taskId])).rows[0];
    if (!row) return bail(404, 'Không tìm thấy dòng phân công');
    if (row.status !== 'Hoàn thành') return bail(400, 'Dòng chưa Hoàn thành — không cần hủy.');
    // Tiêu chí 15 (R5): đơn đã đóng thì phải "Hủy hoàn thành" ĐƠN trước — mở từ ngoài vào trong.
    // Cùng câu chặn với "Hủy hoàn thành" cấp lệnh (closingController._closedOrderBlock).
    const soBlock = await require('./closingController')._closedOrderBlock(client, row.sales_order_id);
    if (soBlock) return bail(400, soBlock);

    const q = Number(row.posted_qty) || 0;
    const specs = row.specs || {};
    const specKey = buildSpecKey(specs);
    const rollId = await getRollProductId(client);
    // K-10: hoàn kho ở ĐÚNG vị trí đã nhập lúc hoàn thành (posted_location_id), không phải vị trí mặc định hiện tại.
    // Dữ liệu cũ chưa ghi vị trí → tìm vị trí (đúng loại kho) đang giữ lô của lệnh, đủ số lượng; cuối cùng mới về mặc định.
    const postedLoc = async (productId, whType) => {
      if (row.posted_location_id) return row.posted_location_id;
      const hit = (await client.query(
        `SELECT s.location_id FROM inventory_stock s
           JOIN locations l ON l.id = s.location_id JOIN warehouses w ON w.id = l.warehouse_id
          WHERE s.product_id = $1 AND s.spec_key = $2 AND s.lot_code = $3 AND w.warehouse_type = $4 AND s.quantity >= $5
          ORDER BY s.quantity DESC LIMIT 1`, [productId, specKey, row.order_code, whType, q - 1e-6])).rows[0]?.location_id;
      return hit || locOf(client, whType);
    };

    if (row.stage === 'Thổi') {
      const outProduct = row.output_product_id || (row.product_type === 'Bán thành phẩm' ? row.product_id : rollId);
      const btpLoc = await postedLoc(outProduct, 'BTP');
      // Khóa lô RỒI cuộn (cùng thứ tự applyStock) trước khi kiểm — Cắt / xuất / chuyển kho chạy cùng lúc phải xếp hàng
      const blowLot = { product_id: outProduct, location_id: btpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, blowLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return bail(400, 'Cuộn của lần thổi này đã được cắt / bán — hãy "Hủy hoàn thành" dòng Cắt trước.');
      }
      // TỒN THEO CUỘN (Q5 + cổng B 2026-11-17): dòng có mã cuộn mà cuộn không còn NGUYÊN ở đúng vị trí đã nhập (không thấy
      // cuộn, đã bị cắt / chuyển kho / xuất / giao dù một phần) → chặn. Còn nguyên → bỏ cuộn (mã vẫn gắn với dòng).
      // Dòng cũ không mã cuộn (trước cập nhật) → chỉ kiểm lô như trước.
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return bail(400, `Cuộn ${row.roll_code} không còn nguyên ở kho đã nhập (đã bị cắt, chuyển kho, xuất hoặc giao một phần) — không hủy hoàn thành được. Hãy "Hủy hoàn thành" dòng Cắt / đảo phiếu liên quan trước.`);
      }
      await rollsLib.removeRoll(client, blowLot, row.roll_code);
      await applyStock(client, {
        product_id: outProduct, location_id: btpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Thổi — ${row.task_code}`,
      });
    } else if (row.stage === 'Cắt') {
      const cutOutput = row.output_product_id || row.product_id; // bao bì đầu ra đã nhập TP
      const tpLoc = await postedLoc(cutOutput, 'TP');
      // Khóa lô TP RỒI cuộn TP (cùng thứ tự applyStock) trước khi kiểm
      const cutLot = { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, cutLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return bail(400, 'Bao bì của lần cắt này đã được giao / dùng tiếp — không hủy hoàn thành được.');
      }
      // Cổng B 2026-11-17: cuộn TP của dòng đã xuất / giao / chuyển kho dù một phần → chặn (không trừ nhầm cuộn TP khác)
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return bail(400, `Bao bì ${row.roll_code} không còn nguyên ở kho đã nhập (đã giao, xuất hoặc chuyển kho một phần) — không hủy hoàn thành được.`);
      }
      // Trừ lại bao bì ở TP — bỏ cuộn TP của dòng trước để phần trừ rơi đúng vào nó (không trừ nhầm cuộn khác)
      await rollsLib.removeRoll(client, cutLot, row.roll_code);
      await applyStock(client, {
        product_id: cutOutput, location_id: tpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Cắt — ${row.task_code}` });
      // Hoàn lại cuộn vào đúng lô đã trừ (gồm cả phần hao hụt)
      const usage = (await client.query(
        `SELECT * FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code])).rows;
      for (const u of usage) {
        const back = Number(u.qty_used) + Number(u.qty_written_off);
        if (back > 1e-6) await applyStock(client, {
          product_id: u.roll_product_id, location_id: u.location_id, delta: back, unit: 'kg',
          specs: u.specs || specs, spec_key: u.spec_key, lot_code: u.lot_code,
          prod_order_id: row.production_order_id, clampZero: false,
          trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hoàn cuộn (hủy hoàn thành Cắt ${row.task_code})` });
        if (back > 1e-6 && u.roll_code) await rollsLib.restoreRolls(client,
          { product_id: u.roll_product_id, location_id: u.location_id, spec_key: u.spec_key, lot_code: u.lot_code },
          [{ roll_code: u.roll_code, qty: back }]);
      }
      await client.query(`DELETE FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code]);
    }

    await client.query(`UPDATE production_tasks SET status = 'Đang sản xuất', posted_qty = 0, posted_location_id = NULL WHERE id = $1`, [taskId]);
    await recomputeOrder(client, row.production_order_id, { reopen: true });
    await client.query('COMMIT');
    res.json({ message: 'Đã hủy hoàn thành dòng và hoàn kho.' });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi hủy hoàn thành') });
  } finally { client.release(); }
};
