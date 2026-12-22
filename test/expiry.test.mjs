/**
 * Expiry 模组：driver 群组回报 → 过期纪录、remote drop 核对。
 *
 * 这些数字要拿来对帐（Ella 弹了几个、Khai 收回几个、丢掉多少钱），
 * 所以测试的重点是「不会默默记错」：
 *   - 固定格式的指令一个字都不能读歪
 *   - 机器或产品对不上清单，一律是「待确认」，不进报表
 *   - 群组讯息绝对不会变成一位顾客
 */

import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { handleApi } from "../src/api.js";
import { createTestDb, testEnv } from "./helpers/d1.mjs";
import {
  parseCommandLine,
  parseShortDate,
  matchOpsMachine,
  matchProduct,
  verifyDrops,
  ingestOpsMessage,
  normalizeReport,
  readReport,
  buildReport,
  listProducts,
  localDate,
  BOT_PREFIX,
} from "../src/expiry.js";

globalThis.__ALLOW_DEV_IDENTITY__ = false;

const GROUP = "120363012345678901@g.us";
const SECRET = "bridge-secret-for-tests";
const KHAI = "60111222333@s.whatsapp.net";

const PRODUCTS = [
  { code: "SE", name: "Egg Mayo Sandwich", aliases: "EM\negg mayo", unitCost: 1.88, active: true },
  { code: "SC", name: "Chicken Slice Egg Mayo", aliases: "CS\nchicken slice", unitCost: 2.74, active: true },
  { code: "NGK", name: "Nasi Goreng Kampung", aliases: "nasi goreng", unitCost: 1.25, active: true },
  { code: "MT", name: "Bihun Goreng Tomyam", aliases: "BGT\ntomyam", unitCost: 2.19, active: true },
];

const M = (machineId, locationName, aliases = "") => ({ id: `m-${machineId}`, machineId, locationName, aliases, status: "active" });
const FLEET = [
  M("KLIAA", "KLIA A", "klia a"),
  M("KLIAB", "KLIA B"),
  M("SCA", "SC A", "standard chartered a"),
  M("SCC", "Standard Chartered C", "sc c"),
  M("TKL", "Transit KL", "tkl"),
];

function setup(envOver = {}) {
  const db = createTestDb();
  const now = "2026-12-01T00:00:00.000Z";
  for (const m of FLEET) {
    db._exec(
      `INSERT INTO machines (id, machine_id, location_name, aliases, status, created_at, updated_at)
       VALUES ('${m.id}', '${m.machineId}', '${m.locationName}', '${m.aliases}', 'active', '${now}', '${now}')`
    );
  }
  const env = testEnv(db, { WA_BRIDGE_SECRET: SECRET, WA_OPS_GROUPS: GROUP, ...envOver });
  return { db, env };
}

// 2026-12-21 10:00 马来西亚时间
const TS = Date.parse("2026-12-21T02:00:00Z") / 1000;
const gmsg = (over = {}) => ({
  id: `G-${Math.random().toString(36).slice(2)}`,
  from: GROUP,
  group: true,
  participant: KHAI,
  fromMe: false,
  text: "",
  timestamp: TS,
  pushName: "Khai",
  ...over,
});

/** 记下要送进群组的回覆，不真的打桥接机 */
const spySend = () => {
  const sent = [];
  return { sent, send: async (_env, m) => { sent.push(m); return { ok: true }; } };
};

/* ============================ 日期 ============================ */

test("DD/MM 的有效日期：年份取离发现日最近的那一年", () => {
  assert.equal(parseShortDate("12/12", "2026-12-21"), "2026-12-12");
  // 12 月底看到 02/01 是明年
  assert.equal(parseShortDate("02/01", "2026-12-28"), "2027-01-02");
  // 1 月初看到 28/12 是去年
  assert.equal(parseShortDate("28/12", "2027-01-03"), "2026-12-28");
  assert.equal(parseShortDate("05/01/27", "2026-12-28"), "2027-01-05");
});

test("不存在的日期不会被进位成别的日期", () => {
  assert.equal(parseShortDate("30/02", "2026-12-21"), "");
  assert.equal(parseShortDate("13/13", "2026-12-21"), "");
  assert.equal(parseShortDate("abc", "2026-12-21"), "");
});

