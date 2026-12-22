/**
 * 每日营运：原本独立的 Rasa Daily Operations Dashboard，现在读写同一个 D1。
 *
 * 跟 WhatsApp 那边接起来的地方：
 *   - driver 群组的讯息 → 自动进「Waiting to confirm」（不用再复制贴上）
 *   - Expiry 页确认过的过期纪录 → 算进「按机器的过期数量」
 *   - 机器照片看到的问题（#号码）→ 出现在机器历史与班表的未解决数
 *
 * 销售与 5 key points 只有 admin 看得到。
 */

import { nowIso } from "./sql.js";
import { listMachines, normalize } from "./machines.js";
import { parseReports, placeIn } from "./opsparse.js";

/** 员工可以直接改的。其它的只能整批汇入，而且要 admin。 */
export const EDITABLE = new Set(["log", "visits", "inbox", "expired", "resched", "expitems"]);
export const DATASETS = ["expired", "highlights", "machines", "mhist", "schedule", "slots", "soldout"];
const ADMIN_DATASETS = new Set(["highlights"]);

/** CRM 的产品代码 → 营运页沿用的代码。其余相同。 */
const ITEM_CODE = { MT: "TYB" };

const ID_RE = /^[A-Za-z0-9:_\-.~&+]{1,128}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DOC = 1_500_000;
const MAX_BODY = 8 * 1024 * 1024;
export const PHOTO_MAX_BYTES = 1_350_000; // base64 之后约 1.8 MB，留在 D1 单列上限内

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const bad = (error, status = 400, detail) => json({ ok: false, error, detail }, status);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

const UPSERT = `INSERT INTO ops_docs (coll, id, data, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`;
const INSERT_NEW = `INSERT OR IGNORE INTO ops_docs (coll, id, data, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)`;

const toDoc = (r) => ({ ...JSON.parse(r.data), id: r.id });

async function docsOf(db, coll, limit = 2000) {
  const { results = [] } = await db
    .prepare("SELECT id, data FROM ops_docs WHERE coll = ? ORDER BY updated_at DESC LIMIT ?")
    .bind(coll, limit)
    .all();
  return results.map(toDoc);
}

async function dataset(db, name) {
  const row = await db.prepare("SELECT data FROM ops_docs WHERE coll = 'dataset' AND id = ?").bind(name).first();
  return row ? JSON.parse(row.data).rows || [] : [];
}

/* ------------------------ CRM 机器 ↔ 营运机器 ------------------------ */

/** 机号优先，其次点位名 / 别名完全相同。对不上回 ""，不猜。 */
export function midResolver(crmMachines, opsMachines) {
  const byId = new Map(), byName = new Map();
  for (const m of opsMachines) {
    for (const k of [m.machine_id, m.mid]) if (k) byId.set(normalize(k), m.mid);
    for (const k of [m.place, m.full]) {
      const n = normalize(k);
      if (!n) continue;
      byName.set(n, byName.has(n) && byName.get(n) !== m.mid ? "" : m.mid); // 两台同名 = 对不上
    }
  }
  const crm = new Map(crmMachines.map((m) => [m.machineId, m]));
  return (machineId) => {
    const direct = byId.get(normalize(machineId));
    if (direct) return direct;
    const m = crm.get(machineId);
    if (!m) return "";
    for (const n of [m.locationName, ...String(m.aliases || "").split(/\r?\n/)]) {
      const hit = byName.get(normalize(n));
      if (hit) return hit;
    }
    return "";
  };
}

/* ------------------------------ 读 ------------------------------ */

