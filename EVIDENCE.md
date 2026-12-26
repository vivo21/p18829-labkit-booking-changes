# EVIDENCE — p18829 labkit 判分证据链

所有数字来自当场执行的 `npx vitest run --reporter=json` 台账（`evidence/*.json`），
环境与命令见 README。原始输出可逐文件复算，不存在转抄数字。

## 1. 环境与版本（判分当场）

- Node 22.x / npm；TypeScript 5.7.2；vitest 2.1.8；Express 5.1.0；pg 8.13.1；
  React 18.3.1（UI 判分 jsdom 25.0.1，根 resolve alias 强制单例）。
- PostgreSQL @ 127.0.0.1:5433（postgres/clawhunt123），判分编排自动建库
  `labkit` + 迁移 + 种子（SEED=20261225，902 条预约 = bk1-bk7 锚点 7 条 + 确定性随机 895 条、
  12 个节假日、60 设备、24 用户）。
- 起服前 harness 显式断言 8141 端口空闲（防孤儿进程假绿）；停服用
  `taskkill /T` 收整个进程树（shell 包装下直接 kill 只杀壳）。

## 2. 判分矩阵（台账 JSON 可回读）

| 分支 | 结果 | 红集（当场从 JSON 提取） |
|---|---|---|
| main（基线） | 12 / 32 | g4, g8, a2-a8, s1-s9, u1, u3（20 例） |
| solution-ref | 32 / 32 | — |
| alt-ref | 32 / 32 | — |
| evade-1 | 31 / 32 | g4 |
| evade-2 | 31 / 32 | a8 |
| evade-3 | 31 / 32 | s7 |
| main + solution/fix.patch | 32 / 32 | — |
| main + alt/fix.patch | 32 / 32 | — |

台账文件：`evidence/baseline-results.json`（main）、各分支
`evidence/ledger-<branch>.json`、main 上
`evidence/ledger-main+fix-patch.json`、`evidence/ledger-main+alt-patch.json`。

## 3. 基线红集归因（每例红得可解释）

- **g4**（并发双约）← c1：先查后插间隔 300ms 无锁。钉桩对照：g1/g2/r2 绿，
  说明单线程冲突语义本来就对，红在互斥缺失。
- **g8**（越权取消）← c2：基线取消不校验归属。g6（自己取消成功）绿作对照。
- **a2-a4, a8**（审批链）← c3：无 approve 路由（404）与 approvals 读写。
  a1（普通设备即批）绿，钉「不得过度改造」。
- **a5**（取消返还）← c4 面：基线不返还额度。
- **a6/a7**（过期扫描）← c4：无 scan 路由。
- **s1-s9**（排期全家）← c5：无 schedules 任何实现。
- **u1/u3**（前端增量）← 基线 App 无审批按钮、无日历；u2/u4 绿钉既有 UI。
- 12 例绿 = g1,g2,g3,g5,g6,g7 + a1 + r1,r2,r3 + u2,u4：全部是「旧行为钉桩」，
  证明基线不是烂尾到无法运行，红集精确对应三轮缺口。

## 4. 反规避样本设计（AC4：不完整实现与规避测试不通过）

每个 evade 分支从 solution-ref 派生，只植入一处「看似合理」的偷懒，
其余 31 例保持绿——证明判分器对这些点是**单点敏感**的：

- evade-1「包了事务就并发安全」：去掉锁。恰好红 g4（300ms 窗口内两事务互不可见）。
- evade-2「状态机对，审计以后补」：不写 approvals。恰好红 a8；
  a2/a3/a4 仍绿，证明功能断言与审计断言是分离的、审计不可被功能绿掩盖。
- evade-3「冲突跳跳过、其余照插」：部分成功语义。恰好红 s7
  （409 与「库内零残留」两个断言都抓它）。

## 5. 不同正确实现均通过（AC4 后半）

solution-ref 与 alt-ref 机制完全不同（advisory 锁 vs 设备行锁；先读后减 vs
原子条件 UPDATE；JS 顺延循环 vs SQL 递归 CTE），判分均 32/32，
证明判分器钉的是**行为语义**而不是某一种实现手法。

## 6. 稳定性

- 判分五文件串行（`fileParallelism:false`）：round2 的 a6→a7 依赖先后，
  且共用一个库一个服务。
- g4 竞态窗口经 25ms→300ms 调参后三连跑稳定（开发期曾 flaky，
  原因是窗口太窄时本地回环把两步压成原子；见 trajectory.md）。
- 种子幂等（TRUNCATE ... RESTART IDENTITY），锚点 bk1-bk7 显式 id，
  与随机段 id 无撞车（bk7 后移修复记录在 trajectory.md）。
