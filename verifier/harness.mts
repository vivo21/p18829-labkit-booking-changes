// 判分共享工具：起服/停服、端口等待、HTTP 客户端、数据库直读断言。
// 判分账里所有数字都在测试里当场产生；harness 只负责环境与原语。
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import pg from "pg";

export const ROOT = process.cwd();
export const PORT = Number(process.env.VERIFIER_PORT || 8141);
export const BASE = `http://127.0.0.1:${PORT}`;

export const DB = "labkit";
export function adminConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: "postgres", application_name: "verifier-admin"
  });
}
export function dbConn(): pg.Client {
  return new pg.Client({
    host: "127.0.0.1", port: 5433, user: "postgres",
    password: "clawhunt123", database: DB, application_name: "verifier-admin"
  });
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.setTimeout(700);
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
    s.on("timeout", () => { s.destroy(); resolve(false); });
  });
}

export async function waitPort(port: number, up: boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await portOpen(port)) === up) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return (await portOpen(port)) === up;
}

export interface HttpResp {
  status: number;
  body: any;
  text: string;
  headers: Record<string, string>;
}

export async function http(
  method: string,
  path: string,
  opts: { user?: number; body?: unknown } = {}
): Promise<HttpResp> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.user !== undefined) headers["x-user"] = String(opts.user);
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await r.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 响应按原文断言 */ }
  const hdrs: Record<string, string> = {};
  r.headers.forEach((v, k) => { hdrs[k] = v; });
  return { status: r.status, body, text, headers: hdrs };
}

export const get = (p: string, o: any = {}) => http("GET", p, o);
export const post = (p: string, body: unknown, o: any = {}) => http("POST", p, { ...o, body });
export const patch = (p: string, body: unknown, o: any = {}) => http("PATCH", p, { ...o, body });

export async function startServer(port: number): Promise<ChildProcess> {
  // 上一轮若有孤儿进程占着端口，waitPort 会静默“启动成功”，判分打在旧代码上——
  // 那是假绿。启动前显式断言端口空闲。
  if (await portOpen(port)) throw new Error(`端口 ${port} 已被占用：请先清理孤儿服务进程`);
  const child = spawn("npx", ["tsx", "server.ts", `--port=${port}`], {
    cwd: ROOT,
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGPASSWORD: "clawhunt123", PGDATABASE: DB }
  });
  return child;
}

export async function stopServer(child: ChildProcess, port: number): Promise<void> {
  // shell:true 时 child 是 cmd 包装进程，直接 kill 只杀壳不杀 node 孙子。
  // 用 taskkill /T 连进程树一起收，Windows 专用（判分环境固定为 Git Bash + Windows）。
  const { spawnSync } = await import("node:child_process");
  if (typeof child.pid === "number") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  await waitPort(port, false, 8000);
}

// 判分锚点（与 seed.mjs 对齐）：
//   bk1 设备1 2026-12-28 10:00–12:00 approved（g1 冲突靶）
//   bk2 设备1 同日 14:00–16:00 approved（g2 相接靶的另一半）
//   bk3 设备2 12-29 09:00–11:00 属用户3（g8 越权取消靶；r3 分页锚）
//   bk4 设备15(贵重) pending_l1；bk5 pending_l2 —— 两级审批链靶
//   bk6 设备3 12-10 08:00–10:00 approved 无签到 —— a6 过期扫描靶
//   设备10 12-30 08:00–10:00 留空 —— g4 并发双约窗口
//   用户20 余额 50（信用靶）；用户21 管理员；用户2-4 成员
export const DEV1 = 1;
export const DEV2 = 2;
export const DEV3 = 3;
export const DEV10 = 10;
export const DEV15 = 15;
export const USER1 = 1;
export const USER2 = 2;
export const USER3 = 3;
export const USER4 = 4;
export const USER20 = 20;
export const ADMIN21 = 21;
export const BK1 = 1;
export const BK3 = 3;
export const BK4 = 4;
export const BK5 = 5;
export const BK6 = 6;
