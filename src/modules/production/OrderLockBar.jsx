import React, { useState } from "react";
import { Lock, AlertTriangle } from "lucide-react";
import { Modal } from "../../components.jsx";
import { orderLock } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { toast } from "../../ui.js";

/* Dải báo khóa sửa: người khác đang sửa (Admin mở khóa được) hoặc mình vừa mất quyền sửa. lock = useOrderLock(). */
export default function OrderLockBar({ orderId, lock, onResume }) {
  const { isAdmin } = usePerm();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { other, lost } = lock;

  const unlock = async () => {
    setBusy(true);
    try { const r = await orderLock.forceRelease(orderId); toast.success(r.message); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); setAsking(false); lock.refresh(); }
  };

  if (lost) return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
      <AlertTriangle size={16} aria-hidden="true" className="shrink-0" />
      <span className="flex-1 min-w-[220px]">{lost} Phần chưa lưu vẫn còn trên màn hình.</span>
      <button type="button" onClick={onResume} className="btn-ghost py-1 text-sm">Sửa tiếp</button>
    </div>
  );
  if (!other) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <Lock size={16} aria-hidden="true" className="shrink-0" />
      <span className="flex-1 min-w-[220px]">
        {other.same_user ? <>Bạn đang mở sửa lệnh này ở một cửa sổ khác từ {other.since}.</> : <><b>{other.user_name}</b> đang sửa lệnh này từ {other.since}.</>} Hiện chỉ xem được.
      </span>
      {isAdmin && <button type="button" onClick={() => setAsking(true)} className="btn-ghost py-1 text-sm">Mở khóa</button>}
      <Modal open={asking} size="sm" title="Mở khóa lệnh" onClose={() => setAsking(false)} dirty={false} locked={busy}
        footer={<>
          <button type="button" onClick={() => setAsking(false)} disabled={busy} className="btn-ghost">Không</button>
          <button type="button" onClick={unlock} disabled={busy} className="btn-primary">{busy ? "Đang mở…" : "Mở khóa"}</button>
        </>}>
        <p className="text-sm text-slate-600">Phần <b>{other.user_name}</b> đang sửa mà chưa lưu sẽ không lưu được nữa. Hệ thống ghi lại việc mở khóa này.</p>
      </Modal>
    </div>
  );
}
