-- 轮次三新增：周期排期规则 + 节假日表
-- 同样在基线存在但服务端不实现；holidays 是顺延算法的数据来源。
CREATE TABLE IF NOT EXISTS schedules (
  id         serial PRIMARY KEY,
  device_id  int NOT NULL REFERENCES devices(id),
  user_id    int NOT NULL REFERENCES users(id),
  anchor_date date NOT NULL,          -- 首个排期日（本地语义日期）
  occ_count  int NOT NULL,            -- 期望总次数（顺延不改次数）
  duration_min int NOT NULL,
  start_hm   text NOT NULL,           -- 'HH:MM' 当日开始时刻
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS holidays (
  day date PRIMARY KEY,
  note text NOT NULL
);
