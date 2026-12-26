# labkit 题包（p18829）

实验室设备预约系统的三轮需求变更题（React + Node · 专家）。
题面见 `TASK.md`，证据链见 `EVIDENCE.md`。

## 快速跑通

```bash
# 前置：PostgreSQL @ 127.0.0.1:5433（postgres/clawhunt123）
npm install
bash verifier/run.sh          # 32 例判分，全自动建库/迁移/种子/起服/停服
```

判分编排（`verifier/global-setup.mts`）幂等：建库 → 迁移 → 种子（SEED=20261225）
→ 起服务（端口 8141，启动前断言端口空闲）→ 五文件串行判分 → 进程树停服。

## 分支导览

- `main`：初始 workspace（服务端缺陷 c1-c5、前端缺 u1/u3 增量）＋判分器。
  判分 20 红 / 12 绿，红集与归因见 EVIDENCE.md。
- `solution-ref`：参考解（pg_advisory_xact_lock + 完整状态机 + JS 顺延）。32/32。
- `alt-ref`：第二正确实现（设备行 FOR UPDATE + 原子条件扣费 + 递归 CTE 排期）。32/32。
- `evade-1/2/3`：半吊子修复样本，分别恰好红 {g4} / {a8} / {s7}。

`main` 分支带 `solution/fix.patch` 与 `alt/fix.patch`，`git apply` 后判分均 32/32。

## 目录

```
server.ts            Express 5 + TS 单文件服务（缺陷与修复都在此文件）
migrations/          001_core / 002_approvals / 003_schedule（六分支逐字节一致）
scripts/migrate.js   建库+迁移
scripts/seed.mjs     合成种子（SEED=20261225，幂等，锚点 bk1-bk7）
scripts/seedgen.mjs  种子生成器辅助
web/                 React 18 前端（列表/取消/冲突横幅；solution 侧 +审批/日历）
verifier/            32 例判分器（round1/2/3 + regression + ui + harness + run.sh）
evidence/            各分支与补丁通道判分台账 JSON
solution/ alt/       补丁通道（main 分支）
TASK.md README.md EVIDENCE.md SOURCES.md SELF-CHECK.md trajectory.md
```

## 判分构成（32 例）

| 文件 | 例数 | 覆盖 |
|---|---|---|
| round1.test.ts | 8 | g1-g8 冲突/并发/归属（g4=c1 靶、g8=c2 靶） |
| round2.test.ts | 8 | a1-a8 两级审批/返还/过期扫描（c3/c4 靶） |
| round3.test.ts | 9 | s1-s9 周期排期/顺延/整批回滚/日历/CSV（c5 靶） |
| regression.test.ts | 3 | r1-r3 旧行为钉桩（基线应绿） |
| ui.test.ts | 4 | u1/u3 前端增量靶；u2/u4 钉既有 UI 行为 |
