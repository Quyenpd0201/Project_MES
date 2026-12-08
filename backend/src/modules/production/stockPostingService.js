// backend/src/modules/production/stockPostingService.js — Ghi kho khi công đoạn hoàn thành (Thổi nhập cuộn BTP, Cắt trừ cuộn nhập TP) + cuộn khả dụng.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { buildSpecKey, legacyAttrs, specsFromBody, cleanSpecs, specValuesLabel } = require('../../core/lib/specs');
const { upUnit } = require('../../core/lib/units');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const rollsLib = require('../../core/lib/rolls');
const { allocRollCode } = rollsLib;
const { currentUser, userName } = require('../../core/requestContext');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));

// Mã cuộn chung (SP-PE-TC) lấy từ app_settings.roll_product_id (jsonb chứa chuỗi uuid)
async function getRollProductId(client) {
  const r = await client.query(`SELECT value FROM app_settings WHERE key = 'roll_product_id'`);
  const v = r.rows[0]?.value;
  return v == null ? null : String(v);
}

// Sản phẩm cuộn mà một dòng Thổi sẽ nhập ra (ô "Sản phẩm đầu ra"):
//  - task.output_product_id nếu có; ngược lại mặc định: SP của lệnh nếu lệnh là BTP, không thì mã cuộn cấu hình.
async function resolveBlowOutput(client, po, task) {
  if (task.output_product_id) return task.output_product_id;
  if (po.product_type === 'Bán thành phẩm') return po.product_id;
  // Lệnh chỉ có Thổi (không có Cắt, vd SP vừa TP vừa BTP bán dạng cuộn) → cuộn chính là SP của lệnh
  const cut = await client.query(
    `SELECT 1 FROM production_tasks WHERE production_order_id = $1 AND stage = 'Cắt' LIMIT 1`, [po.id]);
  if (!cut.rows.length) return po.product_id;
  const roll = await getRollProductId(client);
  if (!roll) throw new Error('Chưa cấu hình sản phẩm cuộn mặc định (app_settings.roll_product_id) và dòng Thổi chưa chọn Sản phẩm đầu ra.');
  return roll;
}

// Sản phẩm cuộn mà lệnh này CẮT (trừ ở BTP) = sản phẩm đầu ra của các dòng Thổi trong lệnh (distinct).
// Lệnh chỉ-Cắt (không có Thổi) → dùng mã cuộn cấu hình mặc định.
async function resolveCutRollProduct(client, po) {
  const r = await client.query(
    `SELECT DISTINCT output_product_id FROM production_tasks
     WHERE production_order_id = $1 AND stage = 'Thổi' AND output_product_id IS NOT NULL`, [po.id]);
  if (r.rows.length === 1) return r.rows[0].output_product_id;
  if (r.rows.length > 1) throw new Error('Các dòng Thổi có "Sản phẩm đầu ra" khác nhau — không xác định được cuộn để cắt. Hãy để các dòng Thổi cùng một sản phẩm.');
  const roll = await getRollProductId(client);
  if (!roll) throw new Error('Lệnh không có dòng Thổi và chưa cấu hình sản phẩm cuộn mặc định (app_settings.roll_product_id).');
  return roll;
}

// Vị trí nhập đầu ra sản xuất theo loại kho.
// K-10: ưu tiên vị trí cấu hình ở app_settings.prod_location_<LOẠI> (vd prod_location_BTP, prod_location_TP;
// jsonb chứa chuỗi uuid vị trí) nếu vị trí đó còn hoạt động; không cấu hình → vị trí đầu tiên của loại kho như cũ.
async function locOf(client, whType) {
  const cfg = (await client.query(
    `SELECT l.id FROM app_settings a
       JOIN locations l ON l.id::text = a.value #>> '{}' AND l.is_deleted = FALSE
       JOIN warehouses w ON w.id = l.warehouse_id AND w.is_deleted = FALSE AND w.warehouse_type = $2
      WHERE a.key = $1`, [`prod_location_${whType}`, whType])).rows[0]?.id;
  if (cfg) return cfg;
  return (await client.query(
    // Ưu tiên vị trí thuộc kho đang cho nhập; nếu không có thì vẫn trả vị trí đầu để applyStock báo lỗi rõ tên kho
    `SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.warehouse_type = $1 AND l.is_deleted = FALSE AND w.is_deleted = FALSE
     ORDER BY ${whInboundOkSql('w', 'l')} DESC, l.created_at LIMIT 1`, [whType])).rows[0]?.id || null;
}

// Nhãn thông số dễ đọc cho thông báo lỗi ("60×40 · 2 dem · Trắng")
function specLabel(specs) {
  const vals = specValuesLabel(specs || {});
  return vals.length ? vals.join(' · ') : '(không có thông số)';
}

/**
 * Ghi kho khi MỘT dòng phân công chuyển sang Hoàn thành (posted_qty = 0 → chưa ghi).
 * @param po   { id, order_code, product_id, product_type, unit, product_code, specs }
 * @param task { id, task_code, stage, actual_qty }
 * @param finishLots  danh sách lô cuộn "đã hết cuộn" (chỉ dùng cho Cắt)
 * Trả về số kg đầu ra (để cộng dồn posted_qty cấp lệnh). Ném lỗi nếu thiếu kho/thiếu cuộn → rollback.
 */
