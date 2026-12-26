# labkit 设备预约系统：三轮需求变更（React + Node · 专家）

## 背景

labkit 是一个实验室设备预约平台：Express 5 + TypeScript 后端、PostgreSQL 数据层、
React 18 前端。平台**只实现到轮次零 + 轮次一大部分**，现在要把三轮已确认的
需求变更完整落地，同时**不得破坏既有行为**（判分器含回归钉桩）。

本题包考察的是「需求变更下的持续开发」：在带缺陷的既有代码上，按三轮变更
逐轮补齐功能，并修掉变更暴露出的并发/归属/计费缺陷。

## 分支与交付形态

- `main`：初始 workspace（带缺陷的服务端与前端）＋判分器 `verifier/`。
  判分基线：32 例中 20 红 / 13+... 见 `evidence/baseline-results.json`
  （实际 20 红 / 12 绿，红集见 EVIDENCE.md 的归因表）。
- 你需要在 `main` 基础上完成全部三轮变更（参考解见 `solution-ref`，
  第二正确实现见 `alt-ref`，两者判分均 32/32）。
- `evade-1/2/3` 是「半吊子修复」样本，用于验证判分器能抓住规避：
  各自恰好红 {g4} / {a8} / {s7}。

## 既有行为（轮次零 + 轮次一已交付，必须保持）

- `GET /api/healthz`：健康检查。
- `GET /api/groups`、`GET /api/devices?group_id=`：设备分组与按组过滤。
- `GET /api/bookings?device_id=&group_id=&date=&page=&page_size=`：列表过滤分页，
  返回 `{ items, total, page, page_size }`，`total` 为过滤条件下的总数。
- `GET /api/stats/bookings`：每组生效预约数（status ∈ approved/checked_in）。
- `POST /api/bookings`：按小时预约，重叠拒单 409（响应含冲突起止），
  首尾相接可约，余额不足 422。
- 所有接口要求 `X-User` 头，缺失/用户不存在一律 401。
- 前端：预约列表 + 状态徽标 + 取消按钮 + 冲突横幅（展示冲突时段起止）。

## 三轮变更需求

### 轮次一补全：并发互斥与取消归属

1. **并发互斥**：同一设备同一时段并发两笔预约，有且只有一笔成功，
   另一笔 409；数据库中该窗口内生效预约恰好 1 条。
   （基线缺陷 c1：「先查后插」之间有约 300ms 的消息队列模拟间隔，无任何锁/约束。）
2. **取消归属**：`POST /api/bookings/:id/cancel` 只能取消自己的预约；
   取消他人预约返回 403 且原预约状态不变。管理员可取消任意预约。

### 轮次二：两级审批与超时释放

3. 设备表已有 `valuable` 列（每组的 5 号设备为贵重）。贵重设备预约**不得即时生效**：
   下单落 `pending_l1` → `POST /api/bookings/:id/approve {level:1,decision:"approved"}`
   后落 `pending_l2` → level 2 通过后 `approved`。
4. `decision:"rejected"` 即终态 `rejected`；终态预约再审批一律 409。
   审批只允许 admin 角色（member 403）。状态与 level 不匹配（如对 pending_l2
   做 level 1 审批）返回 409。
5. 每次审批写入 `approvals` 表（booking_id/level/actor_id/decision/created_at）；
   `GET /api/bookings/:id/approvals` 返回历史，按时间倒序。
6. 取消需返还下单时扣掉的额度（`users.credit`）；驳回同样返还。
7. `POST /api/scan/expiration`（仅 admin）：把「开始时间已过去 30 分钟仍未签到」
   的 approved 预约置 `expired` 并返还额度，响应含 `expired_ids` 数组。
   释放出的时段他人可再预约。
8. 前端：管理员视角对 pending_l1/pending_l2 预约显示审批按钮
   （`data-testid="approve-btn"`），成员视角不可见。

### 轮次三：周期排期与节假日顺延

9. `POST /api/schedules {device_id, anchor_date(YYYY-MM-DD), occ_count, duration_min, start_hm(HH:MM)}`：
   从 anchor_date 起**每 7 天一条**；某跳落在周末或 `holidays` 表日期上则
   **顺延到下一个工作日**，总次数不变。occ_count>12 → 422。
   贵重设备的排期子预约同样落 pending_l1。
10. 排期创建是**单事务**：任何一跳与既有生效预约（pending_l1/pending_l2/
    approved/checked_in）冲突 → 409，且该排期与其全部子预约都不得落库
    （不许「跳过冲突跳、其余照插」的部分成功语义）。
11. 子预约 `parent_id` 指向所属排期行（`schedules` 表）。
    `POST /api/schedules/:id/cancel` 连带取消全部未结束子预约。
12. `PATCH /api/bookings/:id/reschedule {starts_at, ends_at}` 只改该条
    （含排期子预约），其余子预约不受影响；目标时段冲突 409。
13. `GET /api/schedules/calendar?device_id=&from=&to=` 按日聚合排期子预约
    （count 为当日条数），日期是**顺延后**的实际日期。
14. `GET /api/schedules/:id/export` 返回 `text/csv`，
    `Content-Disposition` 文件名含 `schedule-<id>`，行数 = 表头 + occ_count。
15. 前端：排期日历渲染（每格 `data-testid="cal-cell-<YYYY-MM-DD>"`），
    点击选中后出现 `data-testid="cal-selected"` 显示所选日期。

## 数据结构（六分支逐字节一致，改动 schema 不视为解题）

见 `migrations/`：groups / devices（valuable）/ users（credit, role）/
bookings（status 七态 CHECK、parent_id、checked_in_at）/ approvals /
schedules / holidays。

## 计费与状态口径（判分契约）

- 占用时段的状态集：pending_l1, pending_l2, approved, checked_in（冲突判定按此集）。
- 终态：rejected, cancelled, expired。
- 单笔预约：下单即扣 `cost = 小时数 × hourly_cost`；取消/驳回/过期返还。
- 排期批量子预约：记录 cost 但批量下发不落扣（不计入 credit 守恒断言的
  仅限 parent_id 非空行）。
- 日期语义全部按 UTC。

## 验收标准（与工单一致）

1. 一道完整的「React + Node·需求变更」题：任务说明、初始 workspace、
   参考解、verifier 齐全。
2. 环境能独立启动并稳定复现（见 README 快速跑通）。
3. verifier 覆盖功能与回归，含正确性检查。
4. 不完整实现与规避测试不通过（evade-1/2/3 恰好红对应单例）；
   不同正确实现均通过（solution-ref 与 alt-ref 均 32/32）。
5. 附来源与授权说明（SOURCES.md）。
