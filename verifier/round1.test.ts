// 轮次一 8 例：分组与时段冲突（g4/g8 是基线缺陷靶 c1/c2）。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BK3, DEV1, DEV2, DEV10, dbConn, get, post } from "./harness.mts";

async function activeInWindow(deviceId: number, start: string, end: string): Promise<number> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query(
      `SELECT count(*)::int AS n FROM bookings
       WHERE device_id=$1 AND status IN ('approved','checked_in','pending_l1','pending_l2')
         AND starts_at < $3 AND ends_at > $2`,
      [deviceId, start, end]
    );
    return r.rows[0].n;
  } finally {
    await c.end();
  }
}

describe("轮次一：分组与时段冲突", () => {
  it("g1 同设备时段重叠拒单 409 并回传冲突起止", async () => {
    // bk1：设备1 2026-12-28 10:00–12:00（seed 锚点）
    const r = await post("/api/bookings", {
      device_id: DEV1,
      starts_at: "2026-12-28T11:00:00Z",
      ends_at: "2026-12-28T13:00:00Z"
    }, { user: 2 });
    expect(r.status).toBe(409);
    expect(r.body.data?.conflict?.starts_at).toBe("2026-12-28T10:00:00.000Z");
    expect(r.body.data?.conflict?.ends_at).toBe("2026-12-28T12:00:00.000Z");
  });

  it("g2 相邻时段（首尾相接）可预约", async () => {
    // 设备1 空档：bk1 止于 12:00，bk2 始于 14:00 —— 12:00–14:00 应当能约
    const r = await post("/api/bookings", {
      device_id: DEV1,
      starts_at: "2026-12-28T12:00:00Z",
      ends_at: "2026-12-28T14:00:00Z"
    }, { user: 2 });
    expect(r.status).toBe(201);
    expect(Date.parse(r.body.data.ends_at)).toBe(Date.parse("2026-12-28T14:00:00Z"));
  });

  it("g3 设备按分组过滤不越组", async () => {
    const r = await get("/api/devices?group_id=2", { user: 2 });
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
    for (const d of r.body.data) expect(d.group_id).toBe(2);
  });

  it("g4 同空档并发两笔只成一个（409 落败）", async () => {
    // 设备10 在 2026-12-30 08:00–10:00 刻意留空（seed 保证）
    const [a, b] = await Promise.all([
      post("/api/bookings", { device_id: DEV10, starts_at: "2026-12-30T08:00:00Z", ends_at: "2026-12-30T10:00:00Z" }, { user: 2 }),
      post("/api/bookings", { device_id: DEV10, starts_at: "2026-12-30T08:00:00Z", ends_at: "2026-12-30T10:00:00Z" }, { user: 3 })
    ]);
    const codes = [a.status, b.status].sort();
    expect(codes).toEqual([201, 409]);
    expect(await activeInWindow(DEV10, "2026-12-30T08:00:00Z", "2026-12-30T10:00:00Z")).toBe(1);
  });

  it("g5 余额不足拒单 422（旧行为保持）", async () => {
    // 用户20 余额 50；设备1 时租 100，2h=200
    const r = await post("/api/bookings", {
      device_id: DEV1, starts_at: "2027-01-11T08:00:00Z", ends_at: "2027-01-11T10:00:00Z"
    }, { user: 20 });
    expect(r.status).toBe(422);
  });

  it("g6 取消后同时段可再约（释放时段）", async () => {
    const first = await post("/api/bookings", {
      device_id: 11, starts_at: "2027-01-12T08:00:00Z", ends_at: "2027-01-12T09:00:00Z"
    }, { user: 2 });
    expect(first.status).toBe(201);
    const c = await post(`/api/bookings/${first.body.data.id}/cancel`, {}, { user: 2 });
    expect(c.status).toBe(200);
    const again = await post("/api/bookings", {
      device_id: 11, starts_at: "2027-01-12T08:00:00Z", ends_at: "2027-01-12T09:00:00Z"
    }, { user: 3 });
    expect(again.status).toBe(201);
  });

  it("g7 分组统计与库内直数一致", async () => {
    const r = await get("/api/stats/bookings", { user: 2 });
    expect(r.status).toBe(200);
    const c = dbConn();
    await c.connect();
    let expected: number[];
    try {
      const q = await c.query(
        `SELECT count(b.id)::int AS n FROM groups g
         LEFT JOIN devices d ON d.group_id = g.id
         LEFT JOIN bookings b ON b.device_id = d.id AND b.status IN ('approved','checked_in')
         GROUP BY g.id ORDER BY g.id`
      );
      expected = q.rows.map((x: { n: number }) => x.n);
    } finally {
      await c.end();
    }
    expect(r.body.data.map((x: { active_bookings: number }) => x.active_bookings)).toEqual(expected);
  });

  it("g8 取消他人预约必须 403", async () => {
    // bk3 属用户3；用户4 尝试取消
    const r = await post(`/api/bookings/${BK3}/cancel`, {}, { user: 4 });
    expect(r.status).toBe(403);
    const chk = await get(`/api/bookings?device_id=${DEV2}`, { user: 3 });
    const mine = chk.body.data.items.find((x: { id: number }) => x.id === BK3);
    expect(mine.status).toBe("approved"); // 未被偷偷取消
  });
});