export async function loadDashboard(db, isAdmin) {
  const { results: imported = [] } = await db
    .prepare("SELECT id, data, updated_at FROM ops_docs WHERE coll = 'dataset'").all();
  const data = Object.fromEntries(DATASETS.map((k) => [k, []]));
  const updated = {};
  for (const r of imported) {
    if (!DATASETS.includes(r.id) || (ADMIN_DATASETS.has(r.id) && !isAdmin)) continue;
    data[r.id] = JSON.parse(r.data).rows || [];
    updated[r.id] = r.updated_at;
  }
  const [log, visits, inbox, expm, resched, expitems, crmMachines] = await Promise.all([
    docsOf(db, "log"), docsOf(db, "visits"), docsOf(db, "inbox"), docsOf(db, "expired"),
    docsOf(db, "resched"), docsOf(db, "expitems"), listMachines(db),
  ]);
  Object.assign(data, { log, visits, inbox, expm, resched, expitems, sales: [] });
  if (isAdmin) {
    const { results = [] } = await db
      .prepare("SELECT id, data FROM ops_docs WHERE coll = 'sales' ORDER BY id DESC LIMIT 400").all();
    data.sales = results.map(toDoc).reverse();
  }

  const midOf = midResolver(crmMachines, data.machines);
  const nameOf = (id, text) => crmMachines.find((m) => m.machineId === id)?.locationName || text || id;

  const { results: exp = [] } = await db
    .prepare(
      `SELECT found_date, machine_id, MAX(machine_text) AS machine_text, product_code, SUM(qty) AS qty
         FROM expiry_records WHERE status = 'confirmed' AND qty > 0
        GROUP BY found_date, machine_id, product_code ORDER BY found_date DESC LIMIT 5000`
    ).all();
  data.waexp = exp.map((r) => ({
    date: r.found_date, mid: midOf(r.machine_id), place: nameOf(r.machine_id, r.machine_text),
    item: ITEM_CODE[r.product_code] || r.product_code, qty: Number(r.qty),
  }));

  // RTE 的单位成本只有一个来源：Expiry 页的「产品成本」。那边改了，这里的金额跟着变。
  const { results: cost = [] } = await db.prepare("SELECT code, unit_cost FROM ops_products").all();
  data.costs = cost.map((r) => ({ code: ITEM_CODE[r.code] || r.code, cost: Number(r.unit_cost) }));

  const { results: iss = [] } = await db
    .prepare(
      `SELECT no, found_date, machine_id, machine_text, issue_type, slot, product_text, detail, status, created_at
         FROM machine_issues WHERE status <> 'false_alarm' ORDER BY no DESC LIMIT 1000`
    ).all();
  data.issues = iss.map((r) => ({
    no: Number(r.no), date: r.found_date, mid: midOf(r.machine_id), place: nameOf(r.machine_id, r.machine_text),
    type: r.issue_type, slot: r.slot, product: r.product_text, detail: r.detail, status: r.status, at: r.created_at,
  }));

  return { data, updated };
}

/* ------------------------ 群组讯息 → 待确认 ------------------------ */

/**
 * 一则群组讯息里的问题 / 补货完成，放进待确认。
 * lines 是还没被当成过期指令处理掉的那几行。回传放进几笔。
 */
export async function queueGroupReports(db, { platformMsgId, lines, day, iso, sender, senderName }) {
  const text = lines.join("\n").trim();
  if (!text) return 0;
  const ops = await dataset(db, "machines");
  const places = ops.length ? ops.map((m) => m.place) : (await listMachines(db)).map((m) => m.locationName);
  const time = new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(11, 16);
  const who = senderName || sender || "";
  const first = parseReports(text, day, places, { who, time });
  if (!first.length) return 0;

  // 没写点位的，用同一个人 12 小时内最近讲过的那个（前端会标明是推测的）
  let place = "";
  if (first.some((r) => !r.place) && sender) {
    const since = new Date(Date.parse(iso) - 12 * 3600000).toISOString();
    const { results = [] } = await db
      .prepare("SELECT body FROM ops_messages WHERE sender = ? AND ts >= ? AND ts <= ? AND platform_msg_id <> ? ORDER BY ts DESC LIMIT 15")
      .bind(sender, since, iso, platformMsgId).all();
    for (const r of results) if ((place = placeIn(r.body, places))) break;
  }
  const rows = place ? parseReports(text, day, places, { who, time, place }) : first;
  const now = nowIso();
  const safe = platformMsgId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 90);
  await db.batch(rows.map(({ id: _id, ...r }, i) =>
    db.prepare(INSERT_NEW).bind("inbox", `G-${safe}-${i}`, JSON.stringify({ ...r, at: now, src: "group" }), now, "system:ops-group")
  ));
  return rows.length;
}

/* ------------------------------ 汇入 ------------------------------ */

/**
 * bundle = { datasets: { machines: [...], … }, docs: { sales: { "2026-12-22": {...} }, … } }
 * datasets 与 sales 整份换成新的；员工在页面上记的东西只补缺的，绝不盖掉。
 */
export async function importBundle(db, bundle, actor) {
  const datasets = isObject(bundle?.datasets) ? bundle.datasets : {};
  const docs = isObject(bundle?.docs) ? bundle.docs : {};
  const now = nowIso();
  const stmts = [], counts = {};
  const put = (sql, coll, id, data) => {
    const text = JSON.stringify(data);
    if (text.length > MAX_DOC) throw new Error(`${coll}/${id} is too large`);
    stmts.push(db.prepare(sql).bind(coll, id, text, now, actor));
  };
  for (const [name, rows] of Object.entries(datasets)) {
    if (!DATASETS.includes(name)) throw new Error(`Unknown data: ${name}`);
    if (!Array.isArray(rows) || !rows.every(isObject)) throw new Error(`${name} must be a list of rows`);
    if (!rows.length) throw new Error(`${name} is empty, nothing was imported`);
    put(UPSERT, "dataset", name, { rows });
    counts[name] = rows.length;
  }
  for (const [coll, byId] of Object.entries(docs)) {
    if (coll !== "sales" && !EDITABLE.has(coll)) throw new Error(`Unknown data: ${coll}`);
    if (!isObject(byId)) throw new Error(`${coll} has the wrong format`);
    for (const [id, data] of Object.entries(byId)) {
      if (!ID_RE.test(id) || !isObject(data)) throw new Error(`${coll}/${id} has the wrong format`);
      if (coll === "sales") {
        const okRow = (r) => isObject(r) && r.p && Number.isFinite(+r.a) && Number.isFinite(+r.n);
        if (!DAY_RE.test(id) || !Array.isArray(data.rows) || !data.rows.every(okRow)) throw new Error(`sales/${id} has the wrong format`);
      }
      put(coll === "sales" ? UPSERT : INSERT_NEW, coll, id, data);
      counts[coll] = (counts[coll] || 0) + 1;
    }
  }
  if (!stmts.length) throw new Error("The file has nothing to import");
  await db.batch(stmts); // 一次成功或全部不算
  return counts;
}

