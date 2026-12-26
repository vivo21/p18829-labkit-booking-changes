-- labkit 核心表（轮次零：设备分组 + 按小时预约）
-- 结构在全部六个分支逐字节一致：基线的「缺功能」体现在服务端不实现，
-- 而不是缺表缺列——否则做题者改迁移就能凑绿。
CREATE TABLE IF NOT EXISTS groups (
  id   int PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id          int PRIMARY KEY,
  group_id    int NOT NULL REFERENCES groups(id),
  name        text NOT NULL,
  capacity    int  NOT NULL DEFAULT 1,
  hourly_cost int  NOT NULL,
  valuable    boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS users (
  id     int PRIMARY KEY,
  name   text NOT NULL,
  role   text NOT NULL CHECK (role IN ('member', 'admin')),
  credit int  NOT NULL DEFAULT 500
);

CREATE TABLE IF NOT EXISTS bookings (
  id           serial PRIMARY KEY,
  device_id    int NOT NULL REFERENCES devices(id),
  user_id      int NOT NULL REFERENCES users(id),
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  status       text NOT NULL CHECK (status IN
                 ('pending_l1','pending_l2','approved','rejected','cancelled','expired','checked_in')),
  cost         int NOT NULL,
  checked_in_at timestamptz,
  parent_id    int REFERENCES bookings(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bookings_device_time ON bookings (device_id, starts_at);