test("日期以马来西亚当地为准：UTC 晚上 5 点已经是隔天", () => {
  assert.equal(localDate("2026-12-21T16:30:00.000Z"), "2026-12-22");
  assert.equal(localDate("2026-12-21T15:59:00.000Z"), "2026-12-21");
});

/* ============================ 指令 ============================ */

test("DROP KLIA A SE 3：机器名字中间有空白也拆得对", () => {
  const r = parseCommandLine("DROP KLIA A SE 3", PRODUCTS);
  assert.equal(r.ok, true);
  assert.equal(r.action, "drop");
  assert.equal(r.machineText, "KLIA A");
  assert.deepEqual(r.items.map((i) => [i.product.code, i.qty]), [["SE", 3]]);
});

test("一行好几个产品", () => {
  const r = parseCommandLine("drop klia a se 3 sc 2 ngk 1", PRODUCTS);
  assert.deepEqual(r.items.map((i) => [i.product.code, i.qty]), [["SE", 3], ["SC", 2], ["NGK", 1]]);
  assert.equal(r.machineText, "klia a");
});

test("机器名字跟产品代码撞名（SC A 这台机 vs SC 这个产品）", () => {
  const r = parseCommandLine("DROP SC A SC 2", PRODUCTS);
  assert.equal(r.machineText, "SC A");
  assert.deepEqual(r.items.map((i) => [i.product.code, i.qty]), [["SC", 2]]);
});

test("产品与数量黏在一起也认得：SE3、SEx3", () => {
  assert.deepEqual(parseCommandLine("DROP TKL SE3", PRODUCTS).items.map((i) => i.qty), [3]);
  assert.deepEqual(parseCommandLine("DROP TKL SEx3", PRODUCTS).items.map((i) => i.qty), [3]);
});

test("别名与多字产品名：egg mayo、BGT", () => {
  assert.equal(parseCommandLine("EXP TKL egg mayo 2", PRODUCTS).items[0].product.code, "SE");
  assert.equal(parseCommandLine("EXP TKL BGT 1", PRODUCTS).items[0].product.code, "MT");
});

test("EXP 后面带有效日期", () => {
  const r = parseCommandLine("EXP KLIA A NGK 2 12/12", PRODUCTS);
  assert.equal(r.action, "in_machine");
  assert.equal(r.expiryToken, "12/12");
  assert.deepEqual(r.items.map((i) => [i.product.code, i.qty]), [["NGK", 2]]);
});

test("KUTIP / ROSAK / ZERO 各自对应", () => {
  assert.equal(parseCommandLine("KUTIP KLIA A SE 3", PRODUCTS).action, "pickup_tray");
  assert.equal(parseCommandLine("ROSAK KLIA A SC 1", PRODUCTS).action, "damaged");
  const z = parseCommandLine("ZERO KLIA A SE", PRODUCTS);
  assert.equal(z.action, "zero");
  assert.equal(z.machineText, "KLIA A");
});

test("不是指令就回 null；是指令但看不懂就讲看不懂", () => {
  assert.equal(parseCommandLine("ok boss", PRODUCTS), null);
  assert.equal(parseCommandLine("dah sampai KLIA", PRODUCTS), null);
  assert.equal(parseCommandLine("DROP KLIA A 3", PRODUCTS).ok, false, "少了产品");
  assert.equal(parseCommandLine("DROP SE 3", PRODUCTS).ok, false, "少了机器");
  assert.equal(parseCommandLine("DROP KLIA A XYZ 3", PRODUCTS).ok, false, "产品不在清单");
});

/* ============================ 对清单 ============================ */

test("KLIA A 跟 KLIA B 分得出来（单一字母不会被当成无意义的字丢掉）", () => {
  assert.equal(matchOpsMachine("KLIA A", FLEET).machine.machineId, "KLIAA");
  assert.equal(matchOpsMachine("klia b", FLEET).machine.machineId, "KLIAB");
  assert.equal(matchOpsMachine("KLIA", FLEET).machine, null, "只讲 KLIA 要问是哪一台");
  assert.equal(matchOpsMachine("sc c", FLEET).machine.machineId, "SCC", "别名");
  assert.equal(matchOpsMachine("Mars", FLEET).machine, null);
});

test("产品只收完全相同的代码或别名，不猜", () => {
  assert.equal(matchProduct("se", PRODUCTS).code, "SE");
  assert.equal(matchProduct("Chicken Slice", PRODUCTS).code, "SC");
  assert.equal(matchProduct("sandwich", PRODUCTS), null);
});

