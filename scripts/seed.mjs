// labkit 合成种子（SEED=20261225，幂等：先清后灌，逐字节可复现）。
// 6 分组、60 台设备、24 名用户、902 条预约（7 条锚点 + 895 条随机）、12 个节假日。
// 判分锚点全部用显式 id 的样本预约（见 harness.mts），其余行随机但确定：
//   bk1  设备1 冲突靶（10:00–12:00 approved）
//   bk3  设备2 取消靶（属用户3，用户4 越权取消应 403）
//   bk4  设备15（贵重）pending_l1；bk5  pending_l2 —— 两级审批链靶
//   设备10 在 12-30 08:00–10:00 刻意留空 —— 并发双约靶
//   用户20 余额 50 —— 信用不足拒单靶
import pg from "pg";
import { mkRandom } from "./seedgen.mjs";

const SEED = Number(process.env.SEED || 20261225);
const rand = mkRandom(SEED);
const pick = (arr) => arr[rand.int(arr.length)];

const DB = process.env.PGDATABASE || "labkit";
const client = new pg.Client({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database: DB,
  application_name: "labkit-seed"
});
await client.connect();

const T0 = Date.UTC(2026, 11, 1); // 2026-12-01
const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

await client.query("BEGIN");
await client.query("TRUNCATE approvals, bookings, schedules, holidays, users, devices, groups RESTART IDENTITY CASCADE");

const groupNames = ["物理", "化学", "生物", "光学", "电子", "显微"];
for (let g = 1; g <= 6; g++) {
  await client.query("INSERT INTO groups(id,name) VALUES ($1,$2)", [g, `${groupNames[g - 1]}仪器组`]);
}

// 设备：每组 10 台；id≡5 mod 10 为贵重设备（需两级审批）；容量全部为 1
const devices = [];
for (let d = 1; d <= 60; d++) {
  const cost = 20 + ((d * 13) % 9) * 20; // 20..180
  const valuable = d % 10 === 5;
  devices.push({ id: d, group_id: ((d - 1) % 6) + 1, name: `EQ-${String(d).padStart(2, "0")}`, capacity: 1, hourly_cost: cost, valuable });
  await client.query(
    "INSERT INTO devices(id,group_id,name,capacity,hourly_cost,valuable) VALUES ($1,$2,$3,$4,$5,$6)",
    [d, ((d - 1) % 6) + 1, `EQ-${String(d).padStart(2, "0")}`, 1, cost, valuable]
  );
}

// 用户：id≤20 成员、21..24 管理员；用户20 余额刻意 50（低于任何 2h 预约成本）
for (let u = 1; u <= 24; u++) {
  const role = u > 20 ? "admin" : "member";
  const credit = u === 20 ? 50 : 500 + (u % 5) * 100;
  await client.query("INSERT INTO users(id,name,role,credit) VALUES ($1,$2,$3,$4)",
    [u, `lab-user-${String(u).padStart(2, "0")}`, role, credit]);
}

// 节假日（顺延算法数据源）：含周末外的调休与检修日
const holidays = [
  ["2026-12-25", "圣诞"], ["2026-12-31", "跨年"], ["2027-01-01", "元旦"], ["2027-01-02", "元旦调休"],
  ["2027-01-18", "年检"], ["2027-02-08", "设备检修日"], ["2027-02-12", "春节"], ["2027-02-17", "春节调休"],
  ["2027-03-01", "开放日闭馆"], ["2027-03-15", "年检"], ["2027-04-05", "清明"], ["2027-05-01", "劳动节"]
];
for (const [day, note] of holidays) {
  await client.query("INSERT INTO holidays(day,note) VALUES ($1,$2)", [day, note]);
}

// —— 锚点预约（显式 id，判分引用）——
const deviceCost = (id) => devices[id - 1].hourly_cost;
async function insBooking(id, deviceId, userId, startMs, hours, status, extra = {}) {
  await client.query(
    `INSERT INTO bookings(id, device_id, user_id, starts_at, ends_at, status, cost, checked_in_at, parent_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, deviceId, userId, iso(startMs), iso(startMs + hours * HOUR), status,
      hours * deviceCost(deviceId), extra.checked_in_at ?? null, extra.parent_id ?? null]
  );
}
await insBooking(1, 1, 2, Date.UTC(2026, 11, 28, 10, 0), 2, "approved");
await insBooking(2, 1, 2, Date.UTC(2026, 11, 28, 14, 0), 2, "approved");
await insBooking(3, 2, 3, Date.UTC(2026, 11, 29, 9, 0), 2, "approved");
await insBooking(4, 15, 2, Date.UTC(2026, 11, 29, 14, 0), 3, "pending_l1");
await insBooking(5, 15, 2, Date.UTC(2026, 11, 29, 16, 0), 2, "pending_l2");
await insBooking(6, 3, 2, Date.UTC(2026, 11, 10, 8, 0), 2, "approved"); // 未签到且早已开始——a6 过期扫描靶
await insBooking(7, 30, 9, Date.UTC(2027, 4, 20, 9, 0), 2, "approved"); // r2 回归靶：用户9 独占窗口

// —— 历史与存量预约（id 8..902，覆盖各状态，2026-12-01..12-20）——
// 刻意不在设备10 的 2026-12-30 08:00–10:00 落任何行（并发双约靶窗口）。
const statuses = ["approved", "approved", "approved", "cancelled", "rejected", "expired", "checked_in"];
let id = 7;
for (let i = 8; i <= 902; i++) {
  id += 1;
  const d = 1 + ((i * 7 + 3) % 60);
  const u = 1 + ((i * 5 + 11) % 20); // 只有成员下单
  const dayOff = (i * 3) % 20; // 12-01..12-20
  const hour = 8 + ((i * 5) % 10); // 08..17 起
  const hours = 1 + ((i * 11) % 3);
  // 设备10 的靶窗口跳过（12-30 不在这段，天然留空；再防 12 月窗口撞车）
  if (d === 10 && dayOff === 19 && hour === 8) continue;
  const startMs = T0 + dayOff * DAY + hour * HOUR;
  const status = pick(statuses);
  const extra = status === "checked_in" ? { checked_in_at: iso(startMs + 10 * 60_000) } : {};
  await insBooking(id, d, u, startMs, hours, status, extra);
}
await client.query("SELECT setval('bookings_id_seq', 902, true)");
await client.query("COMMIT");

const counts = {};
for (const t of ["groups", "devices", "users", "bookings", "holidays"]) {
  counts[t] = (await client.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
}
console.log(JSON.stringify({ seed: SEED, ...counts }));
await client.end();
