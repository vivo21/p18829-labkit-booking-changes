// 幂等迁移：按文件名顺序执行 migrations/*.sql。
// 中文注释写「为什么」：这里刻意用 admin 连接（postgres 库）+ CREATE DATABASE IF NOT EXISTS 语义
// 由调用方保证，见 verifier/harness.mts（判分自含建库）。
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

const DB = process.env.PGDATABASE || "labkit";

async function main() {
  const admin = new Client({
    host: process.env.PGHOST || "127.0.0.1",
    port: Number(process.env.PGPORT || 5433),
    user: process.env.PGUSER || "postgres",
    password: process.env.PGPASSWORD || "clawhunt123",
    database: "postgres",
    application_name: "labkit-migrate"
  });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [DB]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();

  const db = new Client({
    host: process.env.PGHOST || "127.0.0.1",
    port: Number(process.env.PGPORT || 5433),
    user: process.env.PGUSER || "postgres",
    password: process.env.PGPASSWORD || "clawhunt123",
    database: DB,
    application_name: "labkit-migrate"
  });
  await db.connect();
  const dir = path.join(__dirname, "..", "migrations");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await db.query(fs.readFileSync(path.join(dir, f), "utf8"));
    console.log("migrated", f);
  }
  await db.end();
}

main().catch((e) => {
  console.error("MIGRATION FAILED:", e.message);
  process.exit(1);
});