/* ============================ remote drop 核对 ============================ */

const drop = (over) => ({ id: over.id, dropDate: "2026-12-10", machineId: "KLIAA", productCode: "SE", qty: 3, zeroConfirmed: false, status: "open", createdAt: over.id, ...over });
const col = (over) => ({ reason: "pickup_tray", status: "confirmed", machineId: "KLIAA", productCode: "SE", foundDate: "2026-12-14", qty: 3, ...over });

test("回收数量够 = 已核对；不够 = 有差额，差几个讲清楚", () => {
  const [a] = verifyDrops([drop({ id: "d1" })], [col({})], "2026-12-15");
  assert.equal(a.check, "verified");
  const [b] = verifyDrops([drop({ id: "d1" })], [col({ qty: 1 })], "2026-12-15");
  assert.equal(b.check, "short");
  assert.equal(b.taken, 2);
});

test("先进先出：早的 drop 先抵", () => {
  const out = verifyDrops(
    [drop({ id: "d2", dropDate: "2026-12-12", qty: 2 }), drop({ id: "d1", dropDate: "2026-12-10", qty: 2 })],
    [col({ qty: 3 })],
    "2026-12-15"
  );
  const byId = Object.fromEntries(out.map((d) => [d.id, d]));
  assert.equal(byId.d1.check, "verified");
  assert.equal(byId.d2.got, 1);
  assert.equal(byId.d2.check, "short");
});

test("drop 当天之前的回收不算；待确认的回收也不算", () => {
  const [a] = verifyDrops([drop({ id: "d1" })], [col({ foundDate: "2026-12-09" })], "2026-12-12");
  assert.equal(a.check, "pending");
  const [b] = verifyDrops([drop({ id: "d1" })], [col({ status: "needs_review" })], "2026-12-12");
  assert.equal(b.check, "pending");
});

test("取货口是空的（ZERO）= 全部算不见；超过 8 天没回收 = 逾期；作废的就是作废", () => {
  assert.equal(verifyDrops([drop({ id: "d1", zeroConfirmed: true })], [], "2026-12-12")[0].taken, 3);
  assert.equal(verifyDrops([drop({ id: "d1" })], [], "2026-12-19")[0].check, "overdue");
  assert.equal(verifyDrops([drop({ id: "d1" })], [], "2026-12-18")[0].check, "pending");
  assert.equal(verifyDrops([drop({ id: "d1", status: "void" })], [col({})], "2026-12-15")[0].check, "void");
});

/* ============================ 群组讯息进来 ============================ */

const webhook = (env, messages) =>
  worker.fetch(
    new Request("https://x.workers.dev/api/wa/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Bridge-Secret": SECRET },
      body: JSON.stringify({ messages }),
    }),
    env
  );

test("群组讯息走 Expiry，绝对不会开出一位顾客", async () => {
  const { db, env } = setup();
  const res = await webhook(env, [gmsg({ text: "DROP KLIA A SE 3" })]);
  assert.equal(res.status, 200);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM customers").n, 0);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 1);
  const d = db._row("SELECT * FROM remote_drops");
  assert.equal(d.machine_id, "KLIAA");
  assert.equal(d.product_code, "SE");
  assert.equal(d.qty, 3);
  assert.equal(d.drop_date, "2026-12-21");
});

test("没列在 WA_OPS_GROUPS 的群组：Worker 这边再挡一次", async () => {
  const { db, env } = setup({ WA_OPS_GROUPS: "" });
  const res = await webhook(env, [gmsg({ text: "DROP KLIA A SE 3" })]);
  const body = await res.json();
  assert.equal(body.results[0].reason, "group_not_allowed");
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 0);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM ops_messages").n, 0);
});

test("同一则送两次只记一次", async () => {
  const { db, env } = setup();
  const m = gmsg({ id: "SAME", text: "KUTIP KLIA A SE 2" });
  await ingestOpsMessage(db, m, env);
  const again = await ingestOpsMessage(db, m, env);
  assert.equal(again.status, "duplicate");
  assert.equal(db._row("SELECT COUNT(*) AS n FROM expiry_records").n, 1);
});

