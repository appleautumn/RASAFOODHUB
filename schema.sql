-- Rasa CRM 资料库结构。
--
-- 原本 CRM 的资料整包塞在 app_state 一个栏位里（key-value blob）。那个形状有两个问题：
--   1. 整包读→改→整包写 = 最后写入者全覆盖。两个人同时开着系统改不同顾客，
--      后存的会把前一个的改动整个盖掉，而且不会报错。
--   2. 筛选、排序、背景排程、群发名单全都查不了，只能整包捞到前端算。
-- 这个档案把它拆成正常的关联式资料表。app_state 的迁移见 scripts/import-data.mjs。
--
--   npm run db:init          # 线上
--   npm run db:init:local    # 本机

/* ------------------------------- users ------------------------------- */

-- 两层授权的第二层。
-- Cloudflare Access 决定「能不能进门」；这张表决定「进来算不算数、能做什么」。
-- 通过 Access 但不在这张表里、或 is_active = 0 的人，worker 一样挡下来。
CREATE TABLE IF NOT EXISTS users (
  email      TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  role       TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff')),
  -- 停权开关。设 0 之后就算 Access 放他进门，worker 一样挡下来。
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- email 一律存小写，worker 查询前也会转小写，两边才对得上
  CHECK (email = lower(email))
);

/* ----------------------------- customers ----------------------------- */

CREATE TABLE IF NOT EXISTS customers (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',

  -- phone 是正规化后的号码（只有数字、含国码、没有开头 0），所有比对与找重复都用它。
  -- phone_raw 是员工实际输入的字串，原样存着 —— 画面上显示的是这个，
  -- 正规化不会改变使用者看到的东西。
  phone         TEXT NOT NULL DEFAULT '',
  phone_raw     TEXT NOT NULL DEFAULT '',
  platform      TEXT NOT NULL DEFAULT 'whatsapp',

  stage         TEXT NOT NULL DEFAULT 'new',
  priority      TEXT NOT NULL DEFAULT 'medium',
  language      TEXT NOT NULL DEFAULT '',
  contact_type  TEXT NOT NULL DEFAULT 'customer',

  location_name TEXT NOT NULL DEFAULT '',
  machine_id    TEXT NOT NULL DEFAULT '',
  item_no       TEXT NOT NULL DEFAULT '',
  receipt_date  TEXT NOT NULL DEFAULT '',
  receipt_time  TEXT NOT NULL DEFAULT '',
  receipt_amount TEXT NOT NULL DEFAULT '',
  payment_type  TEXT NOT NULL DEFAULT '',
  machine_status TEXT NOT NULL DEFAULT 'unknown',
  finexus_status TEXT NOT NULL DEFAULT 'unknown',

  notes            TEXT NOT NULL DEFAULT '',
  broadcast_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (broadcast_opt_in IN (0, 1)),
  needs_reply      INTEGER NOT NULL DEFAULT 0 CHECK (needs_reply IN (0, 1)),
  next_follow_up_date TEXT NOT NULL DEFAULT '',
  follow_up_count  INTEGER NOT NULL DEFAULT 0,

  -- 时间戳一律可以是 NULL。「不知道」跟「现在」是两件事 ——
  -- 缺时间戳的资料如果填成现在，那批资料会被当成今天的活动，
  -- 之后所有依赖时间的分类逻辑都会歪掉。
  created_at    TEXT,
  updated_at    TEXT NOT NULL,
  last_interaction_at TEXT,
  last_message_at     TEXT,
  last_customer_message_at TEXT,

  -- 软合并指标。跨平台重复顾客合并后指向主记录，资料不删除。
  merged_into   TEXT REFERENCES customers(id) ON DELETE SET NULL,

  updated_by    TEXT NOT NULL DEFAULT ''
);

-- 电话：找重复、跨平台合并、Inbox 搜寻
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
-- 阶段：Dashboard 每阶段人数、Pipeline 筛选
CREATE INDEX IF NOT EXISTS idx_customers_stage ON customers(stage);
-- 最后讯息时间：「最久未处理」排序、长期无回应扫描
CREATE INDEX IF NOT EXISTS idx_customers_last_message_at ON customers(last_message_at);
-- 列表预设排序的键
CREATE INDEX IF NOT EXISTS idx_customers_updated_at ON customers(updated_at);
-- 待回覆队列
CREATE INDEX IF NOT EXISTS idx_customers_needs_reply ON customers(needs_reply);
-- 跟进到期扫描
CREATE INDEX IF NOT EXISTS idx_customers_next_follow_up ON customers(next_follow_up_date);
-- 合并后的记录预设不出现在列表里
CREATE INDEX IF NOT EXISTS idx_customers_merged_into ON customers(merged_into);

/* --------------------------- customer_tags --------------------------- */

