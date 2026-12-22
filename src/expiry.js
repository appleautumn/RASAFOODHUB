/**
 * Expiry 模组：driver 群组里的过期 / 回收 / 破损回报，与 remote drop 核对。
 *
 * 讯息从哪里来：桥接机只把 WA_OPS_GROUPS 列出的群组转过来（见 bridge/src/config.js），
 * Worker 这边再用同一份清单挡一次 —— 两边各自把关，任一边设错都不会把客服群
 * 或别的群的讯息记成过期纪录。
 *
 * 两条路，刻意分开：
 *
 *   1. **固定格式的指令**（DROP / KUTIP / EXP / ROSAK / ZERO）—— 不经过 AI。
 *      这些是要拿来对数字的，规则写死才不会读错，也不花钱。
 *        DROP KLIA A SE 3          Ella 远端弹了 3 个 SE 到取货口
 *        KUTIP KLIA A SE 3         Khai 从取货口回收 3 个
 *        EXP KLIA A NGK 2 12/12    货道上过期 2 个，有效日期 12/12
 *        ROSAK KLIA A SC 1         破损 1 个
 *        ZERO KLIA A SE            到了取货口是空的（被人拿走了）
 *      一行可以接好几个产品：DROP KLIA A SE 3 SC 2
 *
 *   2. **照片与自由文字** —— 交给模型读，读出来的**一律是「待确认」**：
 *      Ella 在 CRM 对照原图看一眼、按确认，才算数、进报表。
 *      模型自己拿不准、或机器 / 产品对不上清单的，另外标出原因，并在群组回问 driver。
 *
 * 跟收据同一个原则：**读不出来就说读不出来**。日期、数量不准猜。
 */

import { nowIso } from "./sql.js";
import { matchMachine, listMachines, normalize } from "./machines.js";
import { queueGroupReports } from "./opsdash.js";
import {
  parseIssueCommand,
  applyIssueCommands,
  insertIssues,
  askAboutIssues,
  listIssues,
  rowToIssue,
  buildDailyReminder,
  ISSUE_TYPES,
} from "./issues.js";

export const OPS_ACTOR = "system:ops-group";
/** 系统在群组里回覆的开头。自己的回覆会以 fromMe 回来，看到这个就跳过，不会自己回自己。 */
export const BOT_PREFIX = "🤖";

export const REASONS = ["in_machine", "pickup_tray", "damaged"];
/** 照片超过这个大小就不存（D1 单列上限约 2 MB，base64 会再大三分之一） */
export const MEDIA_MAX_BASE64 = 1_900_000;
/** 照片留几天。纪录确认完就用不到了，不留着占空间。 */
export const MEDIA_KEEP_DAYS = 60;

/** remote drop 超过几天还没回收就算逾期 —— 一般机器一周去一次，留一天缓冲 */
export const OVERDUE_DAYS = 8;

const COMMANDS = {
  DROP: "drop",
  KUTIP: "pickup_tray",
  AMBIL: "pickup_tray",
  EXP: "in_machine",
  EXPIRED: "in_machine",
  ROSAK: "damaged",
  PECAH: "damaged",
  ZERO: "zero",
  KOSONG: "zero",
};

/* ============================ 小工具 ============================ */

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** ISO 时间 → 马来西亚当地日期 YYYY-MM-DD。日期一律以当地为准，不然半夜的回报会算到前一天。 */
export function localDate(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t + MYT_OFFSET_MS).toISOString().slice(0, 10);
}

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !Number.isNaN(Date.parse(s));

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/**
 * 包装上的日期多半只写 DD/MM（马来西亚日在前）。年份取离发现日最近的那一年 ——
 * 12 月底看到 02/01 的有效日期，是明年 1 月，不是今年 1 月。
 */
export function parseShortDate(token, refDate) {
  const m = String(token || "").match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  if (!m) return "";
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const build = (y) => {
    const s = `${y}-${pad(month)}-${pad(day)}`;
    // 2 月 30 日这种：Date 会默默进位成 3 月，拿回来比对就知道不合法
    const d = new Date(`${s}T00:00:00Z`);
    return d.getUTCDate() === day ? s : "";
  };
  if (m[3]) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return build(y);
  }
  const refYear = Number(String(refDate || "").slice(0, 4)) || new Date().getUTCFullYear();
  const options = [refYear - 1, refYear, refYear + 1].map(build).filter(Boolean);
  if (!options.length) return "";
  return options.sort((a, b) => Math.abs(daysBetween(refDate, a)) - Math.abs(daysBetween(refDate, b)))[0];
}

/* ============================ 对清单 ============================ */

/**
 * driver 写的机器名字对回清单。
 *
 * 跟顾客那边的 matchMachine 不同：这里的文字很短（「KLIA A」「SC B」），
 * 而单一字母会被 matchMachine 当成没意义的字丢掉，A 跟 B 就分不出来。
 * 所以先做「整串正规化后完全相同」的比对（机号、点位名、别名任一个），
 * 对不上才退回 matchMachine。
 */
export function matchOpsMachine(text, machines = []) {
  const want = normalize(text);
  if (!want) return { machine: null, candidates: [] };
  const usable = machines.filter((m) => m.status !== "retired");
  const names = (m) => [m.machineId, m.locationName, ...String(m.aliases || "").split(/\r?\n/)];
  const exact = usable.filter((m) => names(m).some((n) => n && normalize(n) === want));
  if (exact.length === 1) return { machine: exact[0], candidates: exact };
  if (exact.length > 1) return { machine: null, candidates: exact };
  const loose = matchMachine(text, usable);
  return { machine: loose.machine, candidates: loose.candidates };
}

/** 产品代码或别名对回 ops_products。只收完全相同（正规化后），不猜。 */
export function matchProduct(text, products = []) {
  const want = normalize(text);
  if (!want) return null;
  return (
    products.find((p) => p.active !== false && normalize(p.code) === want) ||
    products.find(
      (p) => p.active !== false && [p.name, ...String(p.aliases || "").split(/\r?\n/)].some((n) => n && normalize(n) === want)
    ) ||
    null
  );
}

/* ============================ 指令解析 ============================ */

/**
 * 解析一行固定格式指令。不是指令就回 null。
 *
 * 从右边往左吃：数量 → 产品，一组一组吃到吃不动为止，剩下的就是机器名字。
 * 这样机器名字里有空白（「Standard Chartered C」）也不怕。
 */