test("指令记好后回一句确认，开头有机器人记号", async () => {
  const { env, db } = setup();
  const spy = spySend();
  const r = await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SE 3 SC 1" }), env, spy);
  assert.equal(r.outcome, "recorded");
  assert.equal(r.recorded, 2);
  assert.equal(spy.sent.length, 1);
  assert.equal(spy.sent[0].to, GROUP);
  assert.ok(spy.sent[0].body.startsWith(BOT_PREFIX));
  assert.match(spy.sent[0].body, /KLIA A/);
});

test("OPS_AUTO_REPLY=false：照记，但不在群组讲话", async () => {
  const { env, db } = setup({ OPS_AUTO_REPLY: "false" });
  const spy = spySend();
  await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SE 3" }), env, spy);
  assert.equal(spy.sent.length, 0);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 1);
});

test("系统自己的回覆回来时跳过；同一支手机上的人打的指令照收", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ fromMe: true, participant: "", text: `${BOT_PREFIX} DROP direkod: KLIA A — SE 3` }), env);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 0);
  await ingestOpsMessage(db, gmsg({ fromMe: true, participant: "", text: "DROP KLIA A SE 3" }), env);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 1);
});

test("机器对不上清单：照记，但标成待确认、不进报表，而且回问", async () => {
  const { env, db } = setup();
  const spy = spySend();
  const r = await ingestOpsMessage(db, gmsg({ text: "EXP KLIA SE 2" }), env, spy);
  assert.equal(r.outcome, "needs_review");
  const rec = db._row("SELECT * FROM expiry_records");
  assert.equal(rec.status, "needs_review");
  assert.equal(rec.machine_id, "");
  assert.equal(rec.machine_text, "KLIA");
  assert.match(rec.review_note, /KLIA A/, "列出可能的候选");
  assert.match(spy.sent[0].body, /tak jumpa/);
});

test("EXP 带日期：有效日期照马来西亚写法转好", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA A NGK 2 19/12" }), env);
  const rec = db._row("SELECT * FROM expiry_records");
  assert.equal(rec.reason, "in_machine");
  assert.equal(rec.expiry_date, "2026-12-19");
  assert.equal(rec.status, "confirmed");
});

test("DROP 之后 KUTIP 回收，核对结果是已核对；ZERO 让剩下的算不见", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SE 3", timestamp: TS - 5 * 86400 }), env);
  await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SC 2", timestamp: TS - 5 * 86400 }), env);
  await ingestOpsMessage(db, gmsg({ text: "KUTIP KLIA A SE 3" }), env);
  await ingestOpsMessage(db, gmsg({ text: "ZERO KLIA A SC" }), env);

  const user = { email: "ella@rasa.my", role: "staff" };
  const url = new URL("https://crm/api/drops");
  const res = await handleApi(new Request(url), env, url, user);
  const { drops } = await res.json();
  const by = Object.fromEntries(drops.map((d) => [d.productCode, d]));
  assert.equal(by.SE.check, "verified");
  assert.equal(by.SC.check, "short");
  assert.equal(by.SC.taken, 2);
});

test("一则里有看得懂的指令也有看不懂的：看得懂的照记，看不懂的回问", async () => {
  const { env, db } = setup();
  const spy = spySend();
  await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SE 3\nDROP KLIA A 2" }), env, spy);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM remote_drops").n, 1);
  assert.match(spy.sent[0].body, /Tak faham/);
});

/* ============================ 照片与自由文字 ============================ */

const fakeReader = (rows, extra = {}) => {
  const calls = [];
  return {
    calls,
    readReport: async (_env, input) => {
      calls.push(input);
      return { ok: true, notReport: false, reason: "", rows, ...extra };
    },
  };
};

test("照片：就算模型有把握，也一律「待确认」，等 Ella 对照原图按确认", async () => {
  const { env, db } = setup();
  const ai = fakeReader([{ machine: "KLIA A", product: "SE", qty: 2, expiryDate: "2026-12-19", reason: "in_machine", sure: true, question: "" }]);
  const spy = spySend();
  const r = await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, { ...ai, ...spy });
  assert.equal(r.outcome, "needs_review");
  const rec = db._row("SELECT * FROM expiry_records");
  assert.equal(rec.status, "needs_review");
  assert.equal(rec.machine_id, "KLIAA", "机器产品都先帮 Ella 填好");
  assert.equal(rec.product_code, "SE");
  assert.match(rec.review_note, /AI read the photo/);
  // 报表在 Ella 按确认前不会算进去
  assert.equal(buildReport([{ status: rec.status, machineId: "KLIAA", productCode: "SE", qty: 2, reason: "in_machine" }], PRODUCTS).total.qty, 0);
  // driver 收到「收到了，等 Ella 看」，不会被追问
  assert.match(spy.sent[0].body, /menunggu semakan Ella/);
  assert.doesNotMatch(spy.sent[0].body, /Perlu semak/);
});

