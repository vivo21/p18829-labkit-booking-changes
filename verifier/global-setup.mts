// 判分编排：建库（幂等）→ 迁移 → 灌合成数据 → 起基线服务 → 提供就绪标记。
// 判分账自含环境准备：全新 clone 只需 PG 在 5433，run.sh 就能跑。
import { spawnSync } from "node:child_process";
import pg from "pg";
import { PORT, adminConn, startServer, stopServer, waitPort } from "./harness.mts";

function sh(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, {
    cwd: process.cwd(),
    shell: true,
    encoding: "utf8",
    timeout: 180000,
    env: { ...process.env, PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGPASSWORD: "clawhunt123", PGDATABASE: "labkit" }
  });
  if ((r.status ?? -1) !== 0) throw new Error(`${cmd} ${args.join(" ")} 失败：${r.stdout}\n${r.stderr}`);
}

export default async function setup({ provide }: { provide: (key: string, value: unknown) => void }) {
  const admin = adminConn();
  await admin.connect();
  const dbs = await admin.query("SELECT datname FROM pg_database");
  if (!dbs.rows.some((r: { datname: string }) => r.datname === "labkit")) {
    await admin.query("CREATE DATABASE labkit");
  }
  await admin.end();

  sh("node", ["scripts/migrate.js"]);
  sh("node", ["scripts/seed.mjs"]);

  const child = await startServer(PORT);
  if (!(await waitPort(PORT, true, 25000))) throw new Error("基线服务未能启动（端口未监听）");

  provide("ready", { port: PORT, node: process.version });

  return async () => {
    await stopServer(child, PORT);
  };
}
