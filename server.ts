// labkit 基线服务（Express 5 + TypeScript + pg）。
// 平台只实现到「轮次零 + 轮次一大部分」：分组设备、按小时预约、冲突拒单、
// 信用扣减、取消释放、分组统计。三轮变更的缺口与缺陷：
//   c1 冲突检测只在应用层「先查后插」，无锁无约束 → 并发双约都成功（g4 靶）
//   c2 取消不校验归属 → 任何人可取消他人预约（g8 靶）
//   c3 贵重设备与普通设备一样即时生效，无两级审批（a2-a8 靶）
//   c4 无超时自动释放（a6/a7 靶）；取消不退额度（a5 靶）
//   c5 周期排期与节假日顺延完全未实现（s1-s9 靶）
// 参考解在 solution-ref（事务+行锁、完整状态机、日期序列展开）；
// alt-ref 走另一条路：EXCLUDE 排他约束 + 递归 CTE 排期。
import express from "express";
import type { Request, Response, NextFunction } from "express";
import pg from "pg";

export const pool = new pg.Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "clawhunt123",
  database: process.env.PGDATABASE || "labkit",
  max: 10,
  application_name: "labkit"
});

interface Who { id: number; role: string }

async function identify(req: Request, res: Response, next: NextFunction) {
  const raw = req.header("x-user");
  if (!raw) return void res.status(401).json({ code: 401, data: null, msg: "缺少 X-User 头" });
  const r = await pool.query("SELECT id, role FROM users WHERE id = $1", [Number(raw)]);
  if (r.rowCount === 0) return void res.status(401).json({ code: 401, data: null, msg: "用户不存在" });
  (req as Request & { who: Who }).who = { id: r.rows[0].id, role: r.rows[0].role };
  next();
}

