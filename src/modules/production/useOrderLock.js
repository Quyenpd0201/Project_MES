import { useState, useEffect, useRef, useCallback } from "react";
import { orderLock } from "../../mesApi.js";
import { toast } from "../../ui.js";

const PING_MS = 30000;
const ACTIVITY = ["keydown", "pointerdown", "wheel"];

/** Giữ khóa sửa trong lúc chạy fn (vd lưu NVL cho lệnh vừa tạo), xong nhả ngay. */
export async function withOrderLock(id, fn) {
  const { token } = await orderLock.acquire(id);
  try { return await fn(); } finally { await orderLock.release(id, token); }
}

/**
 * Khóa sửa một lệnh sản xuất (docs/specs/khoa-sua-lenh-san-xuat.md).
 *  held: đang giữ quyền sửa · other: { user_name, since, same_user } người khác đang giữ · lost: câu báo vừa mất quyền sửa.
 *  acquire() → null (không vào được, đã báo) hoặc { changed }: lệnh đã bị đổi kể từ lần giữ khóa trước.
 */
export function useOrderLock(orderId) {
  const [held, setHeld] = useState(false);
  const [other, setOther] = useState(null);
  const [lost, setLost] = useState("");
  const token = useRef(null);
  const stamp = useRef(null);
  const active = useRef(false);
  const alive = useRef(true);
  const pending = useRef(null); // đang xin khóa: bấm nhanh 2 lần dùng chung một lần xin

  const refresh = useCallback(async () => {
    if (!orderId || token.current) return;
    try { const l = await orderLock.status(orderId); if (!token.current) setOther(l); } catch { /* mất mạng: lần sau hỏi lại */ }
  }, [orderId]);

  const acquire = useCallback(() => {
    pending.current ||= (async () => { try {
      const r = await orderLock.acquire(orderId, stamp.current || undefined);
      if (!alive.current) { orderLock.release(orderId, r.token); return null; } // đã rời màn trong lúc chờ
      token.current = r.token; stamp.current = r.stamp; active.current = false;
      setHeld(true); setOther(null); setLost("");
      return { changed: r.changed };
    } catch (e) { toast.error(e.message, { duration: 6000 }); refresh(); return null; }
    finally { pending.current = null; } })();
    return pending.current;
  }, [orderId, refresh]);

  const release = useCallback(() => {
    const t = token.current;
    token.current = null; stamp.current = null;
    setHeld(false); setLost("");
    return t ? orderLock.release(orderId, t) : Promise.resolve();
  }, [orderId]);

  // Đang giữ khóa: báo tín hiệu đều đặn, kèm việc có thao tác hay không
  useEffect(() => {
    if (!held) return undefined;
    const mark = () => { active.current = true; };
    ACTIVITY.forEach((e) => document.addEventListener(e, mark, { capture: true, passive: true }));
    const ping = async () => {
      const t = token.current, was = active.current;
      if (!t) return;
      active.current = false;
      try { await orderLock.ping(orderId, was); }
      catch (e) {
        if (e.status !== 409) { active.current = active.current || was; return; } // mất mạng: thử lại lần sau
        if (token.current !== t) return;
        token.current = null; setHeld(false); orderLock.release(orderId, t);
        setLost(/đang sửa lệnh này/.test(e.message) ? e.message : "Bạn đã hết quyền sửa lệnh này (lâu không thao tác, mất mạng hoặc Admin đã mở khóa).");
      }
    };
    const timer = setInterval(ping, PING_MS);
    return () => { clearInterval(timer); ACTIVITY.forEach((e) => document.removeEventListener(e, mark, { capture: true })); };
  }, [held, orderId]);

  // Đang xem: cập nhật "ai đang sửa"
  useEffect(() => {
    if (!orderId || held) return undefined;
    refresh();
    const timer = setInterval(refresh, PING_MS);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [orderId, held, refresh]);

  // Rời màn / đóng trang → nhả khóa
  useEffect(() => {
    alive.current = true;
    const drop = () => { const t = token.current; if (t) { token.current = null; orderLock.release(orderId, t); } };
    const onHide = () => { if (token.current) { drop(); setHeld(false); setLost("Trang vừa được mở lại nên quyền sửa đã được nhả."); } };
    window.addEventListener("pagehide", onHide);
    return () => { window.removeEventListener("pagehide", onHide); alive.current = false; drop(); };
  }, [orderId]);

  return { held, other, lost, acquire, release, refresh };
}
