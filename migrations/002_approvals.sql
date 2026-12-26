-- 轮次一/二新增：审批历史（两级审批的审计轨迹）
-- 表在基线就存在（迁移在所有分支一致），基线服务端不读写它——
-- 「缺功能」在服务层，不在 schema，防止改迁移凑绿。
CREATE TABLE IF NOT EXISTS approvals (
  id         serial PRIMARY KEY,
  booking_id int NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  level      int NOT NULL CHECK (level IN (1, 2)),
  actor_id   int NOT NULL REFERENCES users(id),
  decision   text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_approvals_booking ON approvals (booking_id, level);