-- 标签拆成一张关联表，不是塞成 JSON 阵列。
-- 「排除某标签 × 某阶段 × 排序」这种名单条件要能进 WHERE，塞 JSON 就只能捞回来过滤。
CREATE TABLE IF NOT EXISTS customer_tags (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  tag         TEXT NOT NULL,
  PRIMARY KEY (customer_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_customer_tags_tag ON customer_tags(tag);

/* ------------------------------ messages ----------------------------- */

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  direction   TEXT NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  platform    TEXT NOT NULL DEFAULT 'whatsapp',
  body        TEXT NOT NULL DEFAULT '',
  -- 平台给的原始 message id。桥接机重连补送积压讯息时，
  -- INSERT OR IGNORE 配这个唯一键就不会写成两笔。
  platform_msg_id TEXT UNIQUE,
  author      TEXT NOT NULL DEFAULT '',
  ts          TEXT,
  -- 同一毫秒内写进来的多则讯息，用这个决定先后，让排序结果稳定
  seq         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_messages_customer_ts ON messages(customer_id, ts);
CREATE INDEX IF NOT EXISTS idx_messages_platform_msg_id ON messages(platform_msg_id);

/* ------------------------------- notes ------------------------------- */

-- 顾客时间轴上不是讯息的那些事件：内部备注、阶段变更、系统动作、群发纪录。
CREATE TABLE IF NOT EXISTS notes (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  author      TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'note',
  ts          TEXT,
  seq         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_notes_customer_ts ON notes(customer_id, ts);

/* ------------------------------ orders ------------------------------- */

CREATE TABLE IF NOT EXISTS orders (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount      REAL NOT NULL DEFAULT 0,
  currency    TEXT NOT NULL DEFAULT 'MYR',
  status      TEXT NOT NULL DEFAULT 'pending',
  reference   TEXT NOT NULL DEFAULT '',
  ts          TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_customer_ts ON orders(customer_id, ts);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

/* ------------------------------- tasks ------------------------------- */

CREATE TABLE IF NOT EXISTS tasks (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type        TEXT NOT NULL DEFAULT 'follow_up',
  title       TEXT NOT NULL DEFAULT '',
  due_at      TEXT,
  done        INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  done_at     TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_customer ON tasks(customer_id);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(done, due_at);

/* ----------------------------- activities ---------------------------- */

-- 「团队活动」页的资料来源。
-- 这张也必须是真的表：留在 blob 里的话，两个人同时操作，
-- 各自的操作纪录会互相覆盖 —— 那正是这次要修掉的问题。
CREATE TABLE IF NOT EXISTS activities (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  actor       TEXT NOT NULL DEFAULT '',
  actor_email TEXT NOT NULL DEFAULT '',
  role        TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL DEFAULT '',
  target      TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  -- 同一毫秒内写进来的多笔纪录用这个决定先后。
  -- 「团队活动」页是照阵列顺序直接画的，没有 seq 的话同秒的几列每次载入都会换位置。
  seq         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_activities_at ON activities(at);

/* ------------------------------ settings ----------------------------- */

-- 系统设定与开关。这张维持 key-value —— 设定本来就是这个形状。
-- 但拆成多个 key（apps.ai / apps.automation / apps.campaigns），
-- 让改 AI 知识库的人跟改群发名单的人不会互相覆盖。
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);

-- 机器清单。
--
-- 为什么要这张表：顾客的 Location 与 Machine ID 一直是自由文字，
-- 打错的机号会一路带到 FINEXUS 核实才被发现。有了清单，顾客讲的地方
-- 可以对回一台真实存在的机器，机号不用他们打。
--
-- 目前是一个点位一台机，所以 machine_id 唯一。之后同一个点位放两台时，
-- 这个唯一键还是对的（机号本来就不该重复），location_name 会有两列。

CREATE TABLE IF NOT EXISTS machines (
  id            TEXT PRIMARY KEY,

  -- 机器萤幕左边显示的那串。顾客照着念的就是它。
  machine_id    TEXT NOT NULL UNIQUE,
  -- 点位全名，顾客与员工看到的都是这个
  location_name TEXT NOT NULL,

  -- 顾客不会讲全名。「selayang」「selayang hospital」「医院那台」都要对得上，
  -- 所以这里放用换行分隔的别名，比对时一起看。
  aliases       TEXT NOT NULL DEFAULT '',

  -- 分区，之后要按区看报表用得到。现在可以留空。
  area          TEXT NOT NULL DEFAULT '',

  --   active     正常营运
  --   paused     暂停（维修中、场地关闭）
  --   retired    已撤机 —— 留着不删，旧个案还指着它
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'paused', 'retired')),

  notes         TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL DEFAULT ''
);

-- 顾客讲了地方要找回机器：比对时整张捞出来做正规化比对（35 列，很小），
-- 这个索引是给「按点位排序的清单页」用的
CREATE INDEX IF NOT EXISTS idx_machines_location ON machines(location_name);
CREATE INDEX IF NOT EXISTS idx_machines_status ON machines(status);

-- ============================================================
-- Expiry 模组（migrations/0006_expiry.sql）
-- ============================================================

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

-- ───────────── 每日营运（migrations/0007）─────────────
-- ops_docs：一列一份小文件（一天的销售、一次到访、一笔报告…）。
-- 用文件而不是每种一张表，是因为这些栏位是营运那边边用边加的；
-- 但**一份一列**，改 A 机的人不会盖掉改 B 机的人。
CREATE TABLE IF NOT EXISTS ops_docs (
  --   dataset   汇入的整份清单（机器、driver 班表、过期总数…），只有 admin 能汇入
  --   sales     一天一份 TCN + Vendsys 销售，只有 admin 能看、能汇入
  --   log / visits / inbox / expired / resched / expitems   员工在页面上记的
  coll        TEXT NOT NULL,
  id          TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (coll, id)
);

-- 补完货拍的机器照片。前端先缩到 1600px 才上传；超过 D1 单列上限的不收。
CREATE TABLE IF NOT EXISTS ops_photos (
  id          TEXT PRIMARY KEY,
  mimetype    TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL DEFAULT ''
);
