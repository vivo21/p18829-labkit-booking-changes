// labkit 前端基线：预约列表 + 新建预约 + 冲突提示（轮次一交付面）。
// 轮次二/三的界面增量（审批按钮、排期日历）不在基线——UI 判分 u1/u3 因此为红。
import React, { useCallback, useEffect, useState } from "react";
import { Booking, mkApi } from "./api";

export interface AppProps {
  role: "member" | "admin";
  userId: number;
}

export function App({ role, userId }: AppProps) {
  const api = mkApi(userId);
  const [items, setItems] = useState<Booking[]>([]);
  const [conflict, setConflict] = useState<{ starts_at: string; ends_at: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api.bookings({ page: 1, page_size: 20 });
    if (r.body?.data) setItems(r.body.data.items);
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function book() {
    setBusy(true);
    setConflict(null);
    const r = await api.create({
      device_id: 1,
      starts_at: "2026-12-28T11:00:00Z",
      ends_at: "2026-12-28T13:00:00Z"
    });
    if (r.status === 409 && r.body?.data?.conflict) {
      setConflict(r.body.data.conflict);
    }
    await load();
    setBusy(false);
  }

  return (
    <div>
      <h1>labkit 设备预约</h1>
      <button data-testid="book-btn" disabled={busy} onClick={() => void book()}>
        预约 EQ-01 示例时段
      </button>
      {conflict && (
        <div data-testid="conflict-banner">
          时段冲突：已存在预约 {conflict.starts_at} ~ {conflict.ends_at}
        </div>
      )}
      <table>
        <tbody>
          {items.map((b) => (
            <tr data-testid="booking-row" key={b.id}>
              <td>#{b.id}</td>
              <td>{b.starts_at}</td>
              <td data-testid="status-badge">{b.status}</td>
              <td>
                <button data-testid="cancel-btn" onClick={() => void api.cancel(b.id).then(load)}>
                  取消
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
