/**
 * 机器检查：driver 拍的机器整体照片里看到的问题（空货道、卡货、萤幕黑…）。
 *
 * 流程：
 *   1. driver 在群组发机器照片 → 模型找出问题，每个问题一列，给一个短号码 #12
 *   2. 系统马上在群组问：「KLIA A #12 slot 24 kosong (SE?) — stok habis?」
 *   3. 有人回：
 *        HABIS #12     确认没货 —— 要补货 / 订货，留在提醒清单上
 *        ISI #12       已补上（结案）
 *        OK #12        不是问题（结案）
 *      也可以用机器名字：ISI KLIA A 24、ISI KLIA A（这台机全部）
 *   4. 每天早上 8 点，还没结案的（open + no_stock）在群组列一次，直到有人回 ISI / OK。
 *
 * 跟过期纪录一样的原则：照片读出来的是「可能」，要有人回覆才算定案；
 * 指令照打的字处理，不经过 AI。
 */

import { nowIso } from "./sql.js";
import { matchOpsMachine } from "./expiry.js";

export const ISSUE_TYPES = ["empty_slot", "low_stock", "jammed", "display", "other"];
export const OUTSTANDING = ["open", "no_stock"];

const TYPE_MS = {
  empty_slot: "kosong",
  low_stock: "hampir habis",
  jammed: "tersangkut",
  display: "skrin/lampu/terminal",
  other: "masalah",
};

const ISSUE_VERBS = {
  HABIS: "no_stock",
  ISI: "restocked",
  SIAP: "restocked",
  DONE: "restocked",
  OK: "false_alarm",
  BUKAN: "false_alarm",
};

const ISSUE_COLS =
  "id, no, source_msg_id, found_date, machine_id, machine_text, issue_type, slot, product_text, detail, status, resolution_note, created_at, updated_at, updated_by";