export function parseCommandLine(line, products = []) {
  const tokens = String(line || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const verb = tokens[0].toUpperCase().replace(/[:：,]+$/, "");
  const action = COMMANDS[verb];
  if (!action) return null;

  let rest = tokens.slice(1);
  let expiryToken = "";
  // 最后一个是日期就先拿掉（EXP KLIA A NGK 2 12/12）
  if (rest.length && /^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?$/.test(rest[rest.length - 1])) {
    expiryToken = rest.pop();
  }

  const items = [];
  const takeProduct = (arr) => {
    // 产品名可能是两三个字（「egg mayo」），先试长的
    for (let n = Math.min(3, arr.length - 1); n >= 1; n--) {
      const p = matchProduct(arr.slice(arr.length - n).join(" "), products);
      if (p) return { product: p, used: n };
    }
    return null;
  };

  while (rest.length >= 2) {
    let qty = null;
    let last = rest[rest.length - 1];
    const glued = last.match(/^([A-Za-z]+?)[xX]?(\d+)$/); // SE3、SEx3
    if (glued && matchProduct(glued[1], products)) {
      rest = [...rest.slice(0, -1), glued[1], glued[2]];
      last = glued[2];
    }
    const q = last.replace(/^[xX]/, "");
    if (action !== "zero" && /^\d+$/.test(q)) {
      qty = Number(q);
      const hit = takeProduct(rest.slice(0, -1));
      if (!hit) break;
      items.unshift({ product: hit.product, qty });
      rest = rest.slice(0, rest.length - 1 - hit.used);
      continue;
    }
    if (action === "zero") {
      const hit = takeProduct(rest);
      if (!hit) break;
      items.unshift({ product: hit.product, qty: 0 });
      rest = rest.slice(0, rest.length - hit.used);
      continue;
    }
    break;
  }

  const machineText = rest.join(" ").trim();
  if (!items.length || !machineText) {
    return { ok: false, action, line: String(line).trim(), error: "Line not understood" };
  }
  return { ok: true, action, machineText, items, expiryToken, line: String(line).trim() };
}

/* ============================ 核对 remote drop ============================ */

/**
 * 每一笔 remote drop 拿「取货口回收」的纪录先进先出去抵。
 *
 * 只认同一台机、同一个产品、日期不早于 drop 当天的回收纪录；而且只认已确认的
 * （待确认的数字还不算数）。回传每笔 drop 加上：
 *   got     已经对到的回收数量
 *   taken   不见了的数量（被路人拿走）
 *   check   verified | short | overdue | pending | void
 */
export function verifyDrops(drops, records, today) {
  const pool = new Map();
  for (const r of records) {
    if (r.reason !== "pickup_tray" || r.status !== "confirmed" || !r.machineId || !r.productCode) continue;
    const k = `${r.machineId}|${r.productCode}`;
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push({ date: r.foundDate, left: r.qty });
  }
  for (const list of pool.values()) list.sort((a, b) => a.date.localeCompare(b.date));

  const ordered = [...drops].sort((a, b) => a.dropDate.localeCompare(b.dropDate) || a.createdAt.localeCompare(b.createdAt));
  const out = new Map();
  for (const d of ordered) {
    if (d.status === "void") {
      out.set(d.id, { ...d, got: 0, taken: 0, check: "void" });
      continue;
    }
    let got = 0;
    for (const c of pool.get(`${d.machineId}|${d.productCode}`) || []) {
      if (got >= d.qty) break;
      if (c.date < d.dropDate || c.left <= 0) continue;
      const t = Math.min(c.left, d.qty - got);
      c.left -= t;
      got += t;
    }
    let check;
    let taken = 0;
    if (!d.machineId || !d.productCode) check = "pending";
    else if (got >= d.qty) check = "verified";
    else if (got > 0) { check = "short"; taken = d.qty - got; }
    else if (d.zeroConfirmed) { check = "short"; taken = d.qty; }
    else check = daysBetween(d.dropDate, today) > OVERDUE_DAYS ? "overdue" : "pending";
    out.set(d.id, { ...d, got, taken, check });
  }
  return drops.map((d) => out.get(d.id));
}

/* ============================ 资料库 ============================ */

const RECORD_COLS =
  "id, source_msg_id, found_date, machine_id, machine_text, product_code, product_text, qty, expiry_date, reason, status, review_note, note, created_at, updated_at, updated_by";
const DROP_COLS =
  "id, source_msg_id, drop_date, machine_id, machine_text, product_code, product_text, qty, zero_confirmed, status, logged_by, note, created_at, updated_at, updated_by";

export const rowToRecord = (r) => ({
  id: r.id,
  sourceMsgId: r.source_msg_id,
  foundDate: r.found_date,
  machineId: r.machine_id,
  machineText: r.machine_text,
  productCode: r.product_code,
  productText: r.product_text,
  qty: Number(r.qty),
  expiryDate: r.expiry_date,
  reason: r.reason,
  status: r.status,
  reviewNote: r.review_note,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

export const rowToDrop = (r) => ({
  id: r.id,
  sourceMsgId: r.source_msg_id,
  dropDate: r.drop_date,
  machineId: r.machine_id,
  machineText: r.machine_text,
  productCode: r.product_code,
  productText: r.product_text,
  qty: Number(r.qty),
  zeroConfirmed: Boolean(r.zero_confirmed),
  status: r.status,
  loggedBy: r.logged_by,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

export const rowToProduct = (r) => ({
  code: r.code,
  name: r.name,
  aliases: r.aliases,
  unitCost: Number(r.unit_cost),
  shelfDays: Number(r.shelf_days),
  active: Boolean(r.active),
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

export async function listProducts(db) {
  const { results = [] } = await db.prepare("SELECT * FROM ops_products ORDER BY code").all();
  return results.map(rowToProduct);
}

export async function listRecords(db, { from = "", to = "", status = "" } = {}) {
  const where = [];
  const binds = [];
  if (isDate(from)) { where.push("found_date >= ?"); binds.push(from); }
  if (isDate(to)) { where.push("found_date <= ?"); binds.push(to); }
  if (["confirmed", "needs_review", "void"].includes(status)) { where.push("status = ?"); binds.push(status); }
  const sql = `SELECT ${RECORD_COLS} FROM expiry_records ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY found_date DESC, created_at DESC LIMIT 2000`;
  const { results = [] } = await db.prepare(sql).bind(...binds).all();
  return results.map(rowToRecord);
}

export async function listDrops(db, { from = "", to = "" } = {}) {
  const where = [];
  const binds = [];
  if (isDate(from)) { where.push("drop_date >= ?"); binds.push(from); }
  if (isDate(to)) { where.push("drop_date <= ?"); binds.push(to); }
  const sql = `SELECT ${DROP_COLS} FROM remote_drops ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY drop_date DESC, created_at DESC LIMIT 2000`;
  const { results = [] } = await db.prepare(sql).bind(...binds).all();
  return results.map(rowToDrop);
}

/** drops 加上核对结果。回收纪录从最早那笔 drop 当天开始捞，才抵得完整。 */
export async function listDropsVerified(db, { from = "", to = "", today = localDate(nowIso()) } = {}) {
  const drops = await listDrops(db, { from, to });
  if (!drops.length) return [];
  const earliest = drops.reduce((m, d) => (d.dropDate < m ? d.dropDate : m), drops[0].dropDate);
  // 先进先出要从「更早、可能还没抵完的 drop」排起，否则这段时间里的回收会被算到
  // 晚的 drop 头上。往前多看 30 天就够 —— 超过 8 天的早就是逾期，不会再抵到。
  const allFrom = new Date(Date.parse(earliest) - 30 * 86400000).toISOString().slice(0, 10);
  const records = await listRecords(db, { from: allFrom });
  const all = await listDrops(db, { from: allFrom });
  const verified = verifyDrops(all, records, today);
  const wanted = new Set(drops.map((d) => d.id));
  return verified.filter((d) => wanted.has(d.id));
}

const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

export async function insertRecord(db, rec, actor) {
  const now = nowIso();
  const id = rec.id || newId("exp");
  await db
    .prepare(
      `INSERT INTO expiry_records (${RECORD_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id, rec.sourceMsgId || "", rec.foundDate, rec.machineId || "", rec.machineText || "",
      rec.productCode || "", rec.productText || "", rec.qty, rec.expiryDate || "", rec.reason,
      rec.status || "confirmed", rec.reviewNote || "", rec.note || "", now, now, actor
    )
    .run();
  return id;
}

export async function insertDrop(db, d, actor) {
  const now = nowIso();
  const id = d.id || newId("drop");
  await db
    .prepare(`INSERT INTO remote_drops (${DROP_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      id, d.sourceMsgId || "", d.dropDate, d.machineId || "", d.machineText || "",
      d.productCode || "", d.productText || "", d.qty, d.zeroConfirmed ? 1 : 0, d.status || "open",
      d.loggedBy || "", d.note || "", now, now, actor
    )
    .run();
  return id;
}

/* ============================ 群组讯息进来 ============================ */

/** WA_OPS_GROUPS → Set。规则跟桥接机那份一模一样：只收完整的 …@g.us */
export function opsGroups(env) {
  return new Set(
    String(env?.WA_OPS_GROUPS || "")
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[0-9-]+@g\.us$/.test(s))
  );
}

/** 这则自由文字像不像回报？不像就不花钱问模型。照片一律问。 */
const LOOKS_LIKE_REPORT = /\b(exp|expired|ex|tamat|rosak|damage|pecah|buang|tray|kutip|ambil|drop|pcs|pc|biji|unit)\b|过期|破损|回收|取货口|\d/i;

/**
 * 收一则群组讯息。回传 { status, ... } 给 webhook 汇总。
 *
 * deps 让测试换掉模型与送讯息：
 *   readReport(env, input)    → { ok, rows, ... }
 *   send(env, { to, body })   → { ok }
 */
export async function ingestOpsMessage(db, raw, env, deps = {}) {
  const platformMsgId = String(raw?.id ?? "").trim();
  if (!platformMsgId) return { status: "skipped", reason: "missing_id" };

  const groupJid = String(raw?.from || "").toLowerCase();
  // Worker 这边再挡一次。桥接机设错了（或被拿去打别的群），这里也不收。
  if (!opsGroups(env).has(groupJid)) {
    return { status: "skipped", reason: "group_not_allowed", id: platformMsgId };
  }

  const seconds = toSeconds(raw?.timestamp);
  if (!seconds) return { status: "skipped", reason: "bad_timestamp", id: platformMsgId };
  const iso = new Date(seconds * 1000).toISOString();
  const day = localDate(iso);

  const text = String(raw?.text ?? "");
  const fromMe = Boolean(raw?.fromMe);
  const hasMedia = Boolean(raw?.media?.dataBase64);
  const sender = String(raw?.participant || (fromMe ? "me" : ""));
  const senderName = String(raw?.pushName || "");
  const msgId = `ops-${platformMsgId}`;

  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO ops_messages
         (id, platform_msg_id, group_jid, sender, sender_name, from_me, body, has_media, ts, kind, outcome, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ignored', 'none', '', ?)`
    )
    .bind(msgId, platformMsgId, groupJid, sender, senderName, fromMe ? 1 : 0, text, hasMedia ? 1 : 0, iso, nowIso())
    .run();
  if ((inserted.meta?.changes ?? 0) === 0) return { status: "duplicate", id: platformMsgId };

  // 照片先存起来 —— AI 读的纪录都要 Ella 对照原图确认。顺手清掉太旧的照片。
  if (hasMedia) await storeMedia(db, msgId, raw.media);

  // 系统自己的回覆会以 fromMe 回来 —— 跳过，不然会自己回自己。
  // 但同一支手机上的人（例如 Ella 用公司号码）打的指令照样要收，所以只看开头记号。
  if (fromMe && text.trim().startsWith(BOT_PREFIX)) {
    return { status: "stored", id: platformMsgId, kind: "ignored" };
  }

  const [machines, products] = await Promise.all([listMachines(db), listProducts(db)]);
  const who = senderName || sender;

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // 机器检查的回覆（HABIS / ISI / OK）先挑出来，其余的才当过期指令解析
  const issueCmds = [];
  const otherLines = [];
  for (const l of lines) {
    const c = parseIssueCommand(l, machines);
    if (c) issueCmds.push(c);
    else otherLines.push(l);
  }
  const parsed = otherLines.map((l) => parseCommandLine(l, products)).filter(Boolean);
  const machineName = (i) => machines.find((m) => m.machineId === i.machineId)?.locationName || i.machineText;

  // 有一行看得懂就走指令。整则没有一行看得懂（例如「Expired 3 egg mayo kat klia a」
  // 刚好用 EXPIRED 开头）就当成自由文字交给模型，不回「看不懂」吵人。
  let result;
  if (issueCmds.length || parsed.some((p) => p.ok)) {
    result = parsed.some((p) => p.ok)
      ? await applyCommands(db, parsed, { day, msgId, who, machines, products })
      : { kind: "command", outcome: "recorded", replies: [], recorded: 0, review: 0, detail: "" };
    if (issueCmds.length) {
      const r = await applyIssueCommands(db, issueCmds, { actor: `${OPS_ACTOR}:${who}`.slice(0, 120), machineName });
      result.replies.push(...r.replies);
      result.recorded += r.changed;
    }
  } else if (hasMedia || LOOKS_LIKE_REPORT.test(text)) {
    result = await applyAiReport(db, env, deps, { text, media: raw.media, day, msgId, sender, iso, machines, products, machineName });
  } else {
    result = { kind: "ignored", outcome: "none", replies: [], recorded: 0, review: 0 };
  }

  // 「KLIA A tak sejuk」「SC B siap」→ 每日营运页的待确认。过期指令与 #号码 回覆已经处理掉，不重复。
  // 这一步出错不能拖累上面已经记好的过期纪录，所以自己接住。
  const reportLines = lines.filter((l) => !parseCommandLine(l, products)?.ok && !/#\d+/.test(l));
  await queueGroupReports(db, { platformMsgId, lines: reportLines, day, iso, sender, senderName }).catch((e) =>
    console.log(JSON.stringify({ event: "ops_inbox_failed", id: platformMsgId, error: String(e?.message || e) }))
  );

  await db
    .prepare("UPDATE ops_messages SET kind = ?, outcome = ?, detail = ? WHERE id = ?")
    .bind(result.kind, result.outcome, String(result.detail || "").slice(0, 1000), msgId)
    .run();

  // 回覆进群组。设定 OPS_AUTO_REPLY=false 可以关掉（只记不回）。
  let replied = false;
  if (result.replies?.length && String(env?.OPS_AUTO_REPLY ?? "true").toLowerCase() !== "false" && deps.send) {
    const body = `${BOT_PREFIX} ${result.replies.join("\n")}`;
    const sent = await deps.send(env, { to: groupJid, body }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    replied = Boolean(sent?.ok);
  }

  return {
    status: "stored",
    id: platformMsgId,
    kind: result.kind,
    outcome: result.outcome,
    recorded: result.recorded,
    review: result.review,
    replied,
  };
}

async function storeMedia(db, msgId, media) {
  const type = String(media?.mimetype || "").toLowerCase().split(";")[0].trim();
  const data = String(media?.dataBase64 || "");
  if (!type.startsWith("image/") || !data || data.length > MEDIA_MAX_BASE64) return false;
  const now = nowIso();
  const cutoff = new Date(Date.now() - MEDIA_KEEP_DAYS * 86400000).toISOString();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO ops_media (msg_id, mimetype, data_base64, bytes, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(msgId, type, data, Math.floor((data.length * 3) / 4), now),
    db.prepare("DELETE FROM ops_media WHERE created_at < ?").bind(cutoff),
  ]);
  return true;
}

function toSeconds(value) {
  if (value == null || value === "") return 0;
  let n;
  if (typeof value === "object") {
    if (typeof value.toNumber === "function") n = value.toNumber();
    else if ("low" in value) n = (Number(value.high) || 0) * 4294967296 + ((Number(value.low) || 0) >>> 0);
  } else n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e12) n = Math.floor(n / 1000);
  return n > 946684800 && n < 4102444800 ? Math.floor(n) : 0;
}

const shortMachine = (m, text) => (m ? m.locationName : text);

async function applyCommands(db, parsed, { day, msgId, who, machines, products }) {
  const replies = [];
  let recorded = 0;
  let review = 0;
  const notes = [];

  for (const cmd of parsed) {
    if (!cmd.ok) {
      replies.push(`Tak faham: "${cmd.line}". Format: ${cmd.action === "drop" ? "DROP" : "EXP/KUTIP/ROSAK"} <mesin> <produk> <qty>`);
      notes.push(`Not understood: ${cmd.line}`);
      continue;
    }
    const hit = matchOpsMachine(cmd.machineText, machines);
    const machine = hit.machine;
    const machineNote = machine
      ? ""
      : hit.candidates.length
        ? `Machine “${cmd.machineText}” could be: ${hit.candidates.map((c) => c.locationName).join(" / ")}`
        : `Machine “${cmd.machineText}” is not in the machine list`;

    if (cmd.action === "zero") {
      for (const it of cmd.items) {
        if (!machine) { review++; continue; }
        const ok = await markZero(db, machine.machineId, it.product.code, who);
        if (ok) recorded++;
        replies.push(ok
          ? `OK, ${shortMachine(machine, cmd.machineText)} ${it.product.code}: tray kosong direkod.`
          : `Tiada DROP terbuka untuk ${shortMachine(machine, cmd.machineText)} ${it.product.code}.`);
      }
      if (!machine) replies.push(`Mesin "${cmd.machineText}" tak jumpa. Tulis nama mesin macam dalam senarai.`);
      continue;
    }

    for (const it of cmd.items) {
      const base = {
        sourceMsgId: msgId,
        machineId: machine?.machineId || "",
        machineText: cmd.machineText,
        productCode: it.product.code,
        productText: it.product.code,
        qty: it.qty,
      };
      if (cmd.action === "drop") {
        if (it.qty <= 0) continue;
        await insertDrop(db, { ...base, dropDate: day, loggedBy: who, note: machineNote }, OPS_ACTOR);
      } else {
        await insertRecord(db, {
          ...base,
          foundDate: day,
          reason: cmd.action,
          expiryDate: parseShortDate(cmd.expiryToken, day),
          status: machine ? "confirmed" : "needs_review",
          reviewNote: machineNote,
        }, OPS_ACTOR);
      }
      if (machine) recorded++;
      else review++;
    }

    const list = cmd.items.map((i) => `${i.product.code} ${i.qty}`).join(", ");
    if (!machine) {
      replies.push(`Mesin "${cmd.machineText}" tak jumpa — direkod sebagai "perlu semak". (${list})`);
    } else if (cmd.action === "drop") {
      replies.push(`DROP direkod: ${machine.locationName} — ${list}. Driver sila kutip & lapor KUTIP.`);
    } else {
      const label = { in_machine: "Expired", pickup_tray: "Kutip tray", damaged: "Rosak" }[cmd.action];
      replies.push(`${label} direkod: ${machine.locationName} — ${list}.`);
    }
    if (machineNote) notes.push(machineNote);
  }

  return {
    kind: "command",
    outcome: review ? "needs_review" : recorded ? "recorded" : "needs_review",
    replies,
    recorded,
    review,
    detail: notes.join("; "),
  };
}

/** ZERO：把这台机这个产品最早一笔还没抵完的 drop 标成「取货口是空的」 */
async function markZero(db, machineId, productCode, who) {
  const today = localDate(nowIso());
  const { results = [] } = await db
    .prepare(`SELECT ${DROP_COLS} FROM remote_drops WHERE machine_id = ? AND product_code = ? AND status = 'open' AND zero_confirmed = 0 ORDER BY drop_date, created_at`)
    .bind(machineId, productCode)
    .all();
  if (!results.length) return false;
  const drops = results.map(rowToDrop);
  const records = await listRecords(db, { from: drops[0].dropDate });
  const verified = verifyDrops(drops, records, today);
  const target = verified.find((d) => d.check === "pending" || d.check === "overdue");
  if (!target) return false;
  await db
    .prepare("UPDATE remote_drops SET zero_confirmed = 1, updated_at = ?, updated_by = ? WHERE id = ?")
    .bind(nowIso(), `${OPS_ACTOR}:${who}`.slice(0, 120), target.id)
    .run();
  return true;
}

async function applyAiReport(db, env, deps, { text, media, day, msgId, sender, iso, machines, products, machineName }) {
  // 照片多半是一张一张发，机器名字写在前后那则文字里。把同一个人最近 15 分钟的文字一起给模型。
  const since = new Date(Date.parse(iso) - 15 * 60 * 1000).toISOString();
  const { results: recent = [] } = sender
    ? await db
        .prepare("SELECT body FROM ops_messages WHERE sender = ? AND ts >= ? AND ts <= ? AND id != ? AND body != '' ORDER BY ts DESC LIMIT 6")
        .bind(sender, since, iso, msgId)
        .all()
    : { results: [] };

  const read = deps.readReport || readReport;
  const scan = await read(env, {
    text,
    media,
    context: recent.map((r) => r.body).reverse(),
    machines,
    products,
    today: day,
  });

  if (!scan.ok) {
    return {
      kind: "ai",
      outcome: "failed",
      replies: media ? ["Gambar tak dapat dibaca oleh sistem. Ella akan semak manual."] : [],
      recorded: 0,
      review: 0,
      detail: `AI could not read this (${scan.error}${scan.detail ? ": " + scan.detail : ""}). Please check it yourself`,
    };
  }
  // 机器整体照片看到的问题：一个问题一列，马上在群组问「是不是没货」
  const issueReplies = [];
  let issueCount = 0;
  if (scan.issues?.length) {
    const toInsert = scan.issues.map((it) => {
      const hit = matchOpsMachine(it.machine, machines);
      return { ...it, machineId: hit.machine?.machineId || "", machineText: it.machine || "" };
    });
    const saved = await insertIssues(db, toInsert, { msgId, day, actor: OPS_ACTOR });
    issueCount = saved.length;
    issueReplies.push(...askAboutIssues(saved, machineName));
    if (saved.some((i) => !i.machineId)) issueReplies.push("Mesin mana? Tulis nama mesin supaya Ella boleh betulkan.");
  }

  if (scan.notReport || !scan.rows.length) {
    return {
      kind: "ai",
      outcome: issueCount ? "recorded" : "none",
      replies: issueReplies,
      recorded: issueCount,
      review: 0,
      detail: [scan.reason, issueCount ? `Machine check: ${issueCount} issues` : ""].filter(Boolean).join("; "),
    };
  }

  const recorded = 0;
  let review = 0;
  const ok = [];
  const ask = [];
  for (const row of scan.rows) {
    const hit = matchOpsMachine(row.machine, machines);
    const product = matchProduct(row.product, products);
    const why = [];
    if (!hit.machine) why.push(row.machine ? `Machine “${row.machine}” is not in the list` : "Machine unclear");
    if (!product) why.push(row.product ? `Product “${row.product}” is not in the list` : "Product unclear");
    if (!(row.qty > 0)) why.push("Quantity unreadable");
    if (!REASONS.includes(row.reason)) why.push("Unclear if expired in machine, collected from tray or damaged");
    if (!row.sure) why.push(row.question ? `AI is not sure: ${row.question}` : "AI is not sure");

    // 照片读出来的一律先「待确认」—— Ella 对照原图按确认才算数。
    // why 是空的 = 模型有把握、清单也对得上，Ella 通常看一眼就能按；有内容就是要特别看的地方。
    const status = "needs_review";
    await insertRecord(db, {
      sourceMsgId: msgId,
      foundDate: day,
      machineId: hit.machine?.machineId || "",
      machineText: row.machine || "",
      productCode: product?.code || "",
      productText: row.product || "",
      qty: row.qty > 0 ? row.qty : 0,
      expiryDate: row.expiryDate,
      reason: REASONS.includes(row.reason) ? row.reason : "in_machine",
      status,
      reviewNote: why.length ? why.join("; ") : "AI read the photo. Check it against the original",
    }, OPS_ACTOR);

    const label = `${hit.machine?.locationName || row.machine || "?"} ${product?.code || row.product || "?"} ${row.qty || "?"}${row.expiryDate ? ` (exp ${row.expiryDate.slice(8)}/${row.expiryDate.slice(5, 7)})` : ""}`;
    review++;
    if (why.length) ask.push(row.question ? `${label}: ${row.question}` : `${label}: sila sahkan mesin/produk/qty.`);
    else ok.push(label);
  }

  // 有把握的回一句「收到」让 driver 知道照片有被读；拿不准的才问他。
  const replies = [...issueReplies];
  if (ok.length) replies.push(`Diterima: ${ok.join("; ")} — menunggu semakan Ella.`);
  if (ask.length) replies.push(`Perlu semak: ${ask.join(" | ")}`);
  return {
    kind: "ai",
    outcome: "needs_review",
    replies,
    recorded: recorded + issueCount,
    review,
    detail: scan.reason || "",
  };
}

/* ============================ 模型 ============================ */

const API_URL = "https://api.anthropic.com/v1/messages";
const DEFAULT_MODEL = "claude-opus-5";
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export function buildPrompt({ text, context = [], machines = [], products = [], today }) {
  const machineLines = machines
    .filter((m) => m.status !== "retired")
    .map((m) => `- ${m.locationName}${m.aliases ? `（也叫：${m.aliases.split(/\r?\n/).filter(Boolean).join(", ")}）` : ""}`)
    .join("\n");
  const productLines = products
    .filter((p) => p.active)
    .map((p) => `- ${p.code} = ${p.name}${p.aliases ? `（也写成：${p.aliases.split(/\r?\n/).filter(Boolean).join(", ")}）` : ""}`)
    .join("\n");

  return `你在帮一家自动贩卖机公司整理 driver 在 WhatsApp 群组里的回报。今天是 ${today}（马来西亚）。
driver 会发两种照片：
1. 过期 / 回收 / 破损的食物特写，或者写一句话，例如「KLIA A SE 2 exp 12/12」→ 放进 rows
2. 补货后拍的**机器整体正面照** → 检查货道，把看到的问题放进 issues

机器清单：
${machineLines || "（清单是空的）"}

产品清单（代码 = 名称）：
${productLines || "（清单是空的）"}

同一个人刚才在群组里讲过的话（照片常常要靠这些才知道是哪台机）：
${context.length ? context.map((c) => `> ${c}`).join("\n") : "（没有）"}

这一则的文字：
${text ? `> ${text}` : "（没有文字，只有照片）"}

把这则回报整理成 JSON。每一种产品一列：
- machine：机器名字，照机器清单里的写法；看不出来填 ""
- product：产品代码（SE / SC / NGK / MT…）；看不出来填 ""
- qty：数量，整数；数不出来填 0
- expiry_date：包装上的有效日期 YYYY-MM-DD（马来西亚写法日在前）；看不到填 ""
- reason："in_machine"（还在货道上就过期）、"pickup_tray"（从取货口回收，之前被远端弹出来的）、"damaged"（破损）
- sure：机器、产品、数量三样都有把握就 true，任何一样是猜的就 false
- question：sure 是 false 时，用一句简短的马来文问 driver 要补什么；否则 ""

机器整体照片的问题放进 issues，每个问题一列：
- machine：哪台机（照机器清单写法；看不出来填 ""）
- type："empty_slot"（货道整个空了）、"low_stock"（只剩一两个）、"jammed"（卡货、掉一半、歪掉）、"display"（萤幕黑、灯不亮、付款机异常）、"other"
- slot：货道号码，照片上看得到就照写（例如 "24"）；看不到就写位置（例如 "baris 3 kiri 2"）
- product：这一格原本放什么（看价签、旁边的货）；看不出来填 ""
- detail：一句简短英文说明
只列**确定**看得到的问题；看不清楚的那一区不要猜有问题。机器照片里没问题就给空阵列。

规则：
- **不要猜**。看不清楚就留空并把 sure 设 false。这些数字会拿去对帐。
- 这则根本不是回报（闲聊、问路、OK boss…）就把 not_report 设 true、rows 与 issues 都给空阵列。
- 只输出 JSON，不要任何其他文字。

{"not_report": false, "photo_type": "expiry", "reason": "", "rows": [{"machine": "", "product": "", "qty": 0, "expiry_date": "", "reason": "in_machine", "sure": true, "question": ""}], "issues": [{"machine": "", "type": "empty_slot", "slot": "", "product": "", "detail": ""}]}`;
}

export async function readReport(env, { text, media, context, machines, products, today, fetchImpl = fetch }) {
  const key = String(env?.ANTHROPIC_API_KEY || "").trim();
  if (!key) return { ok: false, error: "ai_not_configured" };

  const content = [];
  const type = String(media?.mimetype || "").toLowerCase().split(";")[0].trim();
  if (media?.dataBase64) {
    if (!IMAGE_TYPES.has(type)) return { ok: false, error: "unsupported_media", detail: type || "(no mimetype)" };
    content.push({ type: "image", source: { type: "base64", media_type: type, data: String(media.dataBase64) } });
  }
  content.push({ type: "text", text: buildPrompt({ text, context, machines, products, today }) });

  let res;
  try {
    res = await fetchImpl(API_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: String(env.OPS_MODEL || env.RECEIPT_MODEL || env.AI_MODEL || "").trim() || DEFAULT_MODEL,
        max_tokens: 1200,
        output_config: { effort: "low" },
        messages: [{ role: "user", content }],
      }),
    });
  } catch (err) {
    return { ok: false, error: "ai_unreachable", detail: String(err?.message || err) };
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return { ok: false, error: "ai_error", detail: `HTTP ${res.status} ${body.slice(0, 200)}` };
  }
  let data;
  try { data = await res.json(); } catch { return { ok: false, error: "ai_bad_json" }; }
  const out = (data?.content || []).filter((b) => b?.type === "text").map((b) => b.text).join("\n");
  const parsed = parseJsonLoose(out);
  if (!parsed) return { ok: false, error: "ai_unparsable", detail: out.slice(0, 200) };
  return { ok: true, ...normalizeReport(parsed, today) };
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const v = JSON.parse(raw.slice(start, end + 1));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/** 模型讲的话不能直接当资料用：每一项照我们自己的规则再验一次。 */
export function normalizeReport(parsed, today) {
  const rows = (Array.isArray(parsed.rows) ? parsed.rows : []).slice(0, 30).map((r) => {
    const qty = Number(r?.qty);
    const rawDate = String(r?.expiry_date || "").trim();
    return {
      machine: String(r?.machine || "").trim().slice(0, 80),
      product: String(r?.product || "").trim().slice(0, 40),
      qty: Number.isInteger(qty) && qty > 0 && qty < 1000 ? qty : 0,
      expiryDate: isDate(rawDate) ? rawDate : parseShortDate(rawDate, today),
      reason: REASONS.includes(r?.reason) ? r.reason : "",
      sure: r?.sure === true,
      question: String(r?.question || "").trim().slice(0, 200),
    };
  });
  const issues = (Array.isArray(parsed.issues) ? parsed.issues : []).slice(0, 30)
    .map((i) => ({
      machine: String(i?.machine || "").trim().slice(0, 80),
      type: ISSUE_TYPES.includes(i?.type) ? i.type : "other",
      slot: String(i?.slot || "").trim().slice(0, 40),
      product: String(i?.product || "").trim().slice(0, 60),
      detail: String(i?.detail || "").trim().slice(0, 200),
    }))
    // 一列什么都没写的不算问题
    .filter((i) => i.slot || i.detail || i.product);
  return { notReport: parsed.not_report === true, reason: String(parsed.reason || "").slice(0, 200), rows, issues };
}

/* ============================ 报表 ============================ */

/** 只算已确认的。待确认的另外数，提醒还有几笔没看。 */
export function buildReport(records, products) {
  const cost = new Map(products.map((p) => [p.code, p.unitCost]));
  const confirmed = records.filter((r) => r.status === "confirmed");
  const add = (map, k, r) => {
    const cur = map.get(k) || { key: k, qty: 0, cost: 0 };
    cur.qty += r.qty;
    cur.cost += r.qty * (cost.get(r.productCode) || 0);
    map.set(k, cur);
  };
  const byMachine = new Map();
  const byProduct = new Map();
  const byReason = new Map();
  const matrix = new Map();
  for (const r of confirmed) {
    add(byMachine, r.machineId, r);
    add(byProduct, r.productCode, r);
    add(byReason, r.reason, r);
    add(matrix, `${r.machineId}|${r.productCode}`, r);
  }
  const sorted = (m) => [...m.values()].map((v) => ({ ...v, cost: Math.round(v.cost * 100) / 100 })).sort((a, b) => b.cost - a.cost || b.qty - a.qty);
  const total = sorted(byReason).reduce((s, v) => ({ qty: s.qty + v.qty, cost: Math.round((s.cost + v.cost) * 100) / 100 }), { qty: 0, cost: 0 });
  return {
    total,
    pendingReview: records.filter((r) => r.status === "needs_review").length,
    byMachine: sorted(byMachine),
    byProduct: sorted(byProduct),
    byReason: sorted(byReason),
    matrix: sorted(matrix).map((v) => {
      const [machineId, productCode] = v.key.split("|");
      return { machineId, productCode, qty: v.qty, cost: v.cost };
    }),
  };
}

/* ============================ API（人用） ============================ */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

async function readBody(request) {
  try {
    const t = await request.text();
    return { ok: true, body: t ? JSON.parse(t) : {} };
  } catch {
    return { ok: false };
  }
}

const ID_RE = /^[A-Za-z0-9:_\-.]{1,128}$/;

/** 人手输入的一笔纪录要过的检查。回 { ok, value } 或 { ok:false, error } */
function cleanRecordInput(input, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (!partial || has("foundDate")) {
    if (!isDate(input.foundDate)) return { ok: false, error: "bad_found_date" };
    out.found_date = input.foundDate;
  }
  if (!partial || has("qty")) {
    const q = Number(input.qty);
    if (!Number.isInteger(q) || q < 0 || q > 9999) return { ok: false, error: "bad_qty" };
    out.qty = q;
  }
  if (!partial || has("reason")) {
    if (!REASONS.includes(input.reason)) return { ok: false, error: "bad_reason" };
    out.reason = input.reason;
  }
  if (has("expiryDate")) {
    if (input.expiryDate && !isDate(input.expiryDate)) return { ok: false, error: "bad_expiry_date" };
    out.expiry_date = input.expiryDate || "";
  }
  if (has("status")) {
    if (!["confirmed", "needs_review", "void"].includes(input.status)) return { ok: false, error: "bad_status" };
    out.status = input.status;
  }
  for (const [k, col, max] of [["machineId", "machine_id", 40], ["productCode", "product_code", 20], ["note", "note", 500], ["reviewNote", "review_note", 500]]) {
    if (has(k)) out[col] = String(input[k] || "").trim().slice(0, max);
  }
  return { ok: true, value: out };
}

export async function handleExpiryApi(request, env, url, user) {
  const db = env.DB;
  const method = request.method;
  const seg = url.pathname.split("/").filter(Boolean); // ["api", "expiry", ...]
  const q = url.searchParams;
  const actor = user?.email || "unknown";
  const today = localDate(nowIso());

  /* ------------------------------ 产品 ------------------------------ */
  if (seg[1] === "ops" && seg[2] === "products") {
    if (method === "GET") return json({ ok: true, products: await listProducts(db) });
    if (method === "PUT") {
      // 成本会直接影响报表上的金额，只有 admin 能改
      if (user?.role !== "admin") return json({ ok: false, error: "forbidden", detail: "Admin role required" }, 403);
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const list = Array.isArray(parsed.body?.products) ? parsed.body.products : [];
      const stmts = [];
      for (const p of list) {
        const code = String(p.code || "").trim().toUpperCase();
        const cost = Number(p.unitCost);
        if (!/^[A-Z0-9]{1,12}$/.test(code)) return json({ ok: false, error: "bad_code", detail: code }, 400);
        if (!Number.isFinite(cost) || cost < 0) return json({ ok: false, error: "bad_cost", detail: code }, 400);
        stmts.push(
          db.prepare(
            `INSERT INTO ops_products (code, name, aliases, unit_cost, shelf_days, active, updated_at, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(code) DO UPDATE SET name = excluded.name, aliases = excluded.aliases,
               unit_cost = excluded.unit_cost, shelf_days = excluded.shelf_days, active = excluded.active,
               updated_at = excluded.updated_at, updated_by = excluded.updated_by`
          ).bind(
            code, String(p.name || code).trim().slice(0, 80), String(p.aliases || "").slice(0, 500),
            Math.round(cost * 100) / 100, Math.max(0, Math.floor(Number(p.shelfDays) || 0)), p.active === false ? 0 : 1,
            nowIso(), actor
          )
        );
      }
      if (stmts.length) await db.batch(stmts);
      return json({ ok: true, products: await listProducts(db) });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  /* ---------------------------- 机器检查 ---------------------------- */
  if (seg[1] === "ops" && seg[2] === "issues") {
    if (seg.length === 3 && method === "GET") {
      return json({ ok: true, issues: await listIssues(db, { status: q.get("status") || "", from: q.get("from") || "" }) });
    }
    const id = seg[3] ? decodeURIComponent(seg[3]) : "";
    if (seg.length === 4 && ID_RE.test(id) && method === "PATCH") {
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const b = parsed.body || {};
      const sets = [];
      const binds = [];
      if ("status" in b) {
        if (!["open", "no_stock", "restocked", "false_alarm"].includes(b.status)) return json({ ok: false, error: "bad_status" }, 400);
        sets.push("status = ?"); binds.push(b.status);
      }
      if ("machineId" in b) { sets.push("machine_id = ?"); binds.push(String(b.machineId || "").trim().slice(0, 40)); }
      if ("slot" in b) { sets.push("slot = ?"); binds.push(String(b.slot || "").trim().slice(0, 40)); }
      if ("productText" in b) { sets.push("product_text = ?"); binds.push(String(b.productText || "").trim().slice(0, 60)); }
      if ("resolutionNote" in b) { sets.push("resolution_note = ?"); binds.push(String(b.resolutionNote || "").slice(0, 500)); }
      if (!sets.length) return json({ ok: false, error: "nothing_to_update" }, 400);
      const res = await db
        .prepare(`UPDATE machine_issues SET ${sets.join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`)
        .bind(...binds, nowIso(), actor, id)
        .run();
      if ((res.meta?.changes ?? 0) === 0) return json({ ok: false, error: "not_found" }, 404);
      const row = await db.prepare("SELECT * FROM machine_issues WHERE id = ?").bind(id).first();
      return json({ ok: true, issue: rowToIssue(row) });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  /* ------------------------------ 照片 ------------------------------ */
  if (seg[1] === "ops" && seg[2] === "media" && method === "GET") {
    const id = seg[3] ? decodeURIComponent(seg[3]) : "";
    if (!ID_RE.test(id)) return json({ ok: false, error: "not_found" }, 404);
    const row = await db.prepare("SELECT mimetype, data_base64 FROM ops_media WHERE msg_id = ?").bind(id).first();
    if (!row) return json({ ok: false, error: "not_found", detail: "Photo not kept (too large, or deleted after 60 days)" }, 404);
    const bin = Uint8Array.from(atob(row.data_base64), (c) => c.charCodeAt(0));
    return new Response(bin, {
      headers: {
        "content-type": row.mimetype,
        // 只给登入的人看；浏览器可以快取一天，省得每张卡片重新下载
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  }

  /* --------------------------- 原始讯息 --------------------------- */
  if (seg[1] === "ops" && seg[2] === "messages" && method === "GET") {
    const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 50));
    const { results = [] } = await db
      .prepare(
        `SELECT m.id, m.sender, m.sender_name, m.from_me, m.body, m.has_media, m.ts, m.kind, m.outcome, m.detail,
                EXISTS (SELECT 1 FROM ops_media x WHERE x.msg_id = m.id) AS has_photo
           FROM ops_messages m ORDER BY m.ts DESC LIMIT ?`
      )
      .bind(limit)
      .all();
    return json({
      ok: true,
      groupsConfigured: opsGroups(env).size,
      messages: results.map((r) => ({
        id: r.id, sender: r.sender, senderName: r.sender_name, fromMe: Boolean(r.from_me), body: r.body,
        hasMedia: Boolean(r.has_media), hasPhoto: Boolean(r.has_photo), ts: r.ts, kind: r.kind, outcome: r.outcome, detail: r.detail,
      })),
    });
  }

  /* ---------------------------- 过期纪录 ---------------------------- */
  if (seg[1] === "expiry") {
    if (seg[2] === "report" && method === "GET") {
      const from = q.get("from") || "";
      const to = q.get("to") || "";
      const [records, products] = await Promise.all([listRecords(db, { from, to }), listProducts(db)]);
      return json({ ok: true, from, to, report: buildReport(records, products) });
    }

    if (seg.length === 2 && method === "GET") {
      return json({ ok: true, records: await listRecords(db, { from: q.get("from") || "", to: q.get("to") || "", status: q.get("status") || "" }) });
    }

    if (seg.length === 2 && method === "POST") {
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const input = parsed.body?.record || parsed.body || {};
      const c = cleanRecordInput(input);
      if (!c.ok) return json({ ok: false, error: c.error }, 400);
      const v = c.value;
      const status = v.status || (v.machine_id && v.product_code ? "confirmed" : "needs_review");
      const id = await insertRecord(db, {
        foundDate: v.found_date, machineId: v.machine_id, productCode: v.product_code, productText: v.product_code,
        qty: v.qty, expiryDate: v.expiry_date, reason: v.reason, status, note: v.note,
      }, actor);
      return json({ ok: true, id }, 201);
    }

    const id = seg[2] ? decodeURIComponent(seg[2]) : "";
    if (seg.length === 3 && ID_RE.test(id) && method === "PATCH") {
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const input = parsed.body || {};
      const c = cleanRecordInput(input, { partial: true });
      if (!c.ok) return json({ ok: false, error: c.error }, 400);
      const current = await db.prepare(`SELECT ${RECORD_COLS} FROM expiry_records WHERE id = ?`).bind(id).first();
      if (!current) return json({ ok: false, error: "not_found" }, 404);
      // 乐观锁：两个人同时在确认同一笔，后一个拿到 409，不会默默盖掉
      if (input.expectedUpdatedAt && input.expectedUpdatedAt !== current.updated_at) {
        return json({ ok: false, error: "conflict", current: rowToRecord(current) }, 409);
      }
      const next = { ...current, ...c.value };
      if (next.status === "confirmed" && (!next.machine_id || !next.product_code || !(next.qty > 0))) {
        return json({ ok: false, error: "incomplete", detail: "Choose the machine and product, with a quantity above 0, before confirming" }, 400);
      }
      const cols = Object.keys(c.value);
      if (!cols.length) return json({ ok: true, record: rowToRecord(current) });
      const now = nowIso();
      await db
        .prepare(`UPDATE expiry_records SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`)
        .bind(...cols.map((k) => c.value[k]), now, actor, id)
        .run();
      const row = await db.prepare(`SELECT ${RECORD_COLS} FROM expiry_records WHERE id = ?`).bind(id).first();
      return json({ ok: true, record: rowToRecord(row) });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  /* ---------------------------- remote drop ---------------------------- */
  if (seg[1] === "drops") {
    if (seg.length === 2 && method === "GET") {
      return json({ ok: true, today, overdueDays: OVERDUE_DAYS, drops: await listDropsVerified(db, { from: q.get("from") || "", to: q.get("to") || "", today }) });
    }
    if (seg.length === 2 && method === "POST") {
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const d = parsed.body?.drop || parsed.body || {};
      const qty = Number(d.qty);
      if (!isDate(d.dropDate)) return json({ ok: false, error: "bad_drop_date" }, 400);
      if (!Number.isInteger(qty) || qty <= 0 || qty > 9999) return json({ ok: false, error: "bad_qty" }, 400);
      const id = await insertDrop(db, {
        dropDate: d.dropDate, machineId: String(d.machineId || "").trim(), productCode: String(d.productCode || "").trim(),
        productText: String(d.productCode || "").trim(), qty, loggedBy: actor, note: String(d.note || "").slice(0, 500),
      }, actor);
      return json({ ok: true, id }, 201);
    }
    const id = seg[2] ? decodeURIComponent(seg[2]) : "";
    if (seg.length === 3 && ID_RE.test(id) && method === "PATCH") {
      const parsed = await readBody(request);
      if (!parsed.ok) return json({ ok: false, error: "bad_json" }, 400);
      const b = parsed.body || {};
      const sets = [];
      const binds = [];
      if ("zeroConfirmed" in b) { sets.push("zero_confirmed = ?"); binds.push(b.zeroConfirmed ? 1 : 0); }
      if ("status" in b) {
        if (!["open", "void"].includes(b.status)) return json({ ok: false, error: "bad_status" }, 400);
        sets.push("status = ?"); binds.push(b.status);
      }
      if ("qty" in b) {
        const qty = Number(b.qty);
        if (!Number.isInteger(qty) || qty <= 0 || qty > 9999) return json({ ok: false, error: "bad_qty" }, 400);
        sets.push("qty = ?"); binds.push(qty);
      }
      if ("machineId" in b) { sets.push("machine_id = ?"); binds.push(String(b.machineId || "").trim().slice(0, 40)); }
      if ("productCode" in b) { sets.push("product_code = ?"); binds.push(String(b.productCode || "").trim().slice(0, 20)); }
      if ("note" in b) { sets.push("note = ?"); binds.push(String(b.note || "").slice(0, 500)); }
      if (!sets.length) return json({ ok: false, error: "nothing_to_update" }, 400);
      const res = await db
        .prepare(`UPDATE remote_drops SET ${sets.join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`)
        .bind(...binds, nowIso(), actor, id)
        .run();
      if ((res.meta?.changes ?? 0) === 0) return json({ ok: false, error: "not_found" }, 404);
      return json({ ok: true });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  return json({ ok: false, error: "not_found" }, 404);
}

/* ============================ 每天早上的提醒 ============================ */

/**
 * 由 Worker 的排程（wrangler.toml [triggers]，每天 08:00 马来西亚时间）呼叫。
 * 把还没结案的机器问题、待 Ella 确认的过期纪录列一次，发到每个营运群组。
 * 没东西就不发。OPS_DAILY_REMINDER=false 可以关掉。
 */
export async function sendDailyReminder(env, send) {
  const groups = [...opsGroups(env)];
  if (!groups.length || !env?.DB) return { sent: 0, reason: "no_groups" };
  if (String(env.OPS_DAILY_REMINDER ?? "true").toLowerCase() === "false") return { sent: 0, reason: "disabled" };
  const machines = await listMachines(env.DB);
  const machineName = (i) => machines.find((m) => m.machineId === i.machineId)?.locationName || i.machineText;
  const text = await buildDailyReminder(env.DB, machineName);
  if (!text) return { sent: 0, reason: "nothing_outstanding" };
  let sent = 0;
  for (const to of groups) {
    const r = await send(env, { to, body: `${BOT_PREFIX} ${text}` }).catch(() => ({ ok: false }));
    if (r?.ok) sent++;
  }
  return { sent };
}