test("照片存起来，CRM 上看得到原图；只有登入的 API 拿得到", async () => {
  const { env, db } = setup();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await ingestOpsMessage(db, gmsg({ id: "PHOTO1", media: { mimetype: "image/png", dataBase64: png } }), env, fakeReader([]));
  const url = new URL("https://crm/api/ops/media/ops-PHOTO1");
  const res = await handleApi(new Request(url), env, url, { email: "ella@rasa.my", role: "staff" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(1, 4)].map((c) => String.fromCharCode(c)).join(""), "PNG");

  const list = await (await handleApi(new Request(new URL("https://crm/api/ops/messages")), env, new URL("https://crm/api/ops/messages"), { email: "e", role: "staff" })).json();
  assert.equal(list.messages[0].hasPhoto, true);
});

test("太大的照片不存（纪录照样有）；超过 60 天的照片会被清掉", async () => {
  const { env, db } = setup();
  db._exec("INSERT INTO ops_media (msg_id, mimetype, data_base64, bytes, created_at) VALUES ('ops-old', 'image/png', 'AAAA', 3, '2020-01-01T00:00:00.000Z')");
  const big = "A".repeat(2_000_000);
  await ingestOpsMessage(db, gmsg({ id: "BIG", media: { mimetype: "image/jpeg", dataBase64: big } }), env, fakeReader([{ machine: "KLIA A", product: "SE", qty: 1, expiryDate: "", reason: "in_machine", sure: true, question: "" }]));
  assert.equal(db._row("SELECT COUNT(*) AS n FROM ops_media WHERE msg_id = 'ops-BIG'").n, 0);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM expiry_records").n, 1);
  await ingestOpsMessage(db, gmsg({ id: "SMALL", media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, fakeReader([]));
  assert.equal(db._row("SELECT COUNT(*) AS n FROM ops_media WHERE msg_id = 'ops-old'").n, 0, "旧照片清掉");
  assert.equal(db._row("SELECT COUNT(*) AS n FROM ops_media WHERE msg_id = 'ops-SMALL'").n, 1);
});

test("照片：模型拿不准就是待确认，并把它的问题转给 driver", async () => {
  const { env, db } = setup();
  const ai = fakeReader([{ machine: "KLIA A", product: "SE", qty: 2, expiryDate: "", reason: "in_machine", sure: false, question: "SE atau SC?" }]);
  const spy = spySend();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, { ...ai, ...spy });
  const rec = db._row("SELECT * FROM expiry_records");
  assert.equal(rec.status, "needs_review");
  assert.match(rec.review_note, /SE atau SC/);
  assert.match(spy.sent[0].body, /SE atau SC\?/);
});

test("照片前后讲过的话一起给模型（机器名字常常写在前一则）", async () => {
  const { env, db } = setup();
  const ai = fakeReader([]);
  await ingestOpsMessage(db, gmsg({ text: "dah sampai KLIA A", timestamp: TS - 120 }), env, ai);
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, ai);
  const last = ai.calls[ai.calls.length - 1];
  assert.deepEqual(last.context, ["dah sampai KLIA A"]);
});

test("闲聊不花钱问模型", async () => {
  const { env, db } = setup();
  const ai = fakeReader([]);
  await ingestOpsMessage(db, gmsg({ text: "ok boss" }), env, ai);
  assert.equal(ai.calls.length, 0);
  assert.equal(db._row("SELECT kind FROM ops_messages").kind, "ignored");
});

test("模型出错：讯息照留、标成失败，告诉群组要人工看", async () => {
  const { env, db } = setup();
  const spy = spySend();
  const r = await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, {
    readReport: async () => ({ ok: false, error: "ai_not_configured" }),
    ...spy,
  });
  assert.equal(r.outcome, "failed");
  assert.equal(db._row("SELECT outcome FROM ops_messages").outcome, "failed");
  assert.match(spy.sent[0].body, /manual/);
});

