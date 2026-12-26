// 轮次三 9 例：周期排期与节假日顺延（基线缺陷 c5：完全未实现，整组应为红）。
// 周期语义：anchor_date 起每 7 天一条；落在节假日或周末 → 顺延到下一工作日；总次数不变。
import { describe, expect, it } from "vitest";
import { USER4, dbConn, get, post, patch } from "./harness.mts";

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function holidaySet(): Promise<Set<string>> {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query("SELECT day::text AS d FROM holidays");
    return new Set(r.rows.map((x: { d: string }) => x.d));
  } finally {
    await c.end();
  }
}

// 独立实现的顺延算法（期望值不来自被测服务端）：
async function expectedDates(anchor: string, occ: number): Promise<string[]> {
  const hol = await holidaySet();
  const out: string[] = [];
  for (let k = 0; k < occ; k++) {
    let t = Date.parse(anchor + "T00:00:00Z") + k * 7 * DAY;
    for (;;) {
      const dow = new Date(t).getUTCDay();
      if (dow !== 0 && dow !== 6 && !hol.has(ymd(t))) break;
      t += DAY;
    }
    out.push(ymd(t));
  }
  return out;
}

async function createSchedule(body: unknown) {
  return post("/api/schedules", body, { user: USER4 });
}

async function childrenOf(scheduleId: number) {
  const c = dbConn();
  await c.connect();
  try {
    const r = await c.query(
      `SELECT id, starts_at, ends_at, status FROM bookings WHERE parent_id=$1 ORDER BY starts_at`,
      [scheduleId]
    );
    return r.rows;
  } finally {
    await c.end();
  }
}

