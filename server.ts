// labkit 第二正确实现（alt-ref）：与 solution-ref 判分同样全绿，但手法不同：
//   互斥      → 锁 devices 行（SELECT ... FOR UPDATE），不用 advisory 锁；
//               新建/排期/改期共享同一互斥域
//   扣费      → 原子条件更新（UPDATE ... WHERE credit >= cost RETURNING），
//               不「先读后减」
//   排期日期  → SQL 递归 CTE 展开顺延链，不用 JS 循环查 holidays
// 功能语义（状态机、返还口径、回滚语义）与 solution-ref 完全一致：
//   轮次一：锁覆盖「查重叠→写入」，并发只成一笔；取消校验归属
//   轮次二：两级审批状态机 + approvals 审计 + 取消/驳回返还 + 过期扫描
//   轮次三：周期排期（每 7 天、周末/节假日顺延、次数不变）、整批回滚、
//           连带取消、单条改期、日历聚合、CSV 导出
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
  // 连接级固定 UTC：starts_at::date、to_char 等日期截断不随服务器本地时区漂移，
  // 顺延与日历聚合的断言因此可在任意机器复现。
  options: "-c timezone=UTC",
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

  // —— 新建预约（alt-ref 路线：设备行 FOR UPDATE + 原子条件扣费）——
  // 与 solution-ref 的 advisory 锁殊途同归：都是把「查重叠→写入」串行化在
  // 同一把锁下（这里锁 devices 行本身，天然与排期/改期共享互斥域）。
  // 扣费不「先读后减」，而是 UPDATE ... WHERE credit >= cost RETURNING：
  // 余额判定与扣减合并成一条原子语句，零竞态面。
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
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // 行锁即互斥键：并发第二笔在这里排队，直到第一笔提交才读到其写入
      const dev = await client.query("SELECT * FROM devices WHERE id = $1 FOR UPDATE", [deviceId]);
      if (dev.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "设备不存在" });
      }
      const device = dev.rows[0];
      const hours = (Date.parse(endsAt) - Date.parse(startsAt)) / 3_600_000;
      const cost = hours * device.hourly_cost;
      const status = device.valuable ? "pending_l1" : "approved";
      const clash = await client.query(
        `SELECT id, starts_at, ends_at FROM bookings
         WHERE device_id = $1 AND status IN ('pending_l1','pending_l2','approved','checked_in')
           AND starts_at < $3 AND ends_at > $2
         ORDER BY starts_at LIMIT 1`,
        [deviceId, startsAt, endsAt]
      );
      if (clash.rowCount! > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          code: 409,
          data: { conflict: { booking_id: clash.rows[0].id, starts_at: clash.rows[0].starts_at, ends_at: clash.rows[0].ends_at } },
          msg: "时段冲突"
        });
      }
      // 模拟消息队列间隔：锁使窗口无害（与 solution-ref 相同的窗口设定）
      await new Promise((r) => setTimeout(r, 300));
      const debited = await client.query(
        "UPDATE users SET credit = credit - $1 WHERE id = $2 AND credit >= $3 RETURNING id",
        [cost, who.id, cost]
      );
      if (debited.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(422).json({ code: 422, data: null, msg: "余额不足" });
      }
      const ins = await client.query(
        `INSERT INTO bookings(device_id, user_id, starts_at, ends_at, status, cost)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, starts_at, ends_at, status, cost`,
        [deviceId, who.id, startsAt, endsAt, status, cost]
      );
      await client.query("COMMIT");
      res.status(201).json({ code: 0, data: ins.rows[0], msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // —— 取消（修 c2：校验归属；修 a5：返还额度）——
  // 管理员可取消任意预约（审批链条需要兜底入口），成员只能取消自己的。
  // 返还额度按 booking.cost 原额回滚；已终态（cancelled/rejected/expired）409。
  app.post("/api/bookings/:id/cancel", identify, async (req, res) => {
    const who = whoOf(req);
    const id = Number(req.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const b = await client.query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [id]);
      if (b.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "预约不存在" });
      }
      if (b.rows[0].user_id !== who.id && who.role !== "admin") {
        await client.query("ROLLBACK");
        return res.status(403).json({ code: 403, data: null, msg: "只能取消自己的预约" });
      }
      if (["cancelled", "rejected", "expired"].includes(b.rows[0].status)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ code: 409, data: null, msg: "当前状态不可取消" });
      }
      await client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
      // 计费口径：单笔预约下单即扣费、取消原额返还；排期批量子预约不落扣
      // （批量下发延后计费），所以 parent_id 非空的行取消时不返还——
      // 返还只针对真正扣过钱的行，保证额度守恒。
      if (b.rows[0].parent_id === null) {
        await client.query("UPDATE users SET credit = credit + $1 WHERE id = $2", [b.rows[0].cost, b.rows[0].user_id]);
      }
      await client.query("COMMIT");
      res.json({ code: 0, data: { id, status: "cancelled" }, msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // —— 两级审批（修 c3：valuable 设备 pending_l1 → pending_l2 → approved）——
  // 状态机（严格）：level 1 只作用于 pending_l1，level 2 只作用于 pending_l2；
  // decision=rejected → 终态 rejected 并返还额度；终态再审批一律 409；
  // 非贵重设备的预约不经审批（下单即 approved），对其审批也是 409。
  // 每一步写 approvals 审计行（a8 的历史来源），仅管理员可操作。
  app.post("/api/bookings/:id/approve", identify, async (req, res) => {
    const who = whoOf(req);
    if (who.role !== "admin") {
      return res.status(403).json({ code: 403, data: null, msg: "仅管理员可审批" });
    }
    const id = Number(req.params.id);
    const level = Number(req.body?.level);
    const decision = String(req.body?.decision || "");
    if (![1, 2].includes(level) || !["approved", "rejected"].includes(decision)) {
      return res.status(422).json({ code: 422, data: null, msg: "审批参数非法" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const b = await client.query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [id]);
      if (b.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "预约不存在" });
      }
      const row = b.rows[0];
      const expectStatus = level === 1 ? "pending_l1" : "pending_l2";
      if (row.status !== expectStatus) {
        await client.query("ROLLBACK");
        return res.status(409).json({ code: 409, data: null, msg: `当前状态(${row.status})不可做${level}级审批` });
      }
      const nextStatus = decision === "rejected"
        ? "rejected"
        : level === 1 ? "pending_l2" : "approved";
      await client.query("UPDATE bookings SET status = $1 WHERE id = $2", [nextStatus, id]);
      if (decision === "rejected") {
        // 驳回即终态：额度返还，时段随之释放（与取消同口径）
        await client.query("UPDATE users SET credit = credit + $1 WHERE id = $2", [row.cost, row.user_id]);
      }
      await client.query(
        "INSERT INTO approvals(booking_id, level, actor_id, decision) VALUES ($1,$2,$3,$4)",
        [id, level, who.id, decision]
      );
      await client.query("COMMIT");
      res.json({ code: 0, data: { id, status: nextStatus }, msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // 审批历史：按时间倒序（a8）
  app.get("/api/bookings/:id/approvals", identify, async (req, res) => {
    const r = await pool.query(
      `SELECT a.id, a.booking_id, a.level, a.actor_id, u.name AS actor_name, a.decision, a.created_at
       FROM approvals a JOIN users u ON u.id = a.actor_id
       WHERE a.booking_id = $1
       ORDER BY a.created_at DESC, a.id DESC`,
      [Number(req.params.id)]
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  });

  // —— 超时自动释放（修 c4：开始 30 分钟仍未签到 → expired）——
  // 扫描是幂等的：只有 status='approved' 且 checked_in_at IS NULL 的行会翻；
  // 返还额度与取消同口径。返回 expired_ids 供运维核对（a6 断言用）。
  app.post("/api/scan/expiration", identify, async (req, res) => {
    const who = whoOf(req);
    if (who.role !== "admin") {
      return res.status(403).json({ code: 403, data: null, msg: "仅管理员可触发扫描" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const rows = await client.query(
        `UPDATE bookings SET status = 'expired'
         WHERE status = 'approved' AND checked_in_at IS NULL
           AND starts_at < now() - interval '30 minutes'
         RETURNING id`
      );
      const ids = rows.rows.map((x: { id: number }) => x.id);
      if (ids.length > 0) {
        await client.query(
          `UPDATE users u SET credit = u.credit + s.cost
           FROM (SELECT user_id, sum(cost)::int AS cost FROM bookings WHERE id = ANY($1) GROUP BY user_id) s
           WHERE u.id = s.user_id`,
          [ids]
        );
      }
      await client.query("COMMIT");
      res.json({ code: 0, data: { expired_ids: ids }, msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // ===================== 轮次三：周期排期与节假日顺延 =====================

  // 日期序列展开（alt-ref：SQL 递归 CTE，不用 JS 循环查表）：
  // bases 生成 anchor+k*7 的落点；fix 递归把周末/节假日逐日顺延；
  // 每个 k 取顺延链末端 MAX(d) —— 顺延不改次数由 GROUP BY k 保证。
  async function expandDates(client: pg.PoolClient, anchor: string, occ: number): Promise<string[]> {
    const r = await client.query(
      `WITH RECURSIVE bases AS (
         SELECT k, ($1::date + (k * 7) * interval '1 day')::date AS d
         FROM generate_series(0, $2 - 1) AS k
       ),
       fix AS (
         SELECT k, d FROM bases
         UNION ALL
         SELECT f.k, (f.d + 1)::date
         FROM fix f
         WHERE EXTRACT(DOW FROM f.d) IN (0, 6)
            OR EXISTS (SELECT 1 FROM holidays h WHERE h.day = f.d)
       )
       SELECT MAX(d)::text AS d FROM fix GROUP BY k ORDER BY k`
      ,
      [anchor, occ]
    );
    return r.rows.map((x: { d: string }) => x.d);
  }

  function parseSchedule(body: any) {
    const deviceId = Number(body?.device_id);
    const anchor = String(body?.anchor_date || "");
    const occ = Number(body?.occ_count);
    const dur = Number(body?.duration_min);
    const hm = String(body?.start_hm || "");
    if (!Number.isInteger(deviceId) || !/^\d{4}-\d{2}-\d{2}$/.test(anchor) ||
        !Number.isInteger(occ) || !Number.isInteger(dur) || dur <= 0 || !/^\d{2}:\d{2}$/.test(hm)) {
      return null;
    }
    return { deviceId, anchor, occ, dur, hm };
  }

  // —— 创建排期：单事务批量写入，任一跳冲突整批回滚（s7）——
  // alt-ref 路线：锁 devices 行（与新建预约同一互斥域），日期展开走递归 CTE。
  app.post("/api/schedules", identify, async (req, res) => {
    const who = whoOf(req);
    const p = parseSchedule(req.body);
    if (!p) return res.status(422).json({ code: 422, data: null, msg: "排期参数非法" });
    if (p.occ > 12) return res.status(422).json({ code: 422, data: null, msg: "排期次数上限 12" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const dev = await client.query("SELECT * FROM devices WHERE id = $1 FOR UPDATE", [p.deviceId]);
      if (dev.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "设备不存在" });
      }
      const device = dev.rows[0];
      const status = device.valuable ? "pending_l1" : "approved";
      const dates = await expandDates(client, p.anchor, p.occ);
      const kids: { starts_at: string; ends_at: string }[] = [];
      for (const d of dates) {
        const s = `${d}T${p.hm}:00Z`;
        const e = new Date(Date.parse(s) + p.dur * 60_000).toISOString();
        kids.push({ starts_at: s, ends_at: e });
      }
      // 逐跳查重叠（含本批内自撞）：任一跳冲突 → 整事务回滚，不留半截排期
      for (let i = 0; i < kids.length; i++) {
        const clash = await client.query(
          `SELECT id FROM bookings
           WHERE device_id = $1 AND status IN ('pending_l1','pending_l2','approved','checked_in')
             AND starts_at < $3 AND ends_at > $2
           LIMIT 1`,
          [p.deviceId, kids[i].starts_at, kids[i].ends_at]
        );
        if (clash.rowCount! > 0) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            code: 409,
            data: { conflict: { date: dates[i], booking_id: clash.rows[0].id } },
            msg: `第 ${i + 1} 跳（${dates[i]}）时段冲突，排期整批未创建`
          });
        }
        for (let j = 0; j < i; j++) {
          if (kids[j].starts_at < kids[i].ends_at && kids[j].ends_at > kids[i].starts_at) {
            await client.query("ROLLBACK");
            return res.status(409).json({ code: 409, data: null, msg: "排期内部时段重叠" });
          }
        }
      }
      const s = await client.query(
        `INSERT INTO schedules(device_id, user_id, anchor_date, occ_count, duration_min, start_hm)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [p.deviceId, who.id, p.anchor, p.occ, p.dur, p.hm]
      );
      const sid = s.rows[0].id as number;
      const inserted: { id: number; starts_at: string; ends_at: string; status: string }[] = [];
      for (const k of kids) {
        const cost = Math.round((p.dur / 60) * device.hourly_cost);
        const ins = await client.query(
          `INSERT INTO bookings(device_id, user_id, starts_at, ends_at, status, cost, parent_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           RETURNING id, starts_at, ends_at, status`,
          [p.deviceId, who.id, k.starts_at, k.ends_at, status, cost, sid]
        );
        inserted.push(ins.rows[0]);
      }
      await client.query("COMMIT");
      res.status(201).json({ code: 0, data: { id: sid, anchor_date: p.anchor, occ_count: p.occ, bookings: inserted }, msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // —— 取消排期：规则 + 全部未结束子预约连带取消，已终态的不动 ——
  app.post("/api/schedules/:id/cancel", identify, async (req, res) => {
    const who = whoOf(req);
    const sid = Number(req.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const s = await client.query("SELECT * FROM schedules WHERE id = $1", [sid]);
      if (s.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "排期不存在" });
      }
      if (s.rows[0].user_id !== who.id && who.role !== "admin") {
        await client.query("ROLLBACK");
        return res.status(403).json({ code: 403, data: null, msg: "只能取消自己的排期" });
      }
      const r = await client.query(
        `UPDATE bookings SET status = 'cancelled'
         WHERE parent_id = $1 AND status IN ('pending_l1','pending_l2','approved','checked_in')
         RETURNING id`,
        [sid]
      );
      await client.query("COMMIT");
      res.json({ code: 0, data: { id: sid, cancelled_ids: r.rows.map((x: { id: number }) => x.id) }, msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // —— 改期单条子预约：只动这一条，锁内查冲突（s5）——
  app.patch("/api/bookings/:id/reschedule", identify, async (req, res) => {
    const who = whoOf(req);
    const id = Number(req.params.id);
    const startsAt = String(req.body?.starts_at || "");
    const endsAt = String(req.body?.ends_at || "");
    if (!startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) {
      return res.status(422).json({ code: 422, data: null, msg: "改期参数非法" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const b = await client.query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [id]);
      if (b.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ code: 404, data: null, msg: "预约不存在" });
      }
      if (b.rows[0].user_id !== who.id && who.role !== "admin") {
        await client.query("ROLLBACK");
        return res.status(403).json({ code: 403, data: null, msg: "只能改自己的预约" });
      }
      if (["cancelled", "rejected", "expired"].includes(b.rows[0].status)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ code: 409, data: null, msg: "当前状态不可改期" });
      }
      const deviceId = b.rows[0].device_id;
      // alt-ref：改期同样锁设备行——与新建/排期共享互斥域，不引入第二种锁
      await client.query("SELECT 1 FROM devices WHERE id = $1 FOR UPDATE", [deviceId]);
      const clash = await client.query(
        `SELECT id FROM bookings
         WHERE device_id = $1 AND id <> $4
           AND status IN ('pending_l1','pending_l2','approved','checked_in')
           AND starts_at < $3 AND ends_at > $2
         LIMIT 1`,
        [deviceId, startsAt, endsAt, id]
      );
      if (clash.rowCount! > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({ code: 409, data: { conflict: { booking_id: clash.rows[0].id } }, msg: "改期目标时段冲突" });
      }
      const ins = await client.query(
        `UPDATE bookings SET starts_at = $2, ends_at = $3
         WHERE id = $1
         RETURNING id, device_id, starts_at, ends_at, status, parent_id`,
        [id, startsAt, endsAt]
      );
      await client.query("COMMIT");
      res.json({ code: 0, data: ins.rows[0], msg: "ok" });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // —— 排期日历：按日聚合（含顺延后日期），from/to 为 UTC 日期闭区间 ——
  app.get("/api/schedules/calendar", identify, async (req, res) => {
    const deviceId = Number(req.query.device_id);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    if (!Number.isInteger(deviceId) || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return res.status(422).json({ code: 422, data: null, msg: "日历参数非法" });
    }
    const r = await pool.query(
      `SELECT to_char(starts_at, 'YYYY-MM-DD') AS date, count(*)::int AS count
       FROM bookings
       WHERE device_id = $1 AND parent_id IS NOT NULL
         AND status IN ('pending_l1','pending_l2','approved','checked_in')
         AND starts_at >= $2::date AND starts_at < ($3::date + interval '1 day')
       GROUP BY 1 ORDER BY 1`,
      [deviceId, from, to]
    );
    res.json({ code: 0, data: r.rows, msg: "ok" });
  });

  // —— 按排期导出 CSV：一跳一行，文件名含排期号（s9）——
  app.get("/api/schedules/:id/export", identify, async (req, res) => {
    const who = whoOf(req);
    const sid = Number(req.params.id);
    const s = await pool.query("SELECT * FROM schedules WHERE id = $1", [sid]);
    if (s.rowCount === 0) return res.status(404).json({ code: 404, data: null, msg: "排期不存在" });
    if (s.rows[0].user_id !== who.id && who.role !== "admin") {
      return res.status(403).json({ code: 403, data: null, msg: "只能导出自己的排期" });
    }
    const r = await pool.query(
      `SELECT id, to_char(starts_at,'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS starts_at,
              to_char(ends_at,'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ends_at, status, cost
       FROM bookings WHERE parent_id = $1 ORDER BY starts_at`,
      [sid]
    );
    const lines = ["booking_id,date,starts_at,ends_at,status,cost"];
    for (const row of r.rows) {
      lines.push([row.id, String(row.starts_at).slice(0, 10), row.starts_at, row.ends_at, row.status, row.cost].join(","));
    }
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="schedule-${sid}.csv"`);
    res.send(lines.join("\n") + "\n");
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