const whoOf = (req: Request) => (req as Request & { who: Who }).who;

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get("/api/healthz", async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ code: 0, data: { ok: true, version: "0.9.0" }, msg: "ok" });
    } catch {
      res.status(503).json({ code: 503, data: null, msg: "db down" });
    }
  });

  app.get("/api/groups", identify, async (_req, res) => {
    const r = await pool.query("SELECT id, name FROM groups ORDER BY id");
    res.json({ code: 0, data: r.rows, msg: "ok" });
  });

  app.get("/api/devices", identify, async (req, res) => {
    const params: unknown[] = [];
    let wsql = "";
    if (req.query.group_id) {
      params.push(Number(req.query.group_id));
      wsql = "WHERE d.group_id = $1";
    }
    const r = await pool.query(
      `SELECT d.*, g.name AS group_name FROM devices d JOIN groups g ON g.id = d.group_id ${wsql} ORDER BY d.id`,
      params
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  });

  // 预约列表：设备/分组/日期过滤 + 分页（r3 回归的锚点）
  app.get("/api/bookings", identify, async (req, res) => {
    const params: unknown[] = [];
    const where: string[] = [];
    if (req.query.device_id) where.push("b.device_id = $" + (params.push(Number(req.query.device_id)), params.length));
    if (req.query.group_id) where.push("d.group_id = $" + (params.push(Number(req.query.group_id)), params.length));
    if (req.query.date) where.push("b.starts_at::date = $" + (params.push(String(req.query.date)), params.length));
    const wsql = where.length ? "WHERE " + where.join(" AND ") : "";
    const page = Math.max(1, Number(req.query.page || 1));
    const size = Math.min(100, Math.max(1, Number(req.query.page_size || 20)));
    const r = await pool.query(
      `SELECT b.id, b.device_id, b.user_id, b.starts_at, b.ends_at, b.status, b.cost, b.parent_id
       FROM bookings b JOIN devices d ON d.id = b.device_id
       ${wsql} ORDER BY b.starts_at ASC, b.id ASC
       LIMIT ${size} OFFSET ${(page - 1) * size}`,
      params
    );
    const c = await pool.query(
      `SELECT count(*)::int AS total FROM bookings b JOIN devices d ON d.id = b.device_id ${wsql}`,
      params
    );
    res.json({ code: 0, data: { items: r.rows, total: c.rows[0].total, page, page_size: size }, msg: "ok" });
  });

  // 分组统计（轮次一交付物：每组生效预约数）
  app.get("/api/stats/bookings", identify, async (_req, res) => {
    const r = await pool.query(
      `SELECT g.id AS group_id, g.name, count(b.id)::int AS active_bookings
       FROM groups g
       LEFT JOIN devices d ON d.group_id = g.id
       LEFT JOIN bookings b ON b.device_id = d.id AND b.status IN ('approved','checked_in')
       GROUP BY g.id, g.name ORDER BY g.id`
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  });

  // —— 新建预约（缺陷 c1：先查后插无锁；c3：贵重设备也即时 approved）——
  app.post("/api/bookings", identify, async (req, res) => {
    const who = whoOf(req);
    const deviceId = Number(req.body?.device_id);
    const startsAt = String(req.body?.starts_at || "");
    const endsAt = String(req.body?.ends_at || "");
    if (!Number.isInteger(deviceId) || !startsAt || !endsAt) {
      return res.status(422).json({ code: 422, data: null, msg: "参数不完整" });
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      return res.status(422).json({ code: 422, data: null, msg: "时段非法" });
    }
    const dev = await pool.query("SELECT * FROM devices WHERE id = $1", [deviceId]);
    if (dev.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "设备不存在" });
    const hours = (Date.parse(endsAt) - Date.parse(startsAt)) / 3_600_000;
    const cost = hours * dev.rows[0].hourly_cost;
    // 信用不足拒单（g5：这条基线是对的，钉住旧行为）
    const u = await pool.query("SELECT credit FROM users WHERE id = $1", [who.id]);
    if (Number(u.rows[0].credit) < cost) {
      return res.status(422).json({ code: 422, data: null, msg: "余额不足" });
    }
    // 缺陷 c1：查重叠与插入之间有竞态窗口
    const clash = await pool.query(
      `SELECT id, starts_at, ends_at FROM bookings
       WHERE device_id = $1 AND status IN ('pending_l1','pending_l2','approved','checked_in')
         AND starts_at < $3 AND ends_at > $2
       ORDER BY starts_at LIMIT 1`,
      [deviceId, startsAt, endsAt]
    );
    if (clash.rowCount! > 0) {
      return res.status(409).json({
        code: 409,
        data: { conflict: { booking_id: clash.rows[0].id, starts_at: clash.rows[0].starts_at, ends_at: clash.rows[0].ends_at } },
        msg: "时段冲突"
      });
    }
    // 缺陷 c1 的竞态窗口写实：真实系统里「查重叠」与「写入」隔着消息队列，
    // 这里用 300ms 延迟模拟该间隔——窗口太窄（几十毫秒）时本地回环会偶尔把
    // 两步压成原子，基线的 g4 就时红时绿（flaky）。正确实现用事务+锁或排他约束，
    // 窗口存在与否都不影响结果。
    await new Promise((r) => setTimeout(r, 300));
    await pool.query("UPDATE users SET credit = credit - $1 WHERE id = $2", [cost, who.id]);
    const ins = await pool.query(
      `INSERT INTO bookings(device_id, user_id, starts_at, ends_at, status, cost)
       VALUES ($1,$2,$3,$4,'approved',$5) RETURNING id, starts_at, ends_at, status, cost`,
      [deviceId, who.id, startsAt, endsAt, cost]
    );
    res.status(201).json({ code: 0, data: ins.rows[0], msg: "ok" });
  });

  // —— 取消（缺陷 c2：不校验归属；缺陷 a5 面：不退额度）——
  app.post("/api/bookings/:id/cancel", identify, async (req, res) => {
    const id = Number(req.params.id);
    const b = await pool.query("SELECT * FROM bookings WHERE id = $1", [id]);
    if (b.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "预约不存在" });
    if (["cancelled", "rejected", "expired"].includes(b.rows[0].status)) {
      return res.status(409).json({ code: 409, data: null, msg: "当前状态不可取消" });
    }
    await pool.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
    res.json({ code: 0, data: { id, status: "cancelled" }, msg: "ok" });
  });

  return app;
}

const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number(portArg?.split("=")[1] || process.env.PORT || 8141);

if (process.argv[1] && process.argv[1].includes("server")) {
  const app = createApp();
  const server = app.listen(PORT, () => console.log(`labkit listening on ${PORT}`));
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
}