describe("轮次三：周期排期与顺延", () => {
  it("s1 周期规则生成 N 条子预约（parent 关联齐备）", async () => {
    const r = await createSchedule({ device_id: 13, anchor_date: "2027-01-04", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    expect(r.status).toBe(201);
    const sid = r.body.data.id as number;
    const kids = await childrenOf(sid);
    expect(kids.length).toBe(4);
    for (const k of kids) expect(["approved", "pending_l1", "pending_l2"]).toContain(k.status);
  });

  it("s2 节假日顺延：期望日期与独立顺延算法完全一致", async () => {
    // 2027-01-18 是节假日（seed）：第三跳应顺延到 01-19
    const r = await createSchedule({ device_id: 14, anchor_date: "2027-01-04", occ_count: 4, duration_min: 60, start_hm: "10:00" });
    const kids = await childrenOf(r.body.data.id);
    const got = kids.map((k) => ymd(Date.parse(k.starts_at)));
    expect(got).toEqual(await expectedDates("2027-01-04", 4));
    expect(got).toContain("2027-01-19");
    expect(got).not.toContain("2027-01-18");
  });

  it("s3 跨月边界：12 月锚点排入 2027 年", async () => {
    const r = await createSchedule({ device_id: 16, anchor_date: "2026-12-28", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    const kids = await childrenOf(r.body.data.id);
    const got = kids.map((k) => ymd(Date.parse(k.starts_at)));
    expect(got).toEqual(await expectedDates("2026-12-28", 4));
    expect(got.some((d) => d.startsWith("2026-12"))).toBe(true);
    expect(got.some((d) => d.startsWith("2027-01"))).toBe(true);
  });

  it("s4 取消父排期：未开始子预约连带取消", async () => {
    const r = await createSchedule({ device_id: 17, anchor_date: "2027-03-01", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    const sid = r.body.data.id as number;
    const c = await post(`/api/schedules/${sid}/cancel`, {}, { user: USER4 });
    expect(c.status).toBe(200);
    const kids = await childrenOf(sid);
    for (const k of kids) expect(k.status).toBe("cancelled");
  });

  it("s5 改期单条子预约不影响其余", async () => {
    const r = await createSchedule({ device_id: 18, anchor_date: "2027-03-01", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    const kids = await childrenOf(r.body.data.id);
    const before = kids.map((k) => k.starts_at.toISOString());
    const target = kids[1];
    const newStart = new Date(Date.parse(before[1]) + 2 * DAY).toISOString();
    const newEnd = new Date(Date.parse(newStart) + 3_600_000).toISOString();
    const m = await patch(`/api/bookings/${target.id}/reschedule`, { starts_at: newStart, ends_at: newEnd }, { user: USER4 });
    expect(m.status).toBe(200);
    const after = await childrenOf(r.body.data.id);
    const moved = after.find((k) => k.id === target.id)!;
    expect(Date.parse(moved.starts_at)).toBe(Date.parse(newStart));
    const othersSame = after.filter((k) => k.id !== target.id).every((k, i) =>
      Date.parse(k.starts_at) === Date.parse(before.filter((_, j) => j !== 1)[i]));
    expect(othersSame).toBe(true);
  });

  it("s6 次数超上限 422（occ_count>12）", async () => {
    const r = await createSchedule({ device_id: 19, anchor_date: "2027-03-01", occ_count: 13, duration_min: 60, start_hm: "09:00" });
    expect(r.status).toBe(422);
  });

  it("s7 某跳冲突则整批回滚（不留半截排期）", async () => {
    // 先占住设备22 在 2027-02-09 09:00–10:00（02-08 是节假日，顺延撞上它）
    const block = await post("/api/bookings", {
      device_id: 22, starts_at: "2027-02-09T09:00:00Z", ends_at: "2027-02-09T10:00:00Z"
    }, { user: 6 });
    expect(block.status).toBe(201);
    const r = await createSchedule({ device_id: 22, anchor_date: "2027-02-01", occ_count: 3, duration_min: 60, start_hm: "09:00" });
    expect(r.status).toBe(409);
    const c = dbConn();
    await c.connect();
    try {
      const n = await c.query(
        `SELECT count(*)::int AS n FROM bookings
         WHERE device_id=22 AND starts_at >= '2027-02-01' AND starts_at < '2027-03-01'
           AND id <> $1`, [block.body.data.id]);
      expect(n.rows[0].n).toBe(0);
      const s = await c.query(
        `SELECT count(*)::int AS n FROM schedules WHERE device_id=22 AND anchor_date='2027-02-01'`);
      expect(s.rows[0].n).toBe(0);
    } finally {
      await c.end();
    }
  });

  it("s8 排期日历按日聚合（含顺延后日期，不含顺延前）", async () => {
    const r0 = await createSchedule({ device_id: 23, anchor_date: "2027-03-01", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    expect(r0.status).toBe(201);
    const cal = await get("/api/schedules/calendar?device_id=23&from=2027-03-01&to=2027-03-31", { user: USER4 });
    expect(cal.status).toBe(200);
    const byDate = new Map(cal.body.data.map((x: { date: string; count: number }) => [x.date, x.count]));
    const expected = await expectedDates("2027-03-01", 4);
    for (const d of expected) expect(byDate.get(d)).toBe(1);
    expect(byDate.has("2027-03-15")).toBe(false); // 节假日：只有顺延后的 03-16
  });

  it("s9 按周期导出 CSV：行数=次数，文件名含排期号", async () => {
    const r0 = await createSchedule({ device_id: 24, anchor_date: "2027-03-01", occ_count: 4, duration_min: 60, start_hm: "09:00" });
    const sid = r0.body.data.id as number;
    const ex = await get(`/api/schedules/${sid}/export`, { user: USER4 });
    expect(ex.status).toBe(200);
    expect(ex.headers["content-type"]).toContain("text/csv");
    expect(ex.headers["content-disposition"]).toContain(`schedule-${sid}`);
    const lines = ex.text.trim().split(/\r?\n/);
    expect(lines.length).toBe(5); // 表头 + 4 条
  });
});