async function postTaskStock(client, po, task, finishLots = []) {
  const q = Number(task.actual_qty);
  if (!(q > 0)) throw new Error(`Lần ${task.task_code} (${task.stage}): chưa có SL thực để nhập kho.`);
  const specs = po.specs || {};
  const btpLoc = await locOf(client, 'BTP');
  // Dòng cũ (tạo trước khi có tồn theo cuộn) chưa có mã cuộn → cấp ngay trước khi ghi kho, để cuộn luôn có mã
  if (!task.roll_code && rollsLib.STAGE_NO[task.stage]) {
    task.roll_code = await allocRollCode(client, po.id, task.stage);
    await client.query(`UPDATE production_tasks SET roll_code = $2 WHERE id = $1`, [task.id, task.roll_code]);
  }

  if (task.stage === 'Thổi') {
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để nhập cuộn — vui lòng tạo kho trước.');
    // Sản phẩm đầu ra của dòng Thổi (ô chọn trên màn phân công; mặc định = cuộn cấu hình / SP lệnh nếu lệnh là BTP).
    const outProduct = await resolveBlowOutput(client, po, task);
    await applyStock(client, {
      product_id: outProduct, location_id: btpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập cuộn — Thổi (LSX ${po.order_code})`,
    });
    // TỒN THEO CUỘN: 1 dòng Thổi = 1 cuộn con trong lô (dòng cũ chưa có mã → không tạo cuộn)
    await rollsLib.addRoll(client, { product_id: outProduct, location_id: btpLoc, spec_key: buildSpecKey(specs), lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 1, qty: q, specs, task_code: task.task_code });
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, btpLoc]); // K-10
    return q;
  }

  if (task.stage === 'Cắt') {
    const tpLoc = await locOf(client, 'TP');
    if (!tpLoc) throw new Error('Chưa có kho Thành phẩm (TP) để nhập bao bì — vui lòng tạo kho trước.');
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để trừ cuộn — vui lòng tạo kho trước.');
    const rollId = await resolveCutRollProduct(client, po); // cuộn cần trừ = SP đầu ra của dòng Thổi trong lệnh
    const cutOutput = task.output_product_id || po.product_id; // bao bì đầu ra (ô chọn; mặc định = SP lệnh)
    if (upUnit(po.unit) !== 'KG') throw new Error(`Đơn vị sản phẩm "${po.product_code}" là "${po.unit}" — công đoạn Cắt chỉ hỗ trợ đơn vị kg.`);

    const specKey = buildSpecKey(specs);
    // Các lô cuộn khả dụng ở BTP, khớp 100% thông số; ưu tiên lô của chính lệnh rồi FIFO. Khóa để chống cắt song song.
    const lots = (await client.query(`
      SELECT s.id, s.location_id, s.lot_code, s.quantity, s.specs
      FROM inventory_stock s
      JOIN locations l  ON l.id = s.location_id
      JOIN warehouses w ON w.id = l.warehouse_id
      WHERE s.product_id = $1 AND s.spec_key = $2 AND w.warehouse_type = 'BTP' AND s.quantity > 0
        AND ${whOutboundOkSql('w', 'l')}
      ORDER BY (s.lot_code = $3) DESC, s.created_at ASC
      FOR UPDATE OF s`, [rollId, specKey, po.order_code])).rows;
    const total = lots.reduce((s, r) => s + Number(r.quantity), 0);
    // Q4 / S1-24 — THIẾU CUỘN VẪN CHO CẮT, NHƯNG PHẢI GHI NGOẠI LỆ (chủ dự án chốt 2026-12-03).
    //
    // Vì sao cho phép: xưởng phải chạy được (sai số cân, cuộn nhập sau...). Nhưng hệ quả là phần
    // thiếu được nhập thành bao bì mà KHÔNG có cuộn nào bị trừ — tồn kho và giá thành lệch đúng
    // bằng số đó. Trước đây chỗ này chỉ `console.warn`, tức vết MẤT khi khởi động lại máy chủ và
    // không ai tra được. Nay ghi thành dòng trong production_cut_exceptions.
    //
    // Ghi bằng CHÍNH `client` của lần nhập kho này (cùng transaction): nhập kho thành công thì
    // chắc chắn có vết; nhập kho lỗi và rollback thì không để lại vết rác.
    if (total < q - 1e-6) {
      const u = currentUser();
      await client.query(`
        INSERT INTO production_cut_exceptions
          (production_order_id, task_id, roll_product_id, output_product_id, spec_key, specs, unit,
           required_qty, available_qty, shortage_qty, created_by, created_by_name)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
      [po.id, task.id || null, rollId, cutOutput || null, specKey, JSON.stringify(specs || {}),
        upUnit(po.unit) || null, q, total, q - total, u?.id || null, userName(u)]);
    }

    const finishSet = new Set((finishLots || []).map(String));
    let need = q;
    for (const lot of lots) {
      const avail = Number(lot.quantity);
      const take = Math.min(avail, Math.max(need, 0));
      const marked = finishSet.has(lot.lot_code);
      const writeOff = marked ? avail - take : 0; // phần dư xóa do "đã hết cuộn"
      if (take <= 1e-6 && writeOff <= 1e-6) { if (need <= 1e-6) continue; else continue; }
      // TỒN THEO CUỘN: applyStock tự trừ cuộn của lô (001→n; "đã hết cuộn" → phần dư làm mọi cuộn về 0) và báo lại cuộn nào
      const usedTake = [], usedOff = [];
      if (take > 0) {
        await applyStock(client, {
          rolls_used: usedTake,
          product_id: rollId, location_id: lot.location_id, delta: -take, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Xuất', ref_code: po.order_code,
          note: `Trừ cuộn để cắt (LSX ${po.order_code}, lô ${lot.lot_code})`,
        });
      }
      if (writeOff > 1e-6) {
        await applyStock(client, {
          rolls_used: usedOff,
          product_id: rollId, location_id: lot.location_id, delta: -writeOff, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Điều chỉnh', ref_code: po.order_code,
          note: `Hao hụt cắt — ${task.task_code} (lô ${lot.lot_code})`,
        });
      }
      // 1 dòng usage / cuộn bị trừ (+ 1 dòng roll_code NULL cho phần "Không rõ cuộn") → hủy hoàn thành hoàn đúng cuộn
      for (const u of rollsLib.splitUsage(take, writeOff, usedTake, usedOff)) {
        await client.query(
          `INSERT INTO production_roll_usage
             (production_order_id, task_code, roll_product_id, location_id, lot_code, spec_key, specs, qty_used, qty_written_off, roll_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
          [po.id, task.task_code, rollId, lot.location_id, lot.lot_code, specKey,
           JSON.stringify(lot.specs || specs), u.used, u.off, u.roll_code]);
      }
      need -= take;
    }

    // Nhập bao bì (sản phẩm đầu ra của dòng Cắt; mặc định = SP của lệnh) vào TP
    await applyStock(client, {
      product_id: cutOutput, location_id: tpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập bao bì — Cắt (LSX ${po.order_code})`,
    });
    await rollsLib.addRoll(client, { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 2, qty: q, specs, task_code: task.task_code }); // QT5: cuộn con TP mang mã dòng Cắt
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, tpLoc]); // K-10
    return q;
  }

  // Công đoạn khác (nếu có): không ghi kho
  return 0;
}