test("模型的回答照我们的规则再验一次", () => {
  const out = normalizeReport({ rows: [
    { machine: "KLIA A", product: "SE", qty: 2.5, expiry_date: "12/12", reason: "in_machine", sure: true },
    { machine: "KLIA A", product: "SE", qty: -1, expiry_date: "2026-13-40", reason: "lost", sure: "yes" },
  ] }, "2026-12-21");
  assert.equal(out.rows[0].qty, 0, "小数不收");
  assert.equal(out.rows[0].expiryDate, "2026-12-12");
  assert.equal(out.rows[1].qty, 0);
  assert.equal(out.rows[1].expiryDate, "");
  assert.equal(out.rows[1].reason, "");
  assert.equal(out.rows[1].sure, false, "只有 true 才算有把握");
});

test("readReport：包了 ```json 也拆得开；照片照原格式送", async () => {
  let sent;
  const fetchImpl = async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ content: [{ type: "text", text: '```json\n{"not_report":false,"rows":[{"machine":"KLIA A","product":"SE","qty":1,"expiry_date":"","reason":"damaged","sure":true,"question":""}]}\n```' }] }), { headers: { "content-type": "application/json" } });
  };
  const r = await readReport({ ANTHROPIC_API_KEY: "k" }, { text: "", media: { mimetype: "image/png", dataBase64: "AAAA" }, context: [], machines: FLEET, products: PRODUCTS, today: "2026-12-21", fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.rows[0].reason, "damaged");
  assert.equal(sent.messages[0].content[0].type, "image");
  assert.match(sent.messages[0].content[1].text, /KLIA A/);
});

test("readReport：没设 API key 就讲没设，不假装读过", async () => {
  const r = await readReport({}, { text: "x", context: [], machines: [], products: [], today: "2026-12-21", fetchImpl: async () => { throw new Error("不该打"); } });
  assert.equal(r.error, "ai_not_configured");
});

/* ============================ API ============================ */

const ADMIN = { email: "boss@rasa.my", role: "admin" };
const STAFF = { email: "ella@rasa.my", role: "staff" };

async function api(env, user, method, path, body) {
  const url = new URL(`https://crm${path}`);
  const req = new Request(url, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const res = await handleApi(req, env, url, user);
  return { status: res.status, body: await res.json() };
}

test("待确认的纪录：要选好机器才能确认", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA SE 2" }), env);
  const { body } = await api(env, STAFF, "GET", "/api/expiry?status=needs_review");
  const rec = body.records[0];

  const bad = await api(env, STAFF, "PATCH", `/api/expiry/${rec.id}`, { status: "confirmed" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "incomplete");

  const ok = await api(env, STAFF, "PATCH", `/api/expiry/${rec.id}`, { machineId: "KLIAB", status: "confirmed", expectedUpdatedAt: rec.updatedAt });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.record.status, "confirmed");
  assert.equal(ok.body.record.updatedBy, STAFF.email);
});

test("两个人同时确认同一笔：后一个拿到 409", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA SE 2" }), env);
  const { body } = await api(env, STAFF, "GET", "/api/expiry");
  const rec = body.records[0];
  // updated_at 精度是毫秒：第一个人的修改要落在建立之后的另一毫秒，版本才会不同
  await new Promise((r) => setTimeout(r, 5));
  await api(env, STAFF, "PATCH", `/api/expiry/${rec.id}`, { machineId: "KLIAA", status: "confirmed", expectedUpdatedAt: rec.updatedAt });
  const second = await api(env, ADMIN, "PATCH", `/api/expiry/${rec.id}`, { machineId: "KLIAB", expectedUpdatedAt: rec.updatedAt });
  assert.equal(second.status, 409);
});

test("报表只算已确认的，金额用产品成本算", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA A SE 2" }), env); // 2 × 1.88
  await ingestOpsMessage(db, gmsg({ text: "ROSAK TKL SC 1" }), env); // 1 × 2.74
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA SE 5" }), env); // 待确认，不算
  const { body } = await api(env, STAFF, "GET", "/api/expiry/report?from=2026-12-01&to=2026-12-31");
  assert.equal(body.report.total.qty, 3);
  assert.equal(body.report.total.cost, 6.5);
  assert.equal(body.report.pendingReview, 1);
  assert.equal(body.report.byMachine[0].key, "KLIAA");
});

