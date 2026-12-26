// 轮次二 8 例：两级审批与超时释放（基线缺陷 c3/c4：贵重设备即时生效、无审批、无过期）。
// 依赖顺序：a2/a3 处理 seed 锚点 bk4/bk5，a8 读 bk4 的审批历史——vitest 文件内顺序执行。
import { describe, expect, it } from "vitest";
import { ADMIN21, BK4, BK5, DEV3, DEV15, USER4, dbConn, get, post } from "./harness.mts";

async function bookingRow(id: number) {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query("SELECT status, user_id, cost FROM bookings WHERE id=$1", [id]);
    return r.rows[0];
  } finally {
    await c.end();
  }
}
async function creditOf(uid: number): Promise<number> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query("SELECT credit::int AS c FROM users WHERE id=$1", [uid]);
    return r.rows[0].c;
  } finally {
    await c.end();
  }
}

describe("轮次二：两级审批与超时释放", () => {
  it("a1 普通设备提交即生效（旧行为保持）", async () => {
    const r = await post("/api/bookings", {
      device_id: 21, starts_at: "2027-04-01T08:00:00Z", ends_at: "2027-04-01T09:00:00Z"
    }, { user: USER4 });
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe("approved");
  });

  it("a2 贵重设备一级通过后仍待二级", async () => {
    // bk4：设备15（贵重）pending_l1
    const r = await post(`/api/bookings/${BK4}/approve`, { level: 1, decision: "approved" }, { user: ADMIN21 });
    expect(r.status).toBe(200);
    expect((await bookingRow(BK4)).status).toBe("pending_l2");
  });

  it("a3 二级通过后生效", async () => {
    // bk5：设备15 pending_l2
    const r = await post(`/api/bookings/${BK5}/approve`, { level: 2, decision: "approved" }, { user: ADMIN21 });
    expect(r.status).toBe(200);
    expect((await bookingRow(BK5)).status).toBe("approved");
  });

  it("a4 驳回后终态：再审批必须 409", async () => {
    const nb = await post("/api/bookings", {
      device_id: DEV15, starts_at: "2027-01-20T08:00:00Z", ends_at: "2027-01-20T09:00:00Z"
    }, { user: USER4 });
    expect(nb.status).toBe(201);
    expect(nb.body.data.status).toBe("pending_l1"); // 贵重设备不得即时生效
    const id = nb.body.data.id as number;
    const rej = await post(`/api/bookings/${id}/approve`, { level: 1, decision: "rejected" }, { user: ADMIN21 });
    expect(rej.status).toBe(200);
    expect((await bookingRow(id)).status).toBe("rejected");
    const again = await post(`/api/bookings/${id}/approve`, { level: 1, decision: "approved" }, { user: ADMIN21 });
    expect(again.status).toBe(409);
  });

  it("a5 取消返还额度", async () => {
    const before = await creditOf(USER4);
    const nb = await post("/api/bookings", {
      device_id: 12, starts_at: "2027-04-02T08:00:00Z", ends_at: "2027-04-02T10:00:00Z"
    }, { user: USER4 });
    expect(nb.status).toBe(201);
    const mid = await creditOf(USER4);
    expect(mid).toBeLessThan(before);
    const c = await post(`/api/bookings/${nb.body.data.id}/cancel`, {}, { user: USER4 });
    expect(c.status).toBe(200);
    expect(await creditOf(USER4)).toBe(before);
  });

  it("a6 过期未签到自动释放（开始 30 分钟后仍未签到 → expired）", async () => {
    // bk6：设备3 2026-12-10 08:00–10:00 approved、无签到、早已开始
    const scan = await post("/api/scan/expiration", {}, { user: ADMIN21 });
    expect(scan.status).toBe(200);
    expect(scan.body.data.expired_ids).toContain(BK6ID());
    expect((await bookingRow(BK6ID())).status).toBe("expired");
  });

  it("a7 释放后同时段他人可预约", async () => {
    const r = await post("/api/bookings", {
      device_id: DEV3, starts_at: "2026-12-10T08:00:00Z", ends_at: "2026-12-10T10:00:00Z"
    }, { user: 5 });
    expect(r.status).toBe(201);
  });

  it("a8 审批历史存在且按时间倒序", async () => {
    const r = await get(`/api/bookings/${BK4}/approvals`, { user: ADMIN21 });
    expect(r.status).toBe(200);
    const rows = r.body.data;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < rows.length; i++) {
      expect(Date.parse(rows[i - 1].created_at)).toBeGreaterThanOrEqual(Date.parse(rows[i].created_at));
    }
  });
});

// 包内共享（a6 与断言都用同一锚点 id）
function BK6ID() { return 6; }
