import test from "node:test";
import assert from "node:assert/strict";
import { createTestDb, testEnv } from "./helpers/d1.mjs";
import { handleApi } from "../src/api.js";
import { ingestOpsMessage } from "../src/expiry.js";
import { parseReports } from "../src/opsparse.js";

const ADMIN = { email: "boss@example.com", role: "admin" };
const STAFF = { email: "staff@example.com", role: "staff" };
const GROUP = "120363000000000000@g.us";
const MACHINES = [
  { mid: "111", machine_id: "111", place: "KLIA A", full: "KLIA A" },
  { mid: "222", machine_id: "222", place: "SC A", full: "STANDARD CHARTERED (A)" },
];

function setup() {
  const db = createTestDb();
  const env = testEnv(db, { WA_OPS_GROUPS: GROUP });
  const call = async (user, method, path, body, headers) => {
    const url = new URL("https://x.test/api/opsdash" + path);
    const raw = body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body);
    const r = await handleApi(new Request(url, { method, body: raw, headers }), env, url, user);
    const type = r.headers.get("content-type");
    return { status: r.status, type, body: type.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer()) };
  };
  return { db, env, call };
}
const seed = (call) => call(ADMIN, "POST", "/import", {
  datasets: { machines: MACHINES, highlights: [{ rank: 1, title: "t" }] },
  docs: { sales: { "2026-12-21": { date: "2026-12-21", rows: [{ p: "KLIA A", s: "TCN", a: 10, n: 2 }] } } },
});
let n = 0;
const msg = (text, extra = {}) => ({
  id: "M" + ++n, from: GROUP, participant: "601@s.whatsapp.net", pushName: "Khai",
  timestamp: Date.parse("2026-12-22T02:00:00Z") / 1000 + n, text, ...extra,
});
const noAi = { readReport: async () => ({ ok: true, isReport: false, rows: [], issues: [] }) };

test("汇入只有 admin 能做；staff 看不到销售与重点", async () => {
  const { call } = setup();
  assert.equal((await call(STAFF, "POST", "/import", { datasets: { machines: MACHINES } })).status, 403);
  assert.equal((await seed(call)).status, 200);
  const admin = (await call(ADMIN, "GET", "/data")).body.data;
  assert.equal(admin.sales.length, 1);
  assert.equal(admin.highlights.length, 1);
  const staff = (await call(STAFF, "GET", "/data")).body.data;
  assert.deepEqual([staff.sales, staff.highlights], [[], []]);
  assert.equal(staff.machines.length, 2);
});

test("staff 不能绕过去改销售或整份清单", async () => {
  const { call } = setup();
  for (const coll of ["sales", "dataset"]) {
    assert.equal((await call(STAFF, "PUT", `/docs/${coll}/2026-12-21`, { rows: [] })).status, 404);
  }
});

test("汇入有一笔不对就全部不算，也不会被空清单洗掉", async () => {
  const { call } = setup();
  await seed(call);
  for (const bundle of [
    { datasets: { machines: [] } },
    { datasets: { mhist: [{ key: 1 }] }, docs: { sales: { "2026-12-22": { rows: [{ p: "X", a: "abc", n: 1 }] } } } },
    { datasets: { whatever: [{ a: 1 }] } },
    {},
  ]) assert.equal((await call(ADMIN, "POST", "/import", bundle)).status, 400);
  const d = (await call(ADMIN, "GET", "/data")).body.data;
  assert.equal(d.machines.length, 2);
  assert.equal(d.mhist.length, 0);
});

test("重新汇入会更新销售，但不会盖掉员工记的东西", async () => {
  const { call } = setup();
  await call(STAFF, "PUT", "/docs/visits/s1", { done: true });
  const r = await call(ADMIN, "POST", "/import", { docs: { visits: { s1: { done: false }, s2: { done: true } } } });
  assert.equal(r.status, 200);
  const v = (await call(STAFF, "GET", "/data")).body.data.visits;
  assert.equal(v.find((x) => x.id === "s1").done, true);
  assert.equal(v.length, 2);
});

test("改同一份的不同栏位，两边都留得住；不存在的回 404", async () => {
  const { call } = setup();
  await call(STAFF, "PUT", "/docs/visits/s1", { place: "KLIA A", todo: [], done: false });
  await Promise.all([
    call(STAFF, "PATCH", "/docs/visits/s1", { todo: [{ t: "x" }] }),
    call(ADMIN, "PATCH", "/docs/visits/s1", { done: true }),
  ]);
  const [v] = (await call(STAFF, "GET", "/data")).body.data.visits;
  assert.deepEqual(v, { id: "s1", place: "KLIA A", todo: [{ t: "x" }], done: true });
  assert.equal((await call(STAFF, "PATCH", "/docs/visits/none", { done: true })).status, 404);
  await call(STAFF, "DELETE", "/docs/visits/s1");
  assert.equal((await call(STAFF, "GET", "/data")).body.data.visits.length, 0);
});

test("照片存进去、拿出来一模一样；不是照片的不收", async () => {
  const { call } = setup();
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
  const up = await call(STAFF, "POST", "/photos", bytes, { "content-type": "image/jpeg" });
  assert.equal(up.status, 201);
  const got = await call(STAFF, "GET", "/photos/" + up.body.id);
  assert.equal(got.type, "image/jpeg");
  assert.deepEqual(got.body, bytes);
  assert.equal((await call(STAFF, "POST", "/photos", bytes, { "content-type": "text/html" })).status, 415);
  assert.equal((await call(STAFF, "POST", "/photos", new Uint8Array(1_400_000), { "content-type": "image/png" })).status, 413);
});