test("产品成本只有 admin 能改", async () => {
  const { env } = setup();
  const denied = await api(env, STAFF, "PUT", "/api/ops/products", { products: [{ code: "SE", name: "Egg Mayo Sandwich", unitCost: 2 }] });
  assert.equal(denied.status, 403);
  const ok = await api(env, ADMIN, "PUT", "/api/ops/products", { products: [{ code: "SE", name: "Egg Mayo Sandwich", aliases: "EM", unitCost: 2.05, shelfDays: 7 }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.products.find((p) => p.code === "SE").unitCost, 2.05);
});

test("migration 带了四个 RTE 产品和成本（Rasahub Food Cost 的材料 + 包装）", async () => {
  const { db } = setup();
  const p = Object.fromEntries((await listProducts(db)).map((x) => [x.code, x.unitCost]));
  assert.deepEqual(p, { MT: 2.19, NGK: 1.25, SC: 2.74, SE: 1.88 });
});

test("buildReport 的矩阵：机器 × 产品", () => {
  const r = buildReport(
    [
      { status: "confirmed", machineId: "A", productCode: "SE", qty: 2, reason: "in_machine" },
      { status: "confirmed", machineId: "A", productCode: "SE", qty: 1, reason: "damaged" },
      { status: "void", machineId: "A", productCode: "SE", qty: 9, reason: "damaged" },
    ],
    PRODUCTS
  );
  assert.deepEqual(r.matrix, [{ machineId: "A", productCode: "SE", qty: 3, cost: 5.64 }]);
});

test("原始讯息清单：看得到每一则怎么被判读", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ text: "ok boss" }), env);
  await ingestOpsMessage(db, gmsg({ text: "DROP KLIA A SE 1" }), env);
  const { body } = await api(env, STAFF, "GET", "/api/ops/messages");
  assert.equal(body.groupsConfigured, 1);
  assert.deepEqual(body.messages.map((m) => m.kind).sort(), ["command", "ignored"]);
});

/* ============================ 机器检查（空货道 → 问 → 提醒） ============================ */

import { parseIssueCommand } from "../src/issues.js";
import { sendDailyReminder } from "../src/expiry.js";

const machinePhoto = (issues, rows = []) => fakeReader(rows, { issues });

test("机器整体照片：每个问题一列、给 #号码，马上在群组问是不是没货", async () => {
  const { env, db } = setup();
  const spy = spySend();
  const ai = machinePhoto([
    { machine: "KLIA A", type: "empty_slot", slot: "24", product: "SE", detail: "货道空" },
    { machine: "KLIA A", type: "jammed", slot: "31", product: "", detail: "卡住一半" },
  ]);
  const r = await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, { ...ai, ...spy });
  assert.equal(r.outcome, "recorded");
  const rows = db._rows("SELECT * FROM machine_issues ORDER BY no");
  assert.deepEqual(rows.map((x) => [x.no, x.machine_id, x.slot, x.issue_type, x.status]), [
    [1, "KLIAA", "24", "empty_slot", "open"],
    [2, "KLIAA", "31", "jammed", "open"],
  ]);
  const body = spy.sent[0].body;
  assert.match(body, /#1 KLIA A slot 24 kosong \(SE\)/);
  assert.match(body, /HABIS #1 #2/);
  assert.equal(db._row("SELECT COUNT(*) AS n FROM expiry_records").n, 0, "机器照片不会变成过期纪录");
});

test("机器照片没问题：不记、不吵", async () => {
  const { env, db } = setup();
  const spy = spySend();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env, { ...machinePhoto([]), ...spy });
  assert.equal(db._row("SELECT COUNT(*) AS n FROM machine_issues").n, 0);
  assert.equal(spy.sent.length, 0);
});

test("HABIS / ISI / OK 用 #号码 回；已结案的不会被晚到的 HABIS 重新打开", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env,
    machinePhoto([{ machine: "KLIA A", type: "empty_slot", slot: "24", product: "SE" }, { machine: "KLIA A", type: "low_stock", slot: "12", product: "NGK" }]));
  const spy = spySend();
  await ingestOpsMessage(db, gmsg({ text: "HABIS #1" }), env, spy);
  assert.equal(db._row("SELECT status FROM machine_issues WHERE no = 1").status, "no_stock");
  assert.match(spy.sent[0].body, /#1 direkod HABIS/);

  await ingestOpsMessage(db, gmsg({ text: "OK #2" }), env);
  assert.equal(db._row("SELECT status FROM machine_issues WHERE no = 2").status, "false_alarm");

  await ingestOpsMessage(db, gmsg({ text: "ISI #1" }), env);
  await ingestOpsMessage(db, gmsg({ text: "HABIS #1" }), env);
  assert.equal(db._row("SELECT status FROM machine_issues WHERE no = 1").status, "restocked");
});

