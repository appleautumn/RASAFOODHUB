-- Expiry 模组：driver 群组回报的过期 / 回收 / 破损，以及 remote drop 的核对。
--
-- 为什么要进 D1：原本 Ella 手动抄进 Google Drive，机器这个维度常常不见，
-- 也没办法核对「Ella remote drop 了几件、Khai 到机器回收了几件」。
-- 现在 driver 群组的讯息由桥接机转进来，记在这里，CRM 的 Expiry 页看得到。
--
-- 只加东西，不动既有的表。

-- 群组进来的每一则原始讯息。留着是为了查帐：一笔过期纪录是哪一则讯息、
-- 谁讲的、系统当时怎么判读的，都要追得回来。
CREATE TABLE IF NOT EXISTS ops_messages (
  id              TEXT PRIMARY KEY,
  -- 平台给的 message id。桥接机重连补送时，同一则不会写成两笔。
  platform_msg_id TEXT NOT NULL UNIQUE,
  group_jid       TEXT NOT NULL,
  -- 群组里是谁讲的（participant JID）与他的 WhatsApp 名字
  sender          TEXT NOT NULL DEFAULT '',
  sender_name     TEXT NOT NULL DEFAULT '',
  from_me         INTEGER NOT NULL DEFAULT 0,
  body            TEXT NOT NULL DEFAULT '',
  has_media       INTEGER NOT NULL DEFAULT 0,
  ts              TEXT NOT NULL,
  --   command   DROP / KUTIP / EXP / ROSAK / ZERO 这类固定格式，不经过 AI
  --   ai        交给模型读（照片、自由文字）
  --   ignored   闲聊、系统自己的回覆
  kind            TEXT NOT NULL DEFAULT 'ignored'
                  CHECK (kind IN ('command', 'ai', 'ignored')),
  --   recorded      全部记好了
  --   needs_review  有几笔要人确认
  --   none          判读完没有任何纪录（不是回报）
  --   failed        模型或桥接出错，这则要人自己看
  outcome         TEXT NOT NULL DEFAULT 'none'
                  CHECK (outcome IN ('recorded', 'needs_review', 'none', 'failed')),
  detail          TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_messages_ts ON ops_messages(ts);
CREATE INDEX IF NOT EXISTS idx_ops_messages_sender_ts ON ops_messages(sender, ts);

-- driver 发的照片。AI 读完的纪录一律「待确认」，Ella 要对照原图按确认，所以照片得留着。
-- WhatsApp 传来的照片多半 100–300 KB；超过 D1 单列上限（约 2 MB）的就不存，纪录照样有，
-- 只是那一笔看不到原图。超过 60 天的照片自动删掉（那时纪录早就确认完了）。
CREATE TABLE IF NOT EXISTS ops_media (
  msg_id      TEXT PRIMARY KEY,        -- ops_messages.id
  mimetype    TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  bytes       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_media_created ON ops_media(created_at);

-- 产品与单位成本。成本只拿来算「这个月过期丢掉多少钱」，
-- 数字以 Rasahub Food Cost 的材料 + 包装为准（不含人工，人工已在固定成本里）。
CREATE TABLE IF NOT EXISTS ops_products (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  -- driver 会怎么写这个产品：一行一个
  aliases     TEXT NOT NULL DEFAULT '',
  unit_cost   REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  shelf_days  INTEGER NOT NULL DEFAULT 0 CHECK (shelf_days >= 0),
  active      INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO ops_products (code, name, aliases, unit_cost, shelf_days, active, updated_at, updated_by) VALUES
  ('SE',  'Egg Mayo Sandwich',       'EM' || char(10) || 'egg mayo' || char(10) || 'sandwich egg mayo',        1.88, 7, 1, '2026-12-21T00:00:00.000Z', 'migration'),
  ('SC',  'Chicken Slice Egg Mayo',  'CS' || char(10) || 'chicken slice' || char(10) || 'chicken sandwich',    2.74, 7, 1, '2026-12-21T00:00:00.000Z', 'migration'),
  ('NGK', 'Nasi Goreng Kampung',     'nasi goreng' || char(10) || 'nasi goreng kampung',                      1.25, 5, 1, '2026-12-21T00:00:00.000Z', 'migration'),
  ('MT',  'Bihun Goreng Tomyam',     'BGT' || char(10) || 'tomyam' || char(10) || 'mihun tomyam' || char(10) || 'bihun tomyam', 2.19, 5, 1, '2026-12-21T00:00:00.000Z', 'migration');

-- 过期 / 回收 / 破损，一列一种产品。
CREATE TABLE IF NOT EXISTS expiry_records (
  id            TEXT PRIMARY KEY,
  -- 哪一则群组讯息产生的。人手动新增的是空字串。
  source_msg_id TEXT NOT NULL DEFAULT '',
  -- 在机器那边发现的日期（马来西亚时间），YYYY-MM-DD
  found_date    TEXT NOT NULL,
  -- 对上的机器（machines.machine_id）。对不上就是空字串，状态一定是 needs_review。
  machine_id    TEXT NOT NULL DEFAULT '',
  -- driver 原本怎么写的，对不上时给人看
  machine_text  TEXT NOT NULL DEFAULT '',
  product_code  TEXT NOT NULL DEFAULT '',
  product_text  TEXT NOT NULL DEFAULT '',
  qty           INTEGER NOT NULL CHECK (qty >= 0),
  -- 包装上的有效日期。读不到就空着 —— 不猜。
  expiry_date   TEXT NOT NULL DEFAULT '',
  --   in_machine   机内过期（还在货道上）
  --   pickup_tray  取货口回收（之前 remote drop 下来的）
  --   damaged      破损
  reason        TEXT NOT NULL CHECK (reason IN ('in_machine', 'pickup_tray', 'damaged')),
  --   confirmed     算数，进报表
  --   needs_review  系统拿不准，要人确认后才算数
  --   void          作废（重复、记错）
  status        TEXT NOT NULL DEFAULT 'confirmed'
                CHECK (status IN ('confirmed', 'needs_review', 'void')),
  -- 系统为什么拿不准，给确认的人看
  review_note   TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_expiry_found ON expiry_records(found_date);
CREATE INDEX IF NOT EXISTS idx_expiry_status ON expiry_records(status);
CREATE INDEX IF NOT EXISTS idx_expiry_match ON expiry_records(machine_id, product_code, found_date);

-- Ella 远端从货道弹出到取货口的数量。核对状态（已核对 / 有差额 / 逾期 / 待回收）
-- 不存 —— 每次读的时候拿 expiry_records 里的「取货口回收」先进先出算出来，
-- 回收纪录改了，核对结果自然跟着对。
CREATE TABLE IF NOT EXISTS remote_drops (
  id             TEXT PRIMARY KEY,
  source_msg_id  TEXT NOT NULL DEFAULT '',
  drop_date      TEXT NOT NULL,
  machine_id     TEXT NOT NULL DEFAULT '',
  machine_text   TEXT NOT NULL DEFAULT '',
  product_code   TEXT NOT NULL DEFAULT '',
  product_text   TEXT NOT NULL DEFAULT '',
  qty            INTEGER NOT NULL CHECK (qty > 0),
  -- Khai 到了机器，取货口是空的（东西被人拿走了），回报过 ZERO
  zero_confirmed INTEGER NOT NULL DEFAULT 0,
  --   open  有效
  --   void  作废
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'void')),
  logged_by      TEXT NOT NULL DEFAULT '',
  note           TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  updated_by     TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_drops_date ON remote_drops(drop_date);
CREATE INDEX IF NOT EXISTS idx_drops_match ON remote_drops(machine_id, product_code, drop_date);

-- 机器整体照片里看到的问题（空货道、卡货、萤幕黑…）。一列一个问题。
-- 发现后系统马上在群组问「是不是没货？」，回覆之前一直是 open；每天早上会提醒还没解决的。
CREATE TABLE IF NOT EXISTS machine_issues (
  id            TEXT PRIMARY KEY,
  -- 给群组里叫的短号码（#12），比 UUID 好打
  no            INTEGER NOT NULL UNIQUE,
  source_msg_id TEXT NOT NULL DEFAULT '',
  found_date    TEXT NOT NULL,
  machine_id    TEXT NOT NULL DEFAULT '',
  machine_text  TEXT NOT NULL DEFAULT '',
  --   empty_slot  货道空了        low_stock  快没了
  --   jammed      卡货 / 掉一半   display    萤幕 / 灯 / 付款机异常
  --   other       其他（脏、标价、门没关好…）
  issue_type    TEXT NOT NULL CHECK (issue_type IN ('empty_slot', 'low_stock', 'jammed', 'display', 'other')),
  -- 货道号码（照片上看得到就照写，看不到写位置，例如「第 3 排左 2」）
  slot          TEXT NOT NULL DEFAULT '',
  -- 这一格原本放什么（看价签或旁边的货猜的，可能是空的）
  product_text  TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  --   open        刚发现，等人回覆
  --   no_stock    确认是没货 —— 要补货 / 要订货
  --   restocked   已补上（结案）
  --   false_alarm 不是问题（结案）
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'no_stock', 'restocked', 'false_alarm')),
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_issues_status ON machine_issues(status, found_date);
CREATE INDEX IF NOT EXISTS idx_issues_machine ON machine_issues(machine_id, status);