test("群组讯息：有问题、补完货的自动进待确认，重送不会变两笔", async () => {
  const { db, env, call } = setup();
  await seed(call);
  const m = msg("KLIA A mesin tak sejuk");
  await ingestOpsMessage(db, m, env, noAi);
  await ingestOpsMessage(db, m, env, noAi);
  await ingestOpsMessage(db, msg("SC A siap"), env, noAi);
  await ingestOpsMessage(db, msg("ok boss, jumpa esok"), env, noAi);
  const inbox = (await call(STAFF, "GET", "/data")).body.data.inbox.sort((a, b) => (a.time + a.kind < b.time + b.kind ? 1 : -1));
  assert.deepEqual(inbox.map((r) => [r.kind, r.place, r.date, r.status, r.who]).sort(), [
    ["done", "SC A", "2026-12-22", "pending", "Khai"],
    ["report", "KLIA A", "2026-12-22", "pending", "Khai"],
  ]);
});

test("没写点位的用同一个人刚讲过的，并标明是推测", async () => {
  const { db, env, call } = setup();
  await seed(call);
  await ingestOpsMessage(db, msg("dah sampai KLIA A"), env, noAi);
  await ingestOpsMessage(db, msg("slot 31 tak gerak"), env, noAi);
  await ingestOpsMessage(db, msg("mesin rosak", { participant: "602@s.whatsapp.net", pushName: "Ipin" }), env, noAi);
  const inbox = (await call(STAFF, "GET", "/data")).body.data.inbox;
  const by = (who) => inbox.find((r) => r.who === who);
  assert.deepEqual([by("Khai").place, by("Khai").guess], ["KLIA A", true]);
  assert.equal(by("Ipin").place, "");
});

test("过期指令（ROSAK…）只记成过期，不会又变成一笔机器问题；确认过的算进营运页", async () => {
  const { db, env, call } = setup();
  await seed(call);
  db._exec(`INSERT INTO machines (id, machine_id, location_name, created_at, updated_at) VALUES ('m1','RFH9','KLIA A','x','x')`);
  await ingestOpsMessage(db, msg("ROSAK KLIA A MT 2"), env, noAi);
  const d = (await call(STAFF, "GET", "/data")).body.data;
  assert.equal(d.inbox.length, 0);
  // 机号不同，靠点位名对上；MT 换成营运页用的 TYB
  assert.deepEqual(d.waexp, [{ date: "2026-12-22", mid: "111", place: "KLIA A", item: "TYB", qty: 2 }]);
  db._exec("UPDATE expiry_records SET status = 'needs_review'");
  assert.equal((await call(STAFF, "GET", "/data")).body.data.waexp.length, 0);
});

test("RTE 成本跟 Expiry 页同一个来源", async () => {
  const { db, call } = setup();
  const cost = async () => Object.fromEntries((await call(STAFF, "GET", "/data")).body.data.costs.map((c) => [c.code, c.cost]));
  assert.deepEqual(await cost(), { SE: 1.88, SC: 2.74, NGK: 1.25, TYB: 2.19 });
  db._exec("UPDATE ops_products SET unit_cost = 2.5 WHERE code = 'MT'");
  assert.equal((await cost()).TYB, 2.5);
});

test("待确认那一步坏掉，不影响过期纪录照记", async () => {
  const { db, env } = setup();
  db._exec(`INSERT INTO machines (id, machine_id, location_name, created_at, updated_at) VALUES ('m1','RFH9','KLIA A','x','x')`);
  db._exec("DROP TABLE ops_docs");
  const r = await ingestOpsMessage(db, msg("EXP KLIA A SE 1\nKLIA A tak sejuk"), env, noAi);
  assert.equal(r.status, "stored");
  assert.equal(db._rows("SELECT * FROM expiry_records").length, 1);
});

test("机器照片的问题带进来，误报的不带", async () => {
  const { db, call } = setup();
  await seed(call);
  for (const [i, s] of [[1, "open"], [2, "false_alarm"]]) {
    db._exec(`INSERT INTO machine_issues (id, no, found_date, machine_id, issue_type, slot, status, created_at, updated_at)
      VALUES ('i${i}', ${i}, '2026-12-22', '111', 'empty_slot', '24', '${s}', 'x', 'x')`);
  }
  const { issues } = (await call(STAFF, "GET", "/data")).body.data;
  assert.deepEqual(issues.map((x) => [x.no, x.mid, x.slot]), [[1, "111", "24"]]);
});

test("贴上从 WhatsApp 复制的整段讯息", () => {
  const rows = parseReports(
    "[10:31 am, 22/12/2026] Khairul: SC A mesin tak sejuk\n[10:40 am, 22/12/2026] Khairul: tiada masalah KLIA A\n22/12/2026, 11:00 - Ipin: KLIA A siap",
    "2026-01-01", ["KLIA A", "SC A"]
  );
  assert.deepEqual(rows.map((r) => [r.kind, r.place, r.date, r.who]), [
    ["report", "SC A", "2026-12-22", "Khairul"],
    ["done", "KLIA A", "2026-12-22", "Ipin"],
  ]);
});

test("staff 不能一次清空所有顾客", async () => {
  const { db, env } = setup();
  db._exec("INSERT INTO customers (id, name, created_at, updated_at) VALUES ('c1', 'A', 'x', 'x')");
  const url = new URL("https://x.test/api/customers");
  const del = (user) => handleApi(new Request(url, { method: "DELETE" }), env, url, user);
  assert.equal((await del(STAFF)).status, 403);
  assert.equal(db._rows("SELECT * FROM customers").length, 1);
  assert.equal((await del(ADMIN)).status, 200);
});
