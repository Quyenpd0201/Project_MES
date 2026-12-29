const db = require('../../core/db');
const { DEFS, getAppSettings, validateSetting } = require('../../core/lib/settings');
const { lockGrid, isStale } = require('../../core/lib/cellConflict');

// GET /api/app-settings — danh sách cài đặt (nhãn, kiểu, giới hạn) + giá trị hiện tại. Chỉ Admin (route).
exports.list = async (req, res) => {
  const values = await getAppSettings(db);
  const items = Object.entries(DEFS).map(([key, d]) => ({ key, group: d.group, label: d.label, type: d.type, min: d.min, max: d.max, hint: d.hint || null, default: d.def, value: values[key] }));
  res.json({ data: items });
};

// PUT /api/app-settings  body { values: { key: value, ... }, seen: { key: giá trị đang thấy lúc tải } } — kiểm từng giá trị, lưu cả lô.
// Mục vừa bị người khác đổi thì giữ nguyên, trả ở `conflicts`; mục khác vẫn lưu (docs/specs/khoa-sua-dung-chung.md, nhóm 3).
exports.save = async (req, res) => {
  const input = req.body?.values;
  if (!input || typeof input !== 'object') return res.status(400).json({ message: 'Thiếu dữ liệu cài đặt' });
  const clean = {}; const errors = [];
  for (const [k, v] of Object.entries(input)) {
    const r = validateSetting(k, v);
    if (r.error) errors.push(r.error); else clean[k] = r.value;
  }
  if (errors.length) return res.status(400).json({ message: errors.join('\n') });
  const seen = req.body.seen || {}; const conflicts = [];
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await lockGrid(client, 'app_settings');
    const current = await getAppSettings(client);
    for (const [k, v] of Object.entries(clean)) {
      if (isStale(seen[k], current[k], v)) {
        const { rows: [u] } = await client.query(
          'SELECT COALESCE(u.full_name, u.username) AS by FROM app_settings s JOIN users u ON u.id = s.updated_by WHERE s.key = $1', [k]);
        conflicts.push({ key: k, label: DEFS[k].label, value: current[k], by: u?.by || null });
        continue;
      }
      await client.query(
        `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`, [k, JSON.stringify(v), req.user.id]);
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  res.json({ message: 'Đã lưu cài đặt', values: await getAppSettings(db), conflicts });
};
