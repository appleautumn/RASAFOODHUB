-- 每日营运（原本的 Rasa Daily Operations Dashboard）搬进 CRM。
-- 只加东西，不动既有的表。
--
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
