// 回归 3 例：三轮变更叠加后旧行为不丢（基线应全绿，钉住「不许删功能凑绿」）。
import { describe, expect, it } from "vitest";
import { BK3, DEV2, get, post } from "./harness.mts";

describe("回归：旧功能不丢", () => {
  it("r1 缺用户头一律 401", async () => {
    const r = await get("/api/devices", {});
    expect(r.status).toBe(401);
  });

  it("r2 轮次一旧冲突行为仍在（重叠仍 409）", async () => {
    // bk7 锚点：设备30 2027-05-20 09:00–11:00 属用户9——
    // 该用户不被任何写用例扣费，避免余额耗尽把 409 变 422。
    const r = await post("/api/bookings", {
      device_id: 30, starts_at: "2027-05-20T09:30:00Z", ends_at: "2027-05-20T10:30:00Z"
    }, { user: 9 });
    expect(r.status).toBe(409);
  });

  it("r3 列表按设备+日期过滤分页总数正确（锚点 bk3 可见）", async () => {
    // 按日期过滤后断言：随机段在同设备有更早预约，不限定日期则 bk3 未必在第一页。
    const r = await get(`/api/bookings?device_id=${DEV2}&date=2026-12-29&page=1&page_size=5`, { user: 3 });
    expect(r.status).toBe(200);
    expect(r.body.data.items.length).toBeLessThanOrEqual(5);
    expect(r.body.data.total).toBeGreaterThanOrEqual(1);
    expect(r.body.data.items.map((x: { id: number }) => x.id)).toContain(BK3);
  });
});
