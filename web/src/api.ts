// 前端 API 客户端：X-User 头由 App 注入（登录不在本题范围）。
const BASE = "/api";

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const r = await fetch(`${BASE}${path}`, init);
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

export interface Booking {
  id: number; device_id: number; user_id: number;
  starts_at: string; ends_at: string; status: string; cost: number;
}

export function mkApi(userId: number) {
  const headers = { "content-type": "application/json", "x-user": String(userId) };
  return {
    bookings(params: Record<string, string | number>) {
      const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      return call<{ items: Booking[]; total: number }>(`/bookings?${q}`, { headers });
    },
    devices() {
      return call(`/devices`, { headers });
    },
    create(body: unknown) {
      return call(`/bookings`, { method: "POST", headers, body: JSON.stringify(body) });
    },
    cancel(id: number) {
      return call(`/bookings/${id}/cancel`, { method: "POST", headers });
    },
    // 轮次二：审批历史与审批动作
    approvals(id: number) {
      return call(`/bookings/${id}/approvals`, { headers });
    },
    approve(id: number, level: number, decision: "approved" | "rejected") {
      return call(`/bookings/${id}/approve`, {
        method: "POST", headers, body: JSON.stringify({ level, decision })
      });
    },
    // 轮次三：排期日历（按日聚合）
    calendar(params: Record<string, string | number>) {
      const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      return call<{ date: string; count: number }[]>(`/schedules/calendar?${q}`, { headers });
    }
  };
}