// GET /api/production-orders/:id/roll-availability — tồn cuộn khả dụng ở BTP khớp thông số lệnh
// (ưu tiên lô của chính lệnh, rồi FIFO) — cho màn Cắt.
exports.rollAvailability = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const po = (await db.query(
      `SELECT po.id, po.order_code, po.product_id, po.specs, p.product_type FROM production_orders po
       JOIN products p ON p.id = po.product_id WHERE po.id = $1 AND po.is_deleted = FALSE`, [req.params.id])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    // Cuộn khả dụng = sản phẩm đầu ra của dòng Thổi trong lệnh (mặc định cấu hình nếu chưa có Thổi)
    let rollId; try { rollId = await resolveCutRollProduct(db, po); } catch { rollId = null; }
    if (!rollId) return res.json({ data: { spec_label: specLabel(po.specs), total_kg: 0, lots: [] } });
    const specKey = buildSpecKey(po.specs || {});
    const { rows } = await db.query(`
      SELECT s.lot_code, s.quantity::numeric AS qty, s.created_at, w.name AS location, s.location_id
      FROM inventory_stock s
      JOIN locations l  ON l.id = s.location_id
      JOIN warehouses w ON w.id = l.warehouse_id
      WHERE s.product_id = $1 AND s.spec_key = $2 AND w.warehouse_type = 'BTP' AND s.quantity > 0
        AND ${whOutboundOkSql('w', 'l')}
      ORDER BY (s.lot_code = $3) DESC, s.created_at ASC`, [rollId, specKey, po.order_code]);
    const total = rows.reduce((s, r) => s + Number(r.qty), 0);
    // Tồn theo cuộn: thêm cuộn con + phần "Không rõ cuộn" của từng lô (trường mới, trường cũ giữ nguyên)
    const lots = [];
    for (const r of rows) {
      const rl = await rollsLib.listRolls(db, { product_id: rollId, location_id: r.location_id, spec_key: specKey, lot_code: r.lot_code });
      lots.push({ lot_code: r.lot_code, location: r.location, qty: Number(r.qty), created_at: r.created_at, is_own: r.lot_code === po.order_code,
        rolls: rl.rolls, unknown_qty: rl.unknown_qty });
    }
    res.json({ data: { spec_label: specLabel(po.specs), total_kg: total, lots } });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy tồn cuộn khả dụng' }); }
};

// Dùng chung với các file khác của module production.
Object.assign(exports, { getRollProductId, locOf, postTaskStock });
