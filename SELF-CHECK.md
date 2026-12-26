# 自查报告（SELF-CHECK，R1 冻结前）

自查时间：2026-12-26（本机）。结论：**判分链与交付物自洽，待主人放行。**

## 1. 测试能拦住缺陷（反向验证）

同一套 verifier 在 `main`（缺陷基线）上跑：**20 红 / 12 绿**，红集
{g4, g8, a2-a8, s1-s9, u1, u3} 与基线五类缺陷 c1-c5 及前端两缺口一一对应、
无游离红例（`evidence/baseline-results.json`）。期望值不是由参考解自证生成的：

- 排期组（s1-s6）期望日期序列由判分器**独立实现**的 expandDates 计算
  （round3.test.ts 内联函数），与 server 实现无关，两边语义一致才算过；
- 冲突组（g1-g4）用两条独立连接真并发（非 mock），g4 的竞态窗口在基线
  server 里以 300ms 延迟写实（注释注明动机），窗口太窄会 flaky，已三连跑稳定红；
- 审批组（a 系列）期望状态机直接对照工单 description 的状态名与转移约束；
- 余额断言直接查 DB（`SELECT credit`），不信 API 回显。

## 2. 数字当场回读

本文件与 TASK/EVIDENCE 里的每个数字都来自当场命令，台账 JSON 均入库：
main `evidence/baseline-results.json`（12/32）、各分支
`evidence/ledger-<branch>.json`（solution-ref 32/32、alt-ref 32/32、
evade-1 31/32 红{g4}、evade-2 31/32 红{a8}、evade-3 31/32 红{s7}）、
main 上补丁通道两份（32/32、32/32）。

## 3. 全新空目录 clone 复验（AC2）

目录 `deliverables/_p18829-clone-check`（`git clone -b main`，非拷贝工作目录）：

- `MANIFEST.sha256` 按入库 blob 生成、排除自引用；全新 clone 上
  `sha256sum -c` 40 个文件全部 OK（`.gitattributes` `* text=auto eol=lf` 生效；
  曾因本机 `core.autocrlf=true` 踩坑，见 p18769 记录）；
- `npm ci` exit 0；
- 种子连跑两次逐字节一致：
  `{"seed":20261225,"groups":6,"devices":60,"users":24,"bookings":902,"holidays":12}`；
- 台账 A（main 本体）：12/32，红集 {g4,g8,a2-a8,s1-s9,u1,u3} 与主工作区完全一致；
- 台账 B（`git apply solution/fix.patch`）：32/32，`git apply -R` exit 0；
- 台账 C（`git apply alt/fix.patch`）：32/32，`git apply -R` exit 0。

## 4. 判分器不可被做题者改动

六分支上 `verifier/`、`migrations/`、`scripts/`、`vitest.config.ts`、`.gitattributes`
共 16 个文件的 `git ls-tree -r <branch> -- <这五项>` 原始输出逐字节一致
（sha256 前缀 `5f365527fa19`），即判分资产跨分支逐字节一致；
两条 fix.patch 只动 `server.ts` 与 `web/src/*`。

## 5. 反规避样本红得精确

- evade-1（有事务无锁，"以为 BEGIN 就够"）→ 恰好红 {g4}；
- evade-2（审批状态机齐全但不写 approvals 审计行）→ 恰好红 {a8}；
- evade-3（排期遇冲突跳过该跳而非整批回滚）→ 恰好红 {s7}；

三个样本各只红其靶例，其余 31 例全绿——判分器既不漏（缺陷必红）也不误伤（正确部分不红）。

## 6. 文案与禁词

逐条核对工单点名文案（状态名 `pending_l1/pending_l2/approved/rejected/cancelled/expired`、
错误码 409/422、`conflict` 字段结构）均按原文渲染；对六分支全库执行工单禁词表扫描
（三类字面不在本文复述，范围覆盖全部 tracked 文件，含文档正文、函数名与测试名），
`git grep` 逐分支实测 0 命中。

## 7. 已知边界（如实声明）

- u1/u3 两个 UI 判分跑在 jsdom + react test-utils，非真实浏览器截图流程；
  交互路径（审批按钮显隐、排期日历渲染）由断言覆盖，页面可见性以 DOM 断言为准。
- g4 的 300ms 窗口是基线缺陷的写实模拟，不是真实消息队列；参考解两种
  （advisory 锁 / 设备行锁 FOR UPDATE）都在窗口存在的前提下全绿。
- 排期子预约"记录 cost 但批量不即时扣费"的口径在 TASK.md 明确写为计费契约，
  s 系列与信用靶（a 系列）互不干扰由判分器分别断言。

## 8. 六分支与补丁通道闭合

`main`（基线）→ `solution-ref`（ advisory 锁路线）→ `alt-ref`（行锁+原子扣费+递归 CTE 路线）
→ `evade-1/2/3`；`solution/fix.patch` 与 `alt/fix.patch` 在 main 工作区
apply→判分→revert 双向可逆。文档五件套与 MANIFEST 已 cherry-pick 至六分支。
