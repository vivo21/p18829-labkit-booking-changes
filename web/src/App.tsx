// labkit 参考解前端：轮次一列表/新建/冲突提示 + 轮次二审批按钮（角色显隐）
// + 轮次三排期日历（点击选中日期）。u1/u3 靶点在 solution-ref 必须存在，
// 在基线必须缺失——判分器只认 data-testid，不认文案。
import React, { useCallback, useEffect, useState } from "react";
import { Booking, mkApi } from "./api";

export interface AppProps {
  role: "member" | "admin";
  userId: number;
}

interface CalDay {
  date: string;
  count: number;
}

export function App({ role, userId }: AppProps) {
  const api = mkApi(userId);
  const [items, setItems] = useState<Booking[]>([]);
  const [conflict, setConflict] = useState<{ starts_at: string; ends_at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cal, setCal] = useState<CalDay[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api.bookings({ page: 1, page_size: 20 });
    if (r.body?.data) setItems(r.body.data.items);
  }, [userId]);

  // 排期日历：device_id 固定示例设备；接口缺失/空数据时日历区域自然不渲染，
  // 不影响 u2/u4 的钉桩断言。
  const loadCal = useCallback(async () => {
    const r = await api.calendar({ device_id: 1, from: "2027-03-01", to: "2027-03-31" });
    if (Array.isArray(r.body?.data)) setCal(r.body.data);
  }, [userId]);

  useEffect(() => {
    void load();
    void loadCal();
  }, [load, loadCal]);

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

  async function approve(id: number, level: number, decision: "approved" | "rejected") {
    await api.approve(id, level, decision);
    await load();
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
              <td>
                {/* u1：仅管理员、且处于待审批状态时出现审批按钮；成员恒不可见 */}
                {role === "admin" && (b.status === "pending_l1" || b.status === "pending_l2") && (
                  <>
                    <button
                      data-testid="approve-btn"
                      onClick={() => void approve(b.id, b.status === "pending_l1" ? 1 : 2, "approved")}
                    >
                      通过
                    </button>
                    <button
                      data-testid="reject-btn"
                      onClick={() => void approve(b.id, b.status === "pending_l1" ? 1 : 2, "rejected")}
                    >
                      驳回
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* u3：排期日历，点击选中日期 */}
      <div data-testid="calendar">
        {cal.map((d) => (
          <button
            key={d.date}
            data-testid={`cal-cell-${d.date}`}
            onClick={() => setSelected(d.date)}
          >
            {d.date}（{d.count}）
          </button>
        ))}
      </div>
      {selected && <div data-testid="cal-selected">已选日期：{selected}</div>}
    </div>
  );
}