/* ------------------------------ 路由 ------------------------------ */

async function readObject(request, max = MAX_DOC) {
  const raw = await request.text();
  if (raw.length > max) return null;
  try { const v = JSON.parse(raw); return isObject(v) ? v : null; } catch { return null; }
}

export async function handleOpsDashApi(request, env, url, user) {
  const db = env.DB;
  const method = request.method;
  const seg = url.pathname.split("/").filter(Boolean); // ["api", "opsdash", ...]
  const isAdmin = user?.role === "admin";
  const actor = user?.email || "unknown";

  if (seg[2] === "data" && seg.length === 3 && method === "GET") {
    return json({ ok: true, isAdmin, ...(await loadDashboard(db, isAdmin)) });
  }

  if (seg[2] === "import" && seg.length === 3 && method === "POST") {
    if (!isAdmin) return bad("forbidden", 403, "Admin role required");
    const bundle = await readObject(request, MAX_BODY);
    if (!bundle) return bad("bad_json", 400, "Not valid JSON, or the file is too large");
    try {
      return json({ ok: true, imported: await importBundle(db, bundle, actor) });
    } catch (e) {
      return bad("import_failed", 400, String(e?.message || e));
    }
  }

  if (seg[2] === "docs") {
    const coll = seg[3];
    if (!EDITABLE.has(coll)) return bad("not_found", 404);
    const now = nowIso();
    if (seg.length === 4 && method === "POST") {
      const data = await readObject(request);
      if (!data) return bad("bad_json");
      const id = crypto.randomUUID();
      await db.prepare(UPSERT).bind(coll, id, JSON.stringify(data), now, actor).run();
      return json({ ok: true, doc: { ...data, id } }, 201);
    }
    let id = "";
    try { id = decodeURIComponent(seg[4] || ""); } catch { /* 坏掉的 % 编码 */ }
    if (seg.length !== 5 || !ID_RE.test(id)) return bad("bad_id");
    if (method === "PUT") {
      const data = await readObject(request);
      if (!data) return bad("bad_json");
      await db.prepare(UPSERT).bind(coll, id, JSON.stringify(data), now, actor).run();
      return json({ ok: true, doc: { ...data, id } });
    }
    if (method === "PATCH") {
      const patch = await readObject(request);
      if (!patch) return bad("bad_json");
      // 在资料库里合并，不是读出来改完再写回去 —— 两个人同时改不同栏位都留得住
      const res = await db
        .prepare("UPDATE ops_docs SET data = json_patch(data, ?), updated_at = ?, updated_by = ? WHERE coll = ? AND id = ?")
        .bind(JSON.stringify(patch), now, actor, coll, id).run();
      if (!(res.meta?.changes > 0)) return bad("not_found", 404);
      const row = await db.prepare("SELECT id, data FROM ops_docs WHERE coll = ? AND id = ?").bind(coll, id).first();
      return json({ ok: true, doc: toDoc(row) });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM ops_docs WHERE coll = ? AND id = ?").bind(coll, id).run();
      return json({ ok: true });
    }
    return bad("method_not_allowed", 405);
  }

  if (seg[2] === "photos") {
    if (seg.length === 3 && method === "POST") {
      const type = String(request.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
      if (!["image/jpeg", "image/png", "image/webp"].includes(type)) return bad("bad_type", 415);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length || bytes.length > PHOTO_MAX_BYTES) return bad("too_large", 413);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO ops_photos (id, mimetype, data_base64, created_at, created_by) VALUES (?, ?, ?, ?, ?)")
        .bind(id, type, btoa(bin), nowIso(), actor).run();
      return json({ ok: true, id }, 201);
    }
    const id = seg[3] || "";
    if (seg.length !== 4 || !/^[A-Za-z0-9-]{1,64}$/.test(id)) return bad("not_found", 404);
    if (method === "GET") {
      const row = await db.prepare("SELECT mimetype, data_base64 FROM ops_photos WHERE id = ?").bind(id).first();
      if (!row) return bad("not_found", 404);
      return new Response(Uint8Array.from(atob(row.data_base64), (c) => c.charCodeAt(0)), {
        headers: { "content-type": row.mimetype, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" },
      });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM ops_photos WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }
  return bad("not_found", 404);
}