test("也可以用机器名字回：ISI KLIA A 24 只关那一格；ISI KLIA A 关整台", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env,
    machinePhoto([{ machine: "KLIA A", type: "empty_slot", slot: "24" }, { machine: "KLIA A", type: "empty_slot", slot: "25" }]));
  await ingestOpsMessage(db, gmsg({ text: "ISI KLIA A 24" }), env);
  assert.deepEqual(db._rows("SELECT no, status FROM machine_issues ORDER BY no").map((r) => r.status), ["restocked", "open"]);
  await ingestOpsMessage(db, gmsg({ text: "ISI KLIA A" }), env);
  assert.deepEqual(db._rows("SELECT no, status FROM machine_issues ORDER BY no").map((r) => r.status), ["restocked", "restocked"]);
});

test("「ok boss」不是指令（没有 #号码、后面也不是机器）", () => {
  assert.equal(parseIssueCommand("ok boss", FLEET), null);
  assert.equal(parseIssueCommand("OK", FLEET), null);
  assert.equal(parseIssueCommand("isi minyak dulu", FLEET), null);
  assert.deepEqual(parseIssueCommand("HABIS #3 #4", FLEET).refs, [3, 4]);
  assert.deepEqual(parseIssueCommand("ISI KLIA A slot24 A3", FLEET).slots, ["24", "a3"]);
});

test("每天早上的提醒：列出没货的、没人回的、待确认的；全清了就不发", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env,
    machinePhoto([{ machine: "KLIA A", type: "empty_slot", slot: "24", product: "SE" }, { machine: "TKL", type: "empty_slot", slot: "8" }]));
  await ingestOpsMessage(db, gmsg({ text: "HABIS #1" }), env);
  await ingestOpsMessage(db, gmsg({ text: "EXP KLIA SE 2" }), env); // 一笔待确认

  const spy = spySend();
  const r = await sendDailyReminder(env, spy.send);
  assert.equal(r.sent, 1);
  const body = spy.sent[0].body;
  assert.ok(body.startsWith(BOT_PREFIX));
  assert.match(body, /Perlu isi \/ order \(1\):\n- #1 KLIA A slot 24 kosong \(SE\)/);
  assert.match(body, /Belum dijawab \(1\)[^\n]*\n- #2 Transit KL slot 8/);
  assert.match(body, /Ella: 1 rekod expiry/);

  await ingestOpsMessage(db, gmsg({ text: "ISI #1 #2" }), env);
  db._exec("UPDATE expiry_records SET status = 'void'");
  const again = spySend();
  assert.equal((await sendDailyReminder(env, again.send)).reason, "nothing_outstanding");
  assert.equal(again.sent.length, 0);
});

test("提醒：没设群组或关掉就不发", async () => {
  const { env } = setup({ WA_OPS_GROUPS: "" });
  assert.equal((await sendDailyReminder(env, async () => ({ ok: true }))).reason, "no_groups");
  const { env: env2 } = setup({ OPS_DAILY_REMINDER: "false" });
  assert.equal((await sendDailyReminder(env2, async () => ({ ok: true }))).reason, "disabled");
});

test("CRM：看未结案的问题、手动结案", async () => {
  const { env, db } = setup();
  await ingestOpsMessage(db, gmsg({ media: { mimetype: "image/jpeg", dataBase64: "AAAA" } }), env,
    machinePhoto([{ machine: "", type: "empty_slot", slot: "24" }]));
  const list = await api(env, STAFF, "GET", "/api/ops/issues?status=outstanding");
  assert.equal(list.body.issues.length, 1);
  const iss = list.body.issues[0];
  assert.equal(iss.machineId, "", "看不出机器就空着，给 Ella 补");
  const done = await api(env, STAFF, "PATCH", `/api/ops/issues/${iss.id}`, { machineId: "KLIAB", status: "restocked" });
  assert.equal(done.status, 200);
  assert.equal(done.body.issue.status, "restocked");
  assert.equal((await api(env, STAFF, "GET", "/api/ops/issues?status=outstanding")).body.issues.length, 0);
});

test("排程 handler 有接上", async () => {
  assert.equal(typeof worker.scheduled, "function");
});