export const rowToIssue = (r) => ({
  id: r.id,
  no: Number(r.no),
  sourceMsgId: r.source_msg_id,
  foundDate: r.found_date,
  machineId: r.machine_id,
  machineText: r.machine_text,
  issueType: r.issue_type,
  slot: r.slot,
  productText: r.product_text,
  detail: r.detail,
  status: r.status,
  resolutionNote: r.resolution_note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

const normSlot = (s) => String(s || "").toLowerCase().replace(/^slot\s*/, "").replace(/[^a-z0-9]/g, "").replace(/^0+(?=\d)/, "");

/**
 * HABIS / ISI / OK 指令。不是就回 null。
 *
 * 「OK」也是平常的口头禅（ok boss），所以没有 #号码 的时候，后面一定要对得上一台机器
 * 才算指令 —— 对不上就当成闲聊放过，不回「看不懂」吵人。
 */
export function parseIssueCommand(line, machines = []) {
  const tokens = String(line || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const action = ISSUE_VERBS[tokens[0].toUpperCase().replace(/[:：,]+$/, "")];
  if (!action) return null;
  const rest = tokens.slice(1);

  const refs = rest.filter((t) => /^#\d+$/.test(t)).map((t) => Number(t.slice(1)));
  if (refs.length) return { action, refs, machine: null, slots: [], line: String(line).trim() };

  // 机器名字 + 后面的货道号码（24、A3、slot24）
  const slots = [];
  const words = [...rest];
  while (words.length > 1 && /^(slot)?[a-z]?\d{1,3}$/i.test(words[words.length - 1])) slots.unshift(words.pop());
  const hit = matchOpsMachine(words.join(" "), machines);
  if (!hit.machine) return null;
  return { action, refs: [], machine: hit.machine, slots: slots.map(normSlot), line: String(line).trim() };
}

export async function listIssues(db, { status = "", from = "", limit = 500 } = {}) {
  const where = [];
  const binds = [];
  if (status === "outstanding") where.push(`status IN ('open', 'no_stock')`);
  else if (["open", "no_stock", "restocked", "false_alarm"].includes(status)) { where.push("status = ?"); binds.push(status); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push("found_date >= ?"); binds.push(from); }
  const { results = [] } = await db
    .prepare(`SELECT ${ISSUE_COLS} FROM machine_issues ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY no DESC LIMIT ?`)
    .bind(...binds, Math.min(2000, Math.max(1, limit)))
    .all();
  return results.map(rowToIssue);
}

/** 新增问题，回传带 #号码 的纪录。号码依序发，比 UUID 好在群组里打。 */
export async function insertIssues(db, issues, { msgId, day, actor }) {
  const out = [];
  for (const it of issues) {
    const now = nowIso();
    const id = `iss-${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO machine_issues (${ISSUE_COLS})
         VALUES (?, (SELECT COALESCE(MAX(no), 0) + 1 FROM machine_issues), ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?, ?)`
      )
      .bind(id, msgId, day, it.machineId || "", it.machineText || "", it.type, it.slot || "", it.product || "", it.detail || "", now, now, actor)
      .run();
    const row = await db.prepare(`SELECT ${ISSUE_COLS} FROM machine_issues WHERE id = ?`).bind(id).first();
    out.push(rowToIssue(row));
  }
  return out;
}

export const issueLabel = (i, machineName) =>
  `#${i.no} ${machineName || i.machineText || "?"}${i.slot ? ` slot ${i.slot}` : ""} ${TYPE_MS[i.issueType] || "masalah"}${i.productText ? ` (${i.productText})` : ""}`;

/** 群组里马上问的那一句 */
export function askAboutIssues(issues, machineName) {
  if (!issues.length) return [];
  const list = issues.map((i) => issueLabel(i, machineName(i))).join("; ");
  const nos = issues.map((i) => `#${i.no}`).join(" ");
  return [
    `Nampak masalah: ${list}.`,
    `Stok habis ke? Balas HABIS ${nos} (tiada stok) / ISI ${nos} (dah isi) / OK ${nos} (bukan masalah).`,
  ];
}

const STATUS_MS = { no_stock: "direkod HABIS — perlu isi/order", restocked: "selesai (dah isi)", false_alarm: "ditutup (bukan masalah)" };

/** 套用 HABIS / ISI / OK。回传要在群组讲的话。 */
export async function applyIssueCommands(db, cmds, { actor, machineName }) {
  const replies = [];
  let changed = 0;
  for (const c of cmds) {
    let targets = [];
    if (c.refs.length) {
      const { results = [] } = await db
        .prepare(`SELECT ${ISSUE_COLS} FROM machine_issues WHERE no IN (${c.refs.map(() => "?").join(",")})`)
        .bind(...c.refs)
        .all();
      targets = results.map(rowToIssue);
      const found = new Set(targets.map((t) => t.no));
      const missing = c.refs.filter((n) => !found.has(n));
      if (missing.length) replies.push(`Tiada ${missing.map((n) => `#${n}`).join(" ")}.`);
    } else {
      const { results = [] } = await db
        .prepare(`SELECT ${ISSUE_COLS} FROM machine_issues WHERE machine_id = ? AND status IN ('open', 'no_stock') ORDER BY no`)
        .bind(c.machine.machineId)
        .all();
      targets = results.map(rowToIssue).filter((i) => !c.slots.length || c.slots.includes(normSlot(i.slot)));
      if (!targets.length) replies.push(`Tiada masalah terbuka untuk ${c.machine.locationName}${c.slots.length ? ` slot ${c.slots.join(", ")}` : ""}.`);
    }
    // 已结案的不再动 —— 免得一句晚到的 HABIS 把已补好的又打开
    const live = targets.filter((t) => OUTSTANDING.includes(t.status));
    for (const t of live) {
      await db
        .prepare("UPDATE machine_issues SET status = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(c.action, nowIso(), actor, t.id)
        .run();
      changed++;
    }
    if (live.length) replies.push(`${live.map((t) => `#${t.no}`).join(" ")} ${STATUS_MS[c.action]}.`);
  }
  return { replies, changed };
}

/** 每天早上的提醒。没有未结案的就回 null（不发）。 */
export async function buildDailyReminder(db, machineName) {
  const outstanding = (await listIssues(db, { status: "outstanding" })).sort((a, b) => a.no - b.no);
  const { results: [{ n: pending = 0 } = {}] = [] } = await db
    .prepare("SELECT COUNT(*) AS n FROM expiry_records WHERE status = 'needs_review'")
    .all();
  if (!outstanding.length && !pending) return null;

  const lines = ["Peringatan pagi:"];
  const habis = outstanding.filter((i) => i.status === "no_stock");
  const open = outstanding.filter((i) => i.status === "open");
  if (habis.length) {
    lines.push(`Perlu isi / order (${habis.length}):`);
    for (const i of habis) lines.push(`- ${issueLabel(i, machineName(i))} sejak ${i.foundDate.slice(8)}/${i.foundDate.slice(5, 7)}`);
  }
  if (open.length) {
    lines.push(`Belum dijawab (${open.length}) — balas HABIS / ISI / OK:`);
    for (const i of open) lines.push(`- ${issueLabel(i, machineName(i))}`);
  }
  if (pending) lines.push(`Ella: ${pending} rekod expiry menunggu semakan di CRM.`);
  return lines.join("\n");
}
