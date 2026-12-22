import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  LayoutDashboard,
  Users,
  Zap,
  Bot,
  Send,
  History,
  QrCode,
  RefreshCw,
  Search,
  X,
  Plus,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  AlertTriangle,
  Loader2,
  Trash2,
  Pencil,
  Check,
  Play,
  Pause,
  FastForward,
  ShieldAlert,
  ChevronRight,
  BookOpen,
  Server,
  PackageX,
  ClipboardList,
} from "lucide-react";
import DailyOps from "./ops/DailyOps.jsx";

/* ------------------------------------------------------------------ */
/*  Storage keys — everything merged into three keys, never one per row */
/* ------------------------------------------------------------------ */
const KEY_MAIN = "rasa-crm:main"; // { customers }
const KEY_LOG = "rasa-crm:log"; // { activities }
const KEY_APPS = "rasa-crm:apps"; // { ai, automation, campaigns }

/* ------------------------------- model ---------------------------- */

const STAGES = [
  { id: "new", label: "New", hint: "Just came in, no details collected yet" },
  { id: "awaiting_data", label: "Awaiting details", hint: "Form sent, waiting for customer" },
  { id: "verifying", label: "Verifying", hint: "Check machine system + FINEXUS" },
  { id: "pending_remote", label: "Awaiting remote drop", hint: "Handed to staff, waiting for remote drop" },
  { id: "remote_done", label: "Remote drop done", hint: "Check if customer received it" },
  { id: "awaiting_next_visit", label: "Awaiting next visit", hint: "Customer not on site, will come back" },
  { id: "refund_check", label: "Refund check", hint: "Ask customer to check auto refund" },
  { id: "escalated", label: "Escalated to staff", hint: "AI stops auto-replying" },
  { id: "dormant", label: "Dormant", hint: "No reply for 7 days, follow-up paused" },
  { id: "closed", label: "Closed", hint: "Completed or refunded" },
];
const STAGE_MAP = Object.fromEntries(STAGES.map((s) => [s.id, s]));
const QUIET_STAGES = ["dormant", "closed"]; // 不进逾期名单

const PRIORITIES = [
  { id: "high", label: "High" },
  { id: "medium", label: "Medium" },
  { id: "low", label: "Low" },
];

const MACHINE_STATUS = [
  { id: "unknown", label: "Not checked" },
  { id: "delivered", label: "Delivered" },
  { id: "pending", label: "Pending" },
  { id: "faulty", label: "Faulty" },
];

const FINEXUS_STATUS = [
  { id: "unknown", label: "Not checked" },
  { id: "captured", label: "Captured" },
  { id: "void", label: "Void" },
  { id: "reverse", label: "Reverse" },
  { id: "refunded", label: "Refunded" },
];

const CONTACT_TYPES = [
  { id: "customer", label: "Customer" },
  { id: "supplier", label: "Supplier" },
  { id: "wholesale", label: "Wholesale" },
];

const BULK_LIMIT = 200;
const PAGE_SIZE = 50;

/* ------------------------------ helpers --------------------------- */

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function todayStr(d = new Date()) {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 10);
}
function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return todayStr(d);
}
function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${todayStr(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const isOverdue = (c) =>
  !!c.nextFollowUpDate && c.nextFollowUpDate <= todayStr() && !QUIET_STAGES.includes(c.stage);
const isDueToday = (c) =>
  c.nextFollowUpDate === todayStr() && !QUIET_STAGES.includes(c.stage);

const VIEWS = {
  needs_reply: { label: "Needs reply", test: (c) => c.needsReply && !QUIET_STAGES.includes(c.stage) },
  awaiting_payment: {
    label: "Payment to verify",
    test: (c) => c.finexusStatus === "unknown" && !QUIET_STAGES.includes(c.stage),
  },
  overdue: { label: "Follow-up overdue", test: isOverdue },
  due_today: { label: "Due today", test: isDueToday },
  aftercare: { label: "Aftercare", test: (c) => c.stage === "remote_done" },
  high_priority: {
    label: "High priority",
    test: (c) => c.priority === "high" && !QUIET_STAGES.includes(c.stage),
  },
};

/* --------------------------- demo data ---------------------------- */

const DEMO_NAMES = [
  "Nurul Aisyah", "Tan Wei Ming", "Muhammad Faiz", "Priya Devi", "Lim Siew Ling",
  "Ahmad Zulkifli", "Chong Kah Yee", "Siti Nurhaliza", "Ravi Kumar", "Wong Jia Hui",
  "Amirul Hakim", "Ong Mei Chen", "Hafiz Rahman", "Kavitha Rajan", "Lee Chun Kit",
  "Farah Adilah", "Goh Wen Xuan", "Syafiq Danial", "Tang Li Wen", "Nadia Izzati",
];
const DEMO_LOCATIONS = [
  "Kolej Vokasional Setapak", "Hospital Selayang Lobby", "Pusat Bandar Puchong",
  "UiTM Shah Alam Blok C", "Stesen LRT Kelana Jaya", "Kilang Sunway Damansara",
  "SMK Taman Melawati", "Klinik Kesihatan Kepong",
];
/* 系统自动加的标签在资料库里是中文（自动化靠它比对），只在画面上换成英文 */
const TAG_LABEL = { 新讯息: "New message", 待补号码: "Number needed", 暱称待确认: "Nickname to confirm" };
const tagText = (t) => TAG_LABEL[t] || t;

const DEMO_TAGS = ["Regular", "Machine often faulty", "Staff canteen", "Night shift", "First complaint"];

function makeDemo(n = 20) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const stage = STAGES[Math.floor(Math.random() * STAGES.length)].id;
    const quiet = QUIET_STAGES.includes(stage);
    const amount = (Math.floor(Math.random() * 12) + 2) * 0.5 + 1;
    out.push({
      id: uid(),
      name: DEMO_NAMES[i % DEMO_NAMES.length],
      whatsapp: "+601" + (Math.floor(Math.random() * 9) + 1) + String(Math.floor(Math.random() * 9000000) + 1000000),
      locationName: DEMO_LOCATIONS[Math.floor(Math.random() * DEMO_LOCATIONS.length)],
      machineId: "RFH-" + String(Math.floor(Math.random() * 400) + 100),
      itemNo: String(Math.floor(Math.random() * 40) + 11),
      receiptDate: addDays(-Math.floor(Math.random() * 9)),
      receiptTime: `${String(Math.floor(Math.random() * 13) + 8).padStart(2, "0")}:${String(Math.floor(Math.random() * 60)).padStart(2, "0")}`,
      receiptAmount: amount.toFixed(2),
      machineStatus: MACHINE_STATUS[Math.floor(Math.random() * MACHINE_STATUS.length)].id,
      finexusStatus: FINEXUS_STATUS[Math.floor(Math.random() * FINEXUS_STATUS.length)].id,
      stage,
      priority: quiet ? "low" : PRIORITIES[Math.floor(Math.random() * PRIORITIES.length)].id,
      tags: Math.random() > 0.55 ? [DEMO_TAGS[Math.floor(Math.random() * DEMO_TAGS.length)]] : [],
      notes: "",
      contactType: Math.random() > 0.92 ? "supplier" : "customer",
      broadcastOptIn: false,
      needsReply: !quiet && Math.random() > 0.55,
      nextFollowUpDate: quiet ? "" : addDays(Math.floor(Math.random() * 7) - 3),
      followUpCount: Math.floor(Math.random() * 3),
      lastInteractionAt: new Date(Date.now() - Math.random() * 9 * 864e5).toISOString(),
      createdAt: new Date(Date.now() - Math.random() * 20 * 864e5).toISOString(),
      updatedAt: new Date().toISOString(),
      timeline: [
        {
          id: uid(),
          at: new Date(Date.now() - Math.random() * 9 * 864e5).toISOString(),
          by: "System",
          type: "message",
          text: "Customer message: saya dah bayar tapi barang tak keluar",
        },
      ],
    });
  }
  return out;
}

function blankCustomer() {
  return {
    id: uid(),
    name: "",
    whatsapp: "",
    locationName: DEMO_LOCATIONS[0],
    machineId: "",
    itemNo: "",
    receiptDate: "",
    receiptTime: "",
    receiptAmount: "",
    machineStatus: "unknown",
    finexusStatus: "unknown",
    stage: "new",
    priority: "medium",
    tags: [],
    notes: "",
    contactType: "customer",
    broadcastOptIn: false,
    needsReply: true,
    nextFollowUpDate: addDays(1),
    followUpCount: 0,
    lastInteractionAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    timeline: [],
  };
}

/* ------------------- AI 知识 / 自动化 / 群发 预设 ------------------ */

const DEFAULT_AI = {
  product: `Rasa Foodhub — Malaysia NO 1 Malaysia delight vending machine brand.
售后服务对象：已付款但机器没出货的顾客。

处理资料：Name、Location Name、Machine ID（萤幕左侧）、Item no、Transaction receipt。
机器系统状态：delivered / pending / faulty。
FINEXUS 付款闸道状态：captured / void / reverse / refunded。

工作时间 MON–FRI 8AM–6PM，SAT–SUN OFFDAY。`,
  replyRules: `语气亲切、中英夹夹、少量 emoji，最多 2–3 句。
先谢谢顾客联络，不解释系统内部细节。
资料不齐时，只问缺的那几项，不要整张表重发。
收到 payment / paid / byr / bayar 之类的字，就发收集资料的表格。
非工作时间要说明回覆会慢，但一定会跟进。`,
  salesRules: `售后为主，不主动推销。
个案结束时才用一句感谢 + 欢迎再来。
不谈折扣、不谈补偿金额、不承诺退款时间。
价格、库存、健康或成分声明一律不自己回答。`,
  toneExamples: `a-Hi, Thank you for your message ☺️

*Please fill in the form if you have make payment but item failed to disburse*

Name :
Location :
ID Machine ( Shown on the screen left side) :
Item no :

Send us your *TRANSACTION RECEIPT*

We may response slower after *WORKING HOUR* but we promise never leave you behind. TQ for your patient 🙏❤️

*MON - FRI 8AM - 6PM*
*SAT - SUN OFFDAY*

b-You may give me a call if you need my immediately response.

c-Thank you for your supporting! We look forward to see you again! ❤️`,
};

const AI_BLOCKS = [
  { key: "product", label: "Product knowledge" },
  { key: "replyRules", label: "Reply rules" },
  { key: "salesRules", label: "Sales rules" },
  { key: "toneExamples", label: "Tone examples" },
];

/** 命中就不呼叫 AI，直接转真人 */
const ESCALATION_RULES = [
  {
    id: "refund_again",
    label: "Customer asks for refund again",
    words: ["refund", "duit balik", "balik duit", "pulangkan", "退款", "退钱", "还钱", "chargeback"],
  },
  {
    id: "not_returning",
    label: "Customer will not return to the location",
    words: ["tak akan datang", "tak datang lagi", "not coming back", "won't be back", "wont be back",
      "last day", "dah pindah", "pindah", "moved out", "不会再去", "不会再来", "已经离开", "太远"],
  },
  {
    id: "quality",
    label: "Product quality issue / expired",
    words: ["expired", "expiry", "basi", "busuk", "rosak", "moldy", "mould", "mold", "stale",
      "sakit perut", "food poison", "过期", "发霉", "坏了", "变质", "吃了不舒服"],
  },
];

/** 知识库没写的题目，AI 不准猜 */
const UNKNOWN_TOPICS = {
  id: "unknown_topic",
  label: "Not covered in product knowledge (price / stock / health claims)",
  words: ["price", "harga", "berapa ringgit", "how much", "discount", "diskaun", "promo",
    "stock", "sold out", "habis", "restock", "halal", "sugar", "calorie", "kalori",
    "allergy", "alergi", "健康", "成分", "价格", "多少钱", "库存", "补货", "折扣"],
};
const UNKNOWN_REPLY = "这个我帮你问一下，稍后回覆你 🙏";

function checkEscalation(text) {
  const t = (text || "").toLowerCase();
  for (const r of ESCALATION_RULES) {
    const w = r.words.find((x) => t.includes(x));
    if (w) return { hit: true, kind: "human", rule: r, matched: w };
  }
  const u = UNKNOWN_TOPICS.words.find((x) => t.includes(x));
  if (u) return { hit: true, kind: "unknown", rule: UNKNOWN_TOPICS, matched: u };
  return { hit: false };
}

const DEFAULT_FLOWS = [
  {
    id: "flow_main",
    name: "Customer Services main flow",
    status: "enabled",
    steps: [
      { id: "s1", title: "Intake", message: "Hi, Thank you for your message ☺️", options: ["Customer message", "Customer call"] },
      { id: "s2", title: "Collect Data", message: "请提供 Name / Location / Machine ID / Item no，并附上 TRANSACTION RECEIPT。", options: ["Details complete", "Details missing → Follow Up"] },
      { id: "s3", title: "Summaries", message: "扫描收据，读出 date / time / amount，整理成个案摘要。", options: ["Readable", "Unclear → ask to retake"] },
      { id: "s4", title: "Verification", message: "对机器系统（delivered / pending / faulty）与 FINEXUS 状态。", options: ["captured", "void / reverse / refunded"] },
      { id: "s5", title: "Captured → Customer on site?", message: "请问你现在还在机器旁边吗？", options: ["On site → staff does remote drop", "Not there but coming back → Awaiting next visit", "Not coming back → staff handles refund"] },
      { id: "s6", title: "Remote Done follow-up", message: "已帮你重新出货，请问有拿到东西了吗？", options: ["Received → close case", "Not received → hand to staff"] },
      { id: "s7", title: "Closing greeting", message: "Thank you for your supporting! We look forward to see you again! ❤️", options: ["END"] },
    ],
  },
  {
    id: "flow_refund",
    name: "Void / Refund check flow",
    status: "draft",
    steps: [
      { id: "r1", title: "Ask customer to check auto refund", message: "系统显示这笔款项没有成功扣款，请帮忙查看银行有没有自动退款 🙏", options: ["Refunded", "Not refunded yet"] },
      { id: "r2", title: "Check refund screenshot", message: "可以传退款的截图给我们核对吗？", options: ["Screenshot correct → close case", "Screenshot unclear → ask to resend"] },
      { id: "r3", title: "Closing greeting", message: "Thank you for your supporting! We look forward to see you again! ❤️", options: ["END"] },
    ],
  },
];

const DEFAULT_KEYWORD_RULES = [
  {
    id: "kw_payment",
    name: "Payment keyword → send details form",
    keywords: ["payment", "paid", "byr", "bayar"],
    reply: DEFAULT_AI.toneExamples.split("b-You may")[0].replace(/^a-/, "").trim(),
    enabled: true,
    delayMinutes: 2,
    dailyCap: 200,
    lastRunAt: "",
    runsToday: 0,
  },
  {
    id: "kw_back",
    name: "“I’m back” keyword → resume old case",
    keywords: ["back", "sampai", "here", "ready", "dah sampai", "arrived", "到了", "我来了"],
    reply: "收到！我们查到你之前的个案了，马上帮你安排出货，请在机器前稍等一下 🙏",
    enabled: true,
    delayMinutes: 0,
    dailyCap: 200,
    lastRunAt: "",
    runsToday: 0,
  },
];

const DEFAULT_APPS = {
  ai: { ...DEFAULT_AI, draftStats: { used: 0, edited: 0, rejected: 0 } },
  automation: {
    masterEnabled: false,
    flows: DEFAULT_FLOWS,
    keywordRules: DEFAULT_KEYWORD_RULES,
    runLog: [],
  },
  campaigns: [],
};

/* --------------------------- Claude 呼叫 -------------------------- */

async function callClaude(system, userText) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 1000,
      system,
      messages: [{ role: "user", content: userText }],
    }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  const text = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!text) throw new Error("Empty reply");
  return text;
}

function buildSystem(ai, customer) {
  return `你是 Rasa Foodhub 的售后客服助理，负责处理「已付款但机器没出货」的顾客。

# 产品知识
${ai.product}

# 回覆规则
${ai.replyRules}

# 销售规则
${ai.salesRules}

# 语气范例（模仿这些的语气，不要照抄）
${ai.toneExamples}

# 硬规定
- 最多 2–3 句。
- 只能用上面「产品知识」里写到的资讯。价格、库存、健康或成分声明一律回「${UNKNOWN_REPLY}」，绝对不可以自己猜或推测。
- 遇到再次要求退款、顾客不会再回同一地点、产品品质或过期，只回一句感谢，然后交给真人。
${customer ? `\n# 这位顾客的个案\n姓名：${customer.name}\n地点：${customer.locationName}\nMachine ID：${customer.machineId}\nItem no：${customer.itemNo}\n目前阶段：${STAGE_MAP[customer.stage]?.label}\n机器系统：${customer.machineStatus}\nFINEXUS：${customer.finexusStatus}` : ""}

只输出要发给顾客的讯息本身，不要加任何说明或引号。`;
}

/* ---------------------------- UI atoms ---------------------------- */

const cx = (...a) => a.filter(Boolean).join(" ");

function Pill({ children, tone = "slate" }) {
  const tones = {
    slate: "bg-slate-100 text-slate-700",
    green: "bg-emerald-100 text-emerald-800",
    amber: "bg-amber-100 text-amber-800",
    red: "bg-red-100 text-red-700",
    teal: "bg-teal-100 text-teal-800",
  };
  return (
    <span className={cx("inline-block rounded px-2 py-0.5 text-xs font-medium", tones[tone])}>
      {children}
    </span>
  );
}

function stageTone(id) {
  if (id === "escalated") return "red";
  if (["pending_remote", "refund_check"].includes(id)) return "amber";
  if (id === "closed") return "green";
  if (QUIET_STAGES.includes(id)) return "slate";
  return "teal";
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputCls =
  "w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600";

function Btn({ children, onClick, variant = "default", disabled, className }) {
  const v = {
    default: "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50",
    primary: "bg-teal-700 text-white hover:bg-teal-800",
    ghost: "text-slate-600 hover:bg-slate-100",
    danger: "border border-red-300 text-red-700 hover:bg-red-50",
  }[variant];
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "rounded px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
        v,
        className
      )}
    >
      {children}
    </button>
  );
}

/* =================================================================== */

export default function App() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [customers, setCustomers] = useState([]);
  const [activities, setActivities] = useState([]);
  // 身分与角色一律来自伺服器（/api/me），不再由前端自己选
  const [identity, setIdentity] = useState(null);
  const [authError, setAuthError] = useState("");
  const [apps, setApps] = useState(DEFAULT_APPS);
  const [page, setPage] = useState("overview");
  const [pipelineStage, setPipelineStage] = useState("all");
  const [pipelineView, setPipelineView] = useState("all");
  const [toast, setToast] = useState("");

  const actorRef = useRef(identity);
  actorRef.current = identity || { email: "", name: "unknown", role: "staff" };

  /* ---------------------------- load ---------------------------- */
  useEffect(() => {
    let alive = true;
    (async () => {
      // 先确认身分。Cloudflare Access 的 JWT 由 worker 验证，前端只收结果。
      try {
        const r = await fetch("/api/me", { credentials: "include" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const data = await r.json();
        if (!data.ok || !data.user) throw new Error("No user in the response");
        if (!alive) return;
        setIdentity({ ...data.user, isAdmin: data.user.role === "admin" });
      } catch (e) {
        if (!alive) return;
        setAuthError("Could not get your login. Refresh the page to log in again through Cloudflare Access. If it keeps failing, open /api/authcheck to see why.");
        setLoading(false);
        return;
      }

      let main = null;
      let log = null;
      try {
        const r = await window.storage.get(KEY_MAIN);
        main = r ? JSON.parse(r.value) : null;
      } catch (e) {
        main = null; // 第一次使用，没有资料是正常的
      }
      try {
        const r = await window.storage.get(KEY_LOG);
        log = r ? JSON.parse(r.value) : null;
      } catch (e) {
        log = null;
      }
      let appData = null;
      try {
        const r = await window.storage.get(KEY_APPS);
        appData = r ? JSON.parse(r.value) : null;
      } catch (e) {
        appData = null;
      }
      if (!alive) return;
      if (main) {
        setCustomers(main.customers || []);
      }
      if (log) setActivities(log.activities || []);
      if (appData) {
        setApps({
          ai: { ...DEFAULT_APPS.ai, ...(appData.ai || {}) },
          automation: { ...DEFAULT_APPS.automation, ...(appData.automation || {}) },
          campaigns: appData.campaigns || [],
        });
      }
      setLoading(false);
    })().catch((e) => {
      if (!alive) return;
      setLoadError("Could not load data, so the screen is showing blank data. Refresh and try again.");
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  /* ---------------------------- save ---------------------------- */
  const saveTimer = useRef(null);
  useEffect(() => {
    if (loading) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        await window.storage.set(KEY_MAIN, JSON.stringify({ customers }));
      } catch (e) {
        // 冲突不是「重试一下就好」的错误 —— 别人已经改过这笔，
        // 你手上的版本是旧的，只能重新载入。所以讯息要讲清楚是谁、
        // 而且不能两秒就消失，要留着直到他处理。
        setToast(
          e && e.code === "conflict"
            ? { text: e.message, tone: "conflict", sticky: true }
            : "Save failed. Your last change may not be saved."
        );
      }
    }, 400);
    return () => clearTimeout(saveTimer.current);
  }, [customers, loading]);

  const appsTimer = useRef(null);
  useEffect(() => {
    if (loading) return;
    clearTimeout(appsTimer.current);
    appsTimer.current = setTimeout(async () => {
      try {
        await window.storage.set(KEY_APPS, JSON.stringify(apps));
      } catch (e) {
        setToast(
          e && e.code === "conflict"
            ? { text: e.message, tone: "conflict", sticky: true }
            : "Could not save settings. Your last change may not be saved."
        );
      }
    }, 400);
    return () => clearTimeout(appsTimer.current);
  }, [apps, loading]);

  const logTimer = useRef(null);
  useEffect(() => {
    if (loading) return;
    clearTimeout(logTimer.current);
    logTimer.current = setTimeout(async () => {
      try {
        await window.storage.set(KEY_LOG, JSON.stringify({ activities }));
      } catch (e) {
        /* 活动纪录存不下不挡使用 */
      }
    }, 400);
    return () => clearTimeout(logTimer.current);
  }, [activities, loading]);

  // toast 可以是一个字串（大部分呼叫端都这样用），
  // 也可以是 { text, tone, sticky } —— sticky 的不会自己消失。
  const toastInfo = toast
    ? typeof toast === "string"
      ? { text: toast, tone: "info", sticky: false }
      : toast
    : null;

  useEffect(() => {
    if (!toastInfo || toastInfo.sticky) return;
    const t = setTimeout(() => setToast(""), 2600);
    return () => clearTimeout(t);
  }, [toast, toastInfo]);

  /* ------------------- 唯一的活动纪录写入点 -------------------- */
  const logActivity = useCallback((action, target, description) => {
    const a = actorRef.current;
    setActivities((prev) =>
      [
        {
          id: uid(),
          at: new Date().toISOString(),
          actor: a.name,
          role: a.role,
          action,
          target,
          description,
        },
        ...prev,
      ].slice(0, 800)
    );
  }, []);

  /* ------------------------- 资料操作 --------------------------- */

  const touch = (c) => ({ ...c, updatedAt: new Date().toISOString() });

  const pushTimeline = (c, type, text) => ({
    ...c,
    timeline: [
      { id: uid(), at: new Date().toISOString(), by: actorRef.current.name, type, text },
      ...(c.timeline || []),
    ],
  });

  /** 阶段变更的唯一入口：写时间轴 + 冷线索/已结束时清掉跟进 */
  const applyStage = (c, nextStage) => {
    if (c.stage === nextStage) return c;
    const from = STAGE_MAP[c.stage]?.label || c.stage;
    const to = STAGE_MAP[nextStage]?.label || nextStage;
    let next = pushTimeline(
      { ...c, stage: nextStage },
      "stage",
      `Stage changed from “${from}” to “${to}”`
    );
    if (QUIET_STAGES.includes(nextStage)) {
      next = { ...next, nextFollowUpDate: "", priority: "low", needsReply: false };
    }
    return touch(next);
  };

  const addCustomer = (data) => {
    const c = touch({ ...blankCustomer(), ...data });
    setCustomers((p) => [c, ...p]);
    logActivity("Add customer", c.name || c.whatsapp || "Unnamed", `Case created, stage “${STAGE_MAP[c.stage].label}”`);
    return c;
  };

  const updateCustomer = (id, patch, logDesc) => {
    setCustomers((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        let next = { ...c, ...patch };
        if (patch.stage && patch.stage !== c.stage) next = applyStage(c, patch.stage);
        else next = touch(next);
        return next;
      })
    );
    const c = customers.find((x) => x.id === id);
    if (patch.stage && c && patch.stage !== c.stage) {
      logActivity(
        "Change stage",
        c.name || c.whatsapp,
        `Stage changed from “${STAGE_MAP[c.stage]?.label}” to “${STAGE_MAP[patch.stage]?.label}”`
      );
    } else if (logDesc) {
      logActivity("Edit customer", c?.name || "Customer", logDesc);
    }
  };

  const addTimelineNote = (id, text) => {
    setCustomers((prev) =>
      prev.map((c) => (c.id === id ? touch(pushTimeline(c, "note", text)) : c))
    );
    const c = customers.find((x) => x.id === id);
    logActivity("Add note", c?.name || "Customer", text.slice(0, 60));
  };

  /** 群发模拟写纪录，不重复灌爆团队活动 */
  const silentTimeline = (id, text) => {
    setCustomers((prev) =>
      prev.map((c) => (c.id === id ? touch(pushTimeline(c, "campaign", text)) : c))
    );
  };

  /** 自动化执行纪录：success 绿 / fail 红 / shadow 灰 */
  const pushRun = (entry) => {
    setApps((a) => ({
      ...a,
      automation: {
        ...a.automation,
        runLog: [
          { id: uid(), at: new Date().toISOString(), ...entry },
          ...a.automation.runLog,
        ].slice(0, 50),
      },
    }));
  };

  const bulkApply = (ids, patch, label) => {
    const capped = ids.slice(0, BULK_LIMIT);
    setCustomers((prev) =>
      prev.map((c) => {
        if (!capped.includes(c.id)) return c;
        if (patch.stage) return applyStage(c, patch.stage);
        if (patch.addTag) {
          const tags = Array.from(new Set([...(c.tags || []), patch.addTag]));
          return touch(pushTimeline({ ...c, tags }, "system", `Bulk: added tag “${patch.addTag}”`));
        }
        return touch(pushTimeline({ ...c, ...patch }, "system", `Bulk: ${label}`));
      })
    );
    logActivity("Bulk action", `${capped.length} customers`, label);
  };

  const seedDemo = () => {
    const demo = makeDemo(20);
    setCustomers((p) => [...demo, ...p]);
    logActivity("Add customer", "Demo data", "Created 20 demo cases");
    setToast("Added 20 demo records");
  };

  const resetAll = async () => {
    if (!window.confirm("Delete ALL customers, records and settings? This cannot be undone.")) return;
    setCustomers([]);
    setActivities([]);
    setApps(DEFAULT_APPS);
    try {
      await window.storage.delete(KEY_MAIN);
      await window.storage.delete(KEY_LOG);
      await window.storage.delete(KEY_APPS);
      setToast("Cleared. You can start again");
    } catch (e) {
      setToast("The screen was cleared, but the saved data could not be deleted.");
    }
  };

  const gotoPipeline = (view) => {
    setPipelineView(view);
    setPipelineStage("all");
    setPage("pipeline");
  };

  /* --------------------------- 机器清单 --------------------------- */

  // 35 台机，一次拿完。顾客页的 Machine ID 下拉与「机器清单」页共用这一份。
  const [machines, setMachines] = useState([]);
  const loadMachines = useCallback(async () => {
    try {
      const res = await fetch("/api/machines", { cache: "no-store" });
      const data = await res.json();
      if (data.ok) setMachines(data.machines);
    } catch {
      /* 读不到就是空清单：Machine ID 会退回自由输入，不挡人做事 */
    }
  }, []);
  useEffect(() => { loadMachines(); }, [loadMachines]);

  /* ------------------------- 导航与权限 ------------------------- */
  const isAdmin = identity?.role === "admin";
  const NAV = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "pipeline", label: "Lead Pipeline", icon: Users },
    { id: "automation", label: "Automation & testing", icon: Zap },
    { id: "ai", label: "AI assistant", icon: Bot },
    { id: "campaign", label: "Campaigns", icon: Send },
    { id: "ops", label: "Daily Operations", icon: ClipboardList },
    { id: "expiry", label: "Expiry", icon: PackageX },
    { id: "activity", label: "Team activity", icon: History, adminOnly: true },
    { id: "wa", label: "WhatsApp connection", icon: QrCode, adminOnly: true },
    { id: "playbook", label: "Reply playbook", icon: BookOpen, adminOnly: true },
    { id: "machines", label: "Machine list", icon: Server, adminOnly: true },
  ];
  const visibleNav = NAV.filter((n) => !n.adminOnly || isAdmin);

  useEffect(() => {
    if (["activity", "wa", "playbook", "machines"].includes(page) && !isAdmin) setPage("overview");
  }, [page, isAdmin]);

  if (authError) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto mb-2 h-6 w-6 text-amber-600" />
          <div className="font-medium text-amber-900">Could not confirm your login</div>
          <p className="mt-1 text-sm text-amber-800">{authError}</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50">
        <div className="flex items-center gap-3 text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span className="text-sm">Loading data…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* 身分列 */}
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded bg-teal-700 text-xs font-bold text-white">
            R
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">Rasa Foodhub</div>
            <div className="text-[11px] text-slate-500">After-Sale CRM</div>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-slate-500">Logged in: </span>
          <span className="text-sm font-medium">{identity?.name}</span>
          <span className="font-mono text-xs text-slate-400">{identity?.email}</span>
          {/* 角色由 users 表决定，画面上不能改 */}
          <span
            className={cx(
              "rounded px-2 py-0.5 text-xs font-medium",
              isAdmin ? "bg-teal-50 text-teal-700" : "bg-slate-100 text-slate-600"
            )}
            title="Your role is set in the users table and cannot be changed here"
          >
            {identity?.role}
          </span>
        </div>
      </header>

      {loadError && (
        <div className="flex items-center gap-2 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4" /> {loadError}
        </div>
      )}

      <div className="flex flex-1 flex-col md:flex-row">
        {/* 导航 */}
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-white p-2 md:w-56 md:flex-col md:overflow-visible md:border-b-0 md:border-r">
          {visibleNav.map((n) => {
            const Icon = n.icon;
            const active = page === n.id;
            return (
              <button
                key={n.id}
                onClick={() => setPage(n.id)}
                className={cx(
                  "flex shrink-0 items-center gap-2 rounded px-3 py-2 text-sm font-medium transition",
                  active ? "bg-teal-700 text-white" : "text-slate-600 hover:bg-slate-100"
                )}
              >
                <Icon className="h-4 w-4" />
                <span className="whitespace-nowrap">{n.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 主内容 */}
        <main className="min-w-0 flex-1 p-4">
          {page === "overview" && (
            <Overview customers={customers} onJump={gotoPipeline} onSeed={seedDemo} />
          )}
          {page === "pipeline" && (
            <Pipeline
              customers={customers}
              stage={pipelineStage}
              setStage={setPipelineStage}
              view={pipelineView}
              setView={setPipelineView}
              addCustomer={addCustomer}
              updateCustomer={updateCustomer}
              addTimelineNote={addTimelineNote}
              bulkApply={bulkApply}
              seedDemo={seedDemo}
              setToast={setToast}
              machines={machines}
            />
          )}
          {page === "automation" && (
            <Automation
              apps={apps}
              setApps={setApps}
              customers={customers}
              logActivity={logActivity}
              pushRun={pushRun}
              setToast={setToast}
            />
          )}
          {page === "ai" && (
            <AiAssistant
              apps={apps}
              setApps={setApps}
              customers={customers}
              logActivity={logActivity}
              addTimelineNote={addTimelineNote}
              setToast={setToast}
            />
          )}
          {page === "campaign" && (
            <Campaigns
              apps={apps}
              setApps={setApps}
              customers={customers}
              logActivity={logActivity}
              silentTimeline={silentTimeline}
              setToast={setToast}
            />
          )}
          {page === "activity" &&
            (isAdmin ? (
              <Activity activities={activities} />
            ) : (
              <Blocked />
            ))}
          {page === "wa" && (isAdmin ? <WhatsAppLink /> : <Blocked />)}
          {page === "playbook" && (isAdmin ? <Playbook setToast={setToast} /> : <Blocked />)}
          {page === "machines" && (isAdmin ? <Machines machines={machines} reload={loadMachines} setToast={setToast} /> : <Blocked />)}
          {page === "ops" && <DailyOps isAdmin={isAdmin} setToast={setToast} />}
          {page === "expiry" && <Expiry machines={machines} isAdmin={isAdmin} setToast={setToast} />}
        </main>
      </div>

      {/* 底部 */}
      <footer className="flex items-center justify-between border-t border-slate-200 bg-white px-4 py-2 text-[11px] text-slate-400">
        <span className="font-mono">
          {customers.length} customers · {activities.length} log entries
        </span>
        {isAdmin && (<button
          onClick={resetAll}
          className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-400 hover:bg-red-50 hover:text-red-600"
        >
          <Trash2 className="h-3 w-3" /> resetAll
        </button>)}
      </footer>

      {toastInfo && (
        <div
          className={cx(
            "fixed bottom-14 left-1/2 z-50 -translate-x-1/2 rounded px-4 py-2 text-sm shadow-lg",
            toastInfo.tone === "conflict"
              ? "flex max-w-xl items-start gap-3 border border-red-300 bg-red-50 text-red-900"
              : "bg-slate-900 text-white"
          )}
        >
          {toastInfo.tone === "conflict" && (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          )}
          <span>{toastInfo.text}</span>
          {toastInfo.sticky && (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded bg-red-700 px-2 py-1 text-xs font-medium text-white hover:bg-red-800"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={() => setToast("")}
                className="rounded p-1 text-red-700 hover:bg-red-100"
                aria-label="Close"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* ============================== Overview =========================== */

function Overview({ customers, onJump, onSeed }) {
  const counts = useMemo(() => {
    const o = {};
    Object.entries(VIEWS).forEach(([k, v]) => {
      o[k] = customers.filter(v.test).length;
    });
    return o;
  }, [customers]);

  const worklist = useMemo(() => {
    const score = (c) => {
      let s = 0;
      if (isOverdue(c)) s += 40;
      if (isDueToday(c)) s += 25;
      if (c.needsReply) s += 30;
      if (c.priority === "high") s += 20;
      if (c.stage === "escalated") s += 35;
      if (c.stage === "pending_remote") s += 15;
      if (c.stage === "remote_done") s += 10;
      return s;
    };
    return customers
      .filter((c) => !QUIET_STAGES.includes(c.stage))
      .map((c) => ({ c, s: score(c) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 15);
  }, [customers]);

  const tones = {
    needs_reply: "border-l-teal-600",
    awaiting_payment: "border-l-sky-600",
    overdue: "border-l-red-600",
    due_today: "border-l-amber-600",
    aftercare: "border-l-emerald-600",
    high_priority: "border-l-violet-600",
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">What needs attention today</h1>
        <p className="text-sm text-slate-500">Click any card to open that list in the Pipeline.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {Object.entries(VIEWS).map(([k, v]) => (
          <button
            key={k}
            onClick={() => onJump(k)}
            className={cx(
              "rounded border border-l-4 border-slate-200 bg-white p-4 text-left transition hover:border-slate-300 hover:shadow-sm",
              tones[k]
            )}
          >
            <div className="font-mono text-2xl font-semibold tabular-nums">{counts[k]}</div>
            <div className="mt-1 text-sm text-slate-600">{v.label}</div>
          </button>
        ))}
      </div>

      <section className="rounded border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold">Today's priority list</h2>
          <span className="font-mono text-xs text-slate-400">{worklist.length} items</span>
        </div>
        {worklist.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            <p>No cases to handle today.</p>
            <button onClick={onSeed} className="mt-3 text-teal-700 underline">
              Create 20 demo records to try
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {worklist.map(({ c }) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
                <span className="font-medium">{c.name || "Unnamed"}</span>
                <span className="font-mono text-xs text-slate-400">{c.machineId}</span>
                <Pill tone={stageTone(c.stage)}>{STAGE_MAP[c.stage]?.label}</Pill>
                {c.needsReply && <Pill tone="teal">Needs reply</Pill>}
                {isOverdue(c) && <Pill tone="red">Overdue {c.nextFollowUpDate}</Pill>}
                {c.priority === "high" && <Pill tone="amber">High priority</Pill>}
                <span className="ml-auto font-mono text-xs text-slate-400">{c.locationName}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ============================== Pipeline =========================== */

function Pipeline({
  customers, stage, setStage, view, setView,
  addCustomer, updateCustomer, addTimelineNote, bulkApply, seedDemo, setToast,
  machines = [],
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState({ key: "updatedAt", dir: "desc" });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [showNew, setShowNew] = useState(false);

  const stageCounts = useMemo(() => {
    const o = { all: customers.length };
    STAGES.forEach((s) => (o[s.id] = 0));
    customers.forEach((c) => (o[c.stage] = (o[c.stage] || 0) + 1));
    return o;
  }, [customers]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let rows = customers;
    if (stage !== "all") rows = rows.filter((c) => c.stage === stage);
    if (view !== "all" && VIEWS[view]) rows = rows.filter(VIEWS[view].test);
    if (needle) {
      rows = rows.filter((c) =>
        [c.name, c.whatsapp, c.machineId, c.locationName, c.itemNo, (c.tags || []).flatMap((t) => [t, tagText(t)]).join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(needle)
      );
    }
    const dir = sort.dir === "asc" ? 1 : -1;
    const pOrder = { high: 0, medium: 1, low: 2 };
    return [...rows].sort((a, b) => {
      let av, bv;
      if (sort.key === "priority") {
        av = pOrder[a.priority] ?? 9;
        bv = pOrder[b.priority] ?? 9;
      } else if (sort.key === "stage") {
        av = STAGES.findIndex((s) => s.id === a.stage);
        bv = STAGES.findIndex((s) => s.id === b.stage);
      } else if (sort.key === "receiptAmount") {
        av = Number(a.receiptAmount) || -1;
        bv = Number(b.receiptAmount) || -1;
      } else {
        av = (a[sort.key] || "").toString().toLowerCase();
        bv = (b[sort.key] || "").toString().toLowerCase();
      }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
  }, [customers, stage, view, q, sort]);

  useEffect(() => setLimit(PAGE_SIZE), [stage, view, q, sort]);

  const shown = filtered.slice(0, limit);
  const open = customers.find((c) => c.id === openId) || null;

  const toggle = (id) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= BULK_LIMIT ? (setToast(`You can select up to ${BULK_LIMIT} at a time`), s) : [...s, id]));

  const selectAllShown = () => {
    const ids = shown.map((c) => c.id).slice(0, BULK_LIMIT);
    if (shown.length > BULK_LIMIT) setToast(`Only the first ${BULK_LIMIT} were selected (bulk limit)`);
    setSelected(ids);
  };

  const sortBtn = (key, label) => (
    <button
      onClick={() =>
        setSort((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" }))
      }
      className="flex items-center gap-1 hover:text-slate-900"
    >
      {label}
      {sort.key === key &&
        (sort.dir === "asc" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h1 className="text-lg font-semibold">Lead Pipeline</h1>
          <p className="text-sm text-slate-500">Click a stage card to filter the list below.</p>
        </div>
        <div className="ml-auto flex gap-2">
          <Btn onClick={seedDemo}>Create 20 demo records</Btn>
          <Btn variant="primary" onClick={() => setShowNew(true)}>
            <Plus className="mr-1 inline h-4 w-4" />Add customer
          </Btn>
        </div>
      </div>

      {/* 阶段卡片 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <StageCard
          label="All"
          count={stageCounts.all}
          active={stage === "all"}
          onClick={() => setStage("all")}
        />
        {STAGES.map((s) => (
          <StageCard
            key={s.id}
            label={s.label}
            hint={s.hint}
            count={stageCounts[s.id] || 0}
            active={stage === s.id}
            onClick={() => setStage(stage === s.id ? "all" : s.id)}
          />
        ))}
      </div>

      {/* 工具列 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, number, Machine ID, location, Item no…"
            className={cx(inputCls, "pl-8")}
          />
        </div>
        <select value={view} onChange={(e) => setView(e.target.value)} className={cx(inputCls, "w-auto")}>
          <option value="all">All customers</option>
          {Object.entries(VIEWS).map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>
        <span className="font-mono text-xs text-slate-400">
          {filtered.length} records
        </span>
      </div>

      {selected.length > 0 && (
        <BulkBar
          count={selected.length}
          onClear={() => setSelected([])}
          onApply={(patch, label) => {
            bulkApply(selected, patch, label);
            setSelected([]);
            setToast(`${Math.min(selected.length, BULK_LIMIT)} customers updated: ${label}`);
          }}
        />
      )}

      {/* 名单 */}
      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <table className="w-full min-w-[1120px] text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="w-8 px-3 py-2">
                <input
                  type="checkbox"
                  checked={shown.length > 0 && selected.length >= Math.min(shown.length, BULK_LIMIT)}
                  onChange={(e) => (e.target.checked ? selectAllShown() : setSelected([]))}
                />
              </th>
              <th className="px-3 py-2">{sortBtn("name", "Customer")}</th>
              <th className="px-3 py-2">{sortBtn("machineId", "Machine")}</th>
              <th className="px-3 py-2">{sortBtn("locationName", "Machine name")}</th>
              <th className="px-3 py-2">{sortBtn("receiptDate", "Transaction time")}</th>
              <th className="px-3 py-2 text-right">{sortBtn("receiptAmount", "Amount")}</th>
              <th className="px-3 py-2">{sortBtn("stage", "Stage")}</th>
              <th className="px-3 py-2">{sortBtn("priority", "Priority")}</th>
              <th className="px-3 py-2">{sortBtn("nextFollowUpDate", "Next follow-up")}</th>
              <th className="px-3 py-2">{sortBtn("updatedAt", "Last updated")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((c) => (
              <tr
                key={c.id}
                onClick={() => setOpenId(c.id)}
                className={cx(
                  "cursor-pointer hover:bg-slate-50",
                  selected.includes(c.id) && "bg-teal-50"
                )}
              >
                <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selected.includes(c.id)}
                    onChange={() => toggle(c.id)}
                  />
                </td>
                <td className="px-3 py-2">
                  <div className="font-medium">{c.name || "Unnamed"}</div>
                  <div className="font-mono text-xs text-slate-400">{c.whatsapp}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {c.needsReply && <Pill tone="teal">Needs reply</Pill>}
                    {(c.tags || []).map((t) => (
                      <Pill key={t}>{tagText(t)}</Pill>
                    ))}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className="font-mono text-xs">{c.machineId || "—"}</div>
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">
                  {c.locationName || <span className="text-slate-300">—</span>}
                </td>
                <td className="px-3 py-2">
                  {c.receiptDate || c.receiptTime ? (
                    <div className="font-mono text-xs text-slate-600">
                      <div>{c.receiptDate || "—"}</div>
                      <div className="text-slate-400">{c.receiptTime || "--:--"}</div>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-300">—</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  {c.receiptAmount ? (
                    <span className="font-mono text-xs tabular-nums text-slate-700">
                      RM {Number(c.receiptAmount).toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-300">—</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <Pill tone={stageTone(c.stage)}>{STAGE_MAP[c.stage]?.label}</Pill>
                </td>
                <td className="px-3 py-2 text-xs">
                  {PRIORITIES.find((p) => p.id === c.priority)?.label}
                </td>
                <td className="px-3 py-2">
                  {c.nextFollowUpDate ? (
                    <span
                      className={cx(
                        "font-mono text-xs",
                        isOverdue(c) ? "font-semibold text-red-600" : "text-slate-600"
                      )}
                    >
                      {c.nextFollowUpDate}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-300">—</span>
                  )}
                </td>
                <td className="px-3 py-2 font-mono text-xs text-slate-400">
                  {fmtTime(c.updatedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && (
          <div className="p-10 text-center text-sm text-slate-500">
            No customers match. Change the filter or add one.
          </div>
        )}
      </div>

      {limit < filtered.length && (
        <div className="text-center">
          <Btn onClick={() => setLimit((l) => l + PAGE_SIZE)}>
            Load more ({filtered.length - limit} left)
          </Btn>
        </div>
      )}

      {open && (
        <Drawer
          customer={open}
          onClose={() => setOpenId(null)}
          onUpdate={updateCustomer}
          onNote={addTimelineNote}
          setToast={setToast}
          machines={machines}
        />
      )}
      {showNew && (
        <NewCustomer
          onClose={() => setShowNew(false)}
          onSave={(d) => {
            addCustomer(d);
            setShowNew(false);
            setToast("Customer added");
          }}
        />
      )}
    </div>
  );
}

function StageCard({ label, hint, count, active, onClick }) {
  return (
    <button
      onClick={onClick}
      title={hint}
      className={cx(
        "rounded border p-3 text-left transition",
        active
          ? "border-teal-700 bg-teal-700 text-white"
          : "border-slate-200 bg-white hover:border-slate-400"
      )}
    >
      <div className="font-mono text-xl font-semibold tabular-nums">{count}</div>
      <div className={cx("text-xs", active ? "text-teal-50" : "text-slate-600")}>{label}</div>
    </button>
  );
}

function BulkBar({ count, onClear, onApply }) {
  const [tag, setTag] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2 rounded border border-teal-300 bg-teal-50 px-3 py-2">
      <span className="text-sm font-medium text-teal-900">{count} selected</span>
      <select
        defaultValue=""
        onChange={(e) => {
          if (!e.target.value) return;
          onApply({ stage: e.target.value }, `stage set to “${STAGE_MAP[e.target.value].label}”`);
          e.target.value = "";
        }}
        className={cx(inputCls, "w-auto")}
      >
        <option value="">Change stage…</option>
        {STAGES.map((s) => (
          <option key={s.id} value={s.id}>{s.label}</option>
        ))}
      </select>
      <select
        defaultValue=""
        onChange={(e) => {
          if (!e.target.value) return;
          onApply(
            { priority: e.target.value },
            `priority set to “${PRIORITIES.find((p) => p.id === e.target.value).label}”`
          );
          e.target.value = "";
        }}
        className={cx(inputCls, "w-auto")}
      >
        <option value="">Change priority…</option>
        {PRIORITIES.map((p) => (
          <option key={p.id} value={p.id}>{p.label}</option>
        ))}
      </select>
      <input
        value={tag}
        onChange={(e) => setTag(e.target.value)}
        placeholder="Add tag…"
        className={cx(inputCls, "w-28")}
      />
      <Btn
        disabled={!tag.trim()}
        onClick={() => {
          onApply({ addTag: tag.trim() }, `added tag “${tag.trim()}”`);
          setTag("");
        }}
      >
        Add
      </Btn>
      <Btn variant="ghost" onClick={onClear} className="ml-auto">Clear selection</Btn>
    </div>
  );
}

/* ------------------------------ Drawer ---------------------------- */

function Drawer({ customer: c, onClose, onUpdate, onNote, setToast, machines = [] }) {
  const [note, setNote] = useState("");
  const [tagInput, setTagInput] = useState("");

  const set = (patch, desc) => onUpdate(c.id, patch, desc);

  return (
    <div className="fixed inset-0 z-40 flex">
      <div className="flex-1 bg-slate-900/30" onClick={onClose} />
      <aside className="flex w-full max-w-md flex-col overflow-y-auto border-l border-slate-200 bg-white">
        <div className="sticky top-0 flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <div className="min-w-0">
            <div className="truncate font-semibold">{c.name || "Unnamed customer"}</div>
            <div className="font-mono text-xs text-slate-400">{c.whatsapp}</div>
          </div>
          <button onClick={onClose} className="ml-auto rounded p-1 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          <Btn
            variant="primary"
            className="w-full"
            onClick={() => setToast("Sending messages will be available once the WhatsApp API is connected (phase 2)")}
          >
            <MessageSquare className="mr-1 inline h-4 w-4" />Send message
          </Btn>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Name">
              <input value={c.name} onChange={(e) => set({ name: e.target.value }, "Name changed")} className={inputCls} />
            </Field>
            <Field label="WhatsApp">
              <input value={c.whatsapp} onChange={(e) => set({ whatsapp: e.target.value }, "Number changed")} className={inputCls} />
            </Field>
            <Field label="Machine ID">
              <MachinePicker
                machines={machines}
                machineId={c.machineId}
                onPick={(patch) => set(patch, "Machine ID changed")}
              />
            </Field>
            <Field label="Location Name">
              {/* 机号选了就自动带出来，不给改 —— 两栏对不起来才是最难查的那种错 */}
              <input
                value={c.locationName}
                readOnly
                placeholder="Filled in automatically when you pick a Machine ID"
                className={cx(inputCls, "bg-slate-50 text-slate-600")}
              />
            </Field>
            <Field label="Item No">
              <input value={c.itemNo} onChange={(e) => set({ itemNo: e.target.value }, "Item no changed")} className={inputCls} />
            </Field>
            <Field label="Contact type">
              <select value={c.contactType} onChange={(e) => set({ contactType: e.target.value }, "Contact type changed")} className={inputCls}>
                {CONTACT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </Field>
          </div>

          <div className="rounded border border-slate-200 p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Receipt summary</div>
            <div className="grid grid-cols-3 gap-2">
              <Field label="Date">
                <input type="date" value={c.receiptDate} onChange={(e) => set({ receiptDate: e.target.value }, "Receipt date changed")} className={inputCls} />
              </Field>
              <Field label="Time">
                <input value={c.receiptTime} onChange={(e) => set({ receiptTime: e.target.value }, "Receipt time changed")} placeholder="14:32" className={inputCls} />
              </Field>
              <Field label="Amount RM">
                <input value={c.receiptAmount} onChange={(e) => set({ receiptAmount: e.target.value }, "Amount changed")} className={inputCls} />
              </Field>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Machine system">
              <select value={c.machineStatus} onChange={(e) => set({ machineStatus: e.target.value }, "Machine status changed")} className={inputCls}>
                {MACHINE_STATUS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="FINEXUS">
              <select value={c.finexusStatus} onChange={(e) => set({ finexusStatus: e.target.value }, "FINEXUS status changed")} className={inputCls}>
                {FINEXUS_STATUS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="Stage">
              <select value={c.stage} onChange={(e) => set({ stage: e.target.value })} className={inputCls}>
                {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="Priority">
              <select value={c.priority} onChange={(e) => set({ priority: e.target.value }, "Priority changed")} className={inputCls}>
                {PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Field>
            <Field label="Next follow-up date">
              <input type="date" value={c.nextFollowUpDate || ""} onChange={(e) => set({ nextFollowUpDate: e.target.value }, "Follow-up date changed")} className={inputCls} />
            </Field>
            <div className="flex items-end gap-4 pb-1">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={c.needsReply} onChange={(e) => set({ needsReply: e.target.checked }, "Needs reply changed")} />
                Needs reply
              </label>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={c.broadcastOptIn} onChange={(e) => set({ broadcastOptIn: e.target.checked }, "Broadcast consent changed")} />
            Broadcast allowed (default No)
          </label>

          {QUIET_STAGES.includes(c.stage) && (
            <div className="rounded bg-slate-100 px-3 py-2 text-xs text-slate-600">
              Cases in this stage do not appear in the overdue list. The follow-up date is cleared and priority is set to Low.
            </div>
          )}

          <Field label="Tags">
            <div className="mb-2 flex flex-wrap gap-1">
              {(c.tags || []).map((t) => (
                <button
                  key={t}
                  onClick={() => set({ tags: c.tags.filter((x) => x !== t) }, `Removed tag “${tagText(t)}”`)}
                  className="rounded bg-slate-100 px-2 py-0.5 text-xs hover:bg-red-100"
                >
                  {tagText(t)} ×
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="New tag" className={inputCls} />
              <Btn
                disabled={!tagInput.trim()}
                onClick={() => {
                  set({ tags: Array.from(new Set([...(c.tags || []), tagInput.trim()])) }, `Added tag “${tagInput.trim()}”`);
                  setTagInput("");
                }}
              >
                Add
              </Btn>
            </div>
          </Field>

          <Field label="Notes">
            <textarea value={c.notes} onChange={(e) => set({ notes: e.target.value }, "Notes changed")} rows={3} className={inputCls} />
          </Field>

          <div className="border-t border-slate-200 pt-4">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Conversation and follow-up history
            </div>
            <div className="mb-3 flex gap-2">
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && note.trim()) {
                    onNote(c.id, note.trim());
                    setNote("");
                  }
                }}
                placeholder="Add a note…"
                className={inputCls}
              />
              <Btn
                variant="primary"
                disabled={!note.trim()}
                onClick={() => {
                  onNote(c.id, note.trim());
                  setNote("");
                }}
              >
                Add
              </Btn>
            </div>
            <ol className="space-y-3">
              {(c.timeline || []).map((t) => (
                <li key={t.id} className="border-l-2 border-slate-200 pl-3">
                  <div className="font-mono text-[11px] text-slate-400">
                    {fmtTime(t.at)} · {t.by}
                  </div>
                  <div className="text-sm text-slate-700">{t.text}</div>
                </li>
              ))}
              {(c.timeline || []).length === 0 && (
                <li className="text-sm text-slate-400">No records yet.</li>
              )}
            </ol>
          </div>
        </div>
      </aside>
    </div>
  );
}

function NewCustomer({ onClose, onSave }) {
  const [d, setD] = useState({ name: "", whatsapp: "", machineId: "", itemNo: "", locationName: DEMO_LOCATIONS[0] });
  const ok = d.name.trim() || d.whatsapp.trim();
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/30 p-4">
      <div className="w-full max-w-md rounded border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center">
          <h2 className="font-semibold">Add customer</h2>
          <button onClick={onClose} className="ml-auto rounded p-1 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3">
          <Field label="Name">
            <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} className={inputCls} />
          </Field>
          <Field label="WhatsApp">
            <input value={d.whatsapp} onChange={(e) => setD({ ...d, whatsapp: e.target.value })} placeholder="+60…" className={inputCls} />
          </Field>
          <Field label="Location Name">
            <select value={d.locationName} onChange={(e) => setD({ ...d, locationName: e.target.value })} className={inputCls}>
              {DEMO_LOCATIONS.map((l) => <option key={l}>{l}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Machine ID">
              <input value={d.machineId} onChange={(e) => setD({ ...d, machineId: e.target.value })} placeholder="RFH-142" className={inputCls} />
            </Field>
            <Field label="Item No">
              <input value={d.itemNo} onChange={(e) => setD({ ...d, itemNo: e.target.value })} className={inputCls} />
            </Field>
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={!ok} onClick={() => onSave(d)}>Create case</Btn>
        </div>
      </div>
    </div>
  );
}

/* ============================== Activity =========================== */

/**
 * 试送一则讯息，确认出讯这条路真的通。
 *
 * 刻意只放在这一页：群发与自动化那些流程目前是模拟的，接上真发送要等
 * 阶段 C 的节流与 outbox —— 没有节流就大量送出，是这种非官方接法被
 * 封号的最快方式。
 */
function WhatsAppTestSend() {
  const [to, setTo] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  async function send() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/wa/test-send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to, body }),
      });
      const data = await res.json().catch(() => ({}));
      setResult(
        res.ok && data.sent
          ? { ok: true, text: `Sent (id ${data.id ?? "—"}). It should arrive on their phone.` }
          : { ok: false, text: data.detail || data.error || `HTTP ${res.status}` }
      );
      if (res.ok && data.sent) setBody("");
    } catch (e) {
      setResult({ ok: false, text: String(e.message || e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded border border-slate-200 bg-white p-4">
      <div className="text-sm font-medium text-slate-900">Send a test message</div>
      <p className="mt-1 text-xs text-slate-500">
        Checks that outgoing messages work. The sent message comes back through the webhook and is saved in that customer's conversation.
      </p>

      <div className="mt-3 space-y-2">
        <input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="Number, e.g. 0123456789"
          className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={2}
          placeholder="Message"
          className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <button
          onClick={send}
          disabled={busy || !to.trim() || !body.trim()}
          className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" /> {busy ? "Sending…" : "Send"}
        </button>
      </div>

      {result && (
        <p className={`mt-2 break-words text-xs ${result.ok ? "text-emerald-700" : "text-rose-700"}`}>
          {result.text}
        </p>
      )}
    </div>
  );
}

/* ========================= WhatsApp 连接 ========================= */

/**
 * 扫码页。只有 admin 看得到（导航已经过滤，后端也会再挡一次）。
 *
 * secret 不经过浏览器：这里只打自己家的 /api/wa/qr，Worker 拿着 secret
 * 去跟桥接机要，我们只拿到结果 —— QR 图片或状态 JSON。
 */
function WhatsAppLink() {
  const [state, setState] = useState({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const objectUrl = useRef(null);

  /** 换掉旧的 blob URL，顺手释放，不然每 20 秒漏一个 */
  const setQrBlob = useCallback((blob) => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = URL.createObjectURL(blob);
    setState({ kind: "qr", src: objectUrl.current });
  }, []);

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/api/wa/qr", { cache: "no-store" });
      const type = res.headers.get("content-type") || "";

      if (res.ok && type.startsWith("image/")) {
        setQrBlob(await res.blob());
        return;
      }

      const body = await res.json().catch(() => ({}));
      if (body.connected) {
        setState({ kind: "connected", phone: body.phone });
      } else if (body.waiting) {
        setState({ kind: "waiting", detail: body.detail, state: body.state });
      } else {
        setState({
          kind: "error",
          detail: body.detail || body.error || `HTTP ${res.status}`,
          error: body.error,
        });
      }
    } catch (e) {
      setState({ kind: "error", detail: String(e.message || e) });
    }
  }, [setQrBlob]);

  // QR 会过期，桥接机会一直换新的 —— 所以要定期重抓
  useEffect(() => {
    poll();
    const t = setInterval(poll, 20000);
    return () => {
      clearInterval(t);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, [poll]);

  async function reconnect() {
    setBusy(true);
    setConfirming(false);
    try {
      const res = await fetch("/api/wa/reconnect", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setState({ kind: "error", detail: body.detail || body.error || `HTTP ${res.status}` });
      } else {
        setState({ kind: "waiting", detail: "Reconnect requested, waiting for a new QR…" });
        setTimeout(poll, 2000);
      }
    } catch (e) {
      setState({ kind: "error", detail: String(e.message || e) });
    } finally {
      setBusy(false);
    }
  }

  const badge = {
    loading: ["Loading…", "bg-slate-100 text-slate-600"],
    connected: ["Connected", "bg-emerald-100 text-emerald-800"],
    qr: ["Waiting for scan", "bg-amber-100 text-amber-800"],
    waiting: ["Waiting for scan", "bg-amber-100 text-amber-800"],
    error: ["Not connected", "bg-rose-100 text-rose-800"],
  }[state.kind] || ["Not connected", "bg-rose-100 text-rose-800"];

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-lg font-semibold">WhatsApp connection</h1>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${badge[1]}`}>{badge[0]}</span>
      </div>

      <div className="rounded border border-slate-200 bg-white p-6">
        {state.kind === "loading" && (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking bridge status…
          </div>
        )}

        {state.kind === "connected" && (
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
              <Check className="h-6 w-6 text-emerald-700" />
            </div>
            <div className="font-medium text-slate-900">Connected</div>
            <div className="mt-1 font-mono text-sm text-slate-600">{state.phone || "(number not reported)"}</div>
            <p className="mt-3 text-xs text-slate-500">
              Incoming messages are saved to the CRM automatically. Restarting the bridge does not need a new scan.
            </p>
          </div>
        )}

        {state.kind === "qr" && (
          <div className="text-center">
            <img
              src={state.src}
              alt="WhatsApp login QR"
              width={320}
              height={320}
              className="mx-auto rounded border border-slate-200"
            />
            <p className="mt-3 text-sm text-slate-600">
              On your phone: WhatsApp → Settings → Linked devices → Link a device, then scan this code
            </p>
            <p className="mt-1 text-xs text-slate-400">The QR expires. This page refreshes it every 20 seconds</p>
          </div>
        )}

        {state.kind === "waiting" && (
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin" />
            {state.detail || "The bridge has not created a QR yet, please wait…"}
          </div>
        )}

        {state.kind === "error" && (
          <div className="rounded border border-rose-200 bg-rose-50 p-4">
            <div className="flex items-center gap-2 font-medium text-rose-900">
              <AlertTriangle className="h-4 w-4" /> Cannot reach the bridge
            </div>
            <p className="mt-1 break-words text-sm text-rose-800">{state.detail}</p>
            {state.error === "bridge_not_configured" && (
              <p className="mt-2 text-xs text-rose-700">
                WA_BRIDGE_URL / WA_BRIDGE_SECRET are not set on the Worker.
              </p>
            )}
          </div>
        )}
      </div>

      {state.kind === "connected" && <WhatsAppTestSend />}

      <div className="mt-4 rounded border border-slate-200 bg-white p-4">
        <div className="text-sm font-medium text-slate-900">Reconnect</div>
        <p className="mt-1 text-xs text-slate-500">
          This disconnects WhatsApp and needs a new QR scan. Do not press it unless you have the phone with you.
        </p>

        {!confirming ? (
          <button
            onClick={() => setConfirming(true)}
            disabled={busy}
            className="mt-3 inline-flex items-center gap-1.5 rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect
          </button>
        ) : (
          <div className="mt-3 flex items-center gap-2">
            <span className="text-sm text-rose-700">Disconnect and scan again?</span>
            <button
              onClick={reconnect}
              disabled={busy}
              className="rounded bg-rose-600 px-3 py-1.5 text-sm text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {busy ? "Working…" : "Yes, disconnect and rescan"}
            </button>
            <button
              onClick={() => setConfirming(false)}
              className="rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Activity({ activities }) {
  const [actor, setActor] = useState("all");
  const [action, setAction] = useState("all");
  const [date, setDate] = useState("");

  const actors = useMemo(() => Array.from(new Set(activities.map((a) => a.actor))), [activities]);
  const actions = useMemo(() => Array.from(new Set(activities.map((a) => a.action))), [activities]);

  const rows = activities.filter(
    (a) =>
      (actor === "all" || a.actor === actor) &&
      (action === "all" || a.action === action) &&
      (!date || a.at.slice(0, 10) === date)
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Team activity</h1>
        <p className="text-sm text-slate-500">Who did what, newest first. Admin only.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <select value={actor} onChange={(e) => setActor(e.target.value)} className={cx(inputCls, "w-auto")}>
          <option value="all">All members</option>
          {actors.map((a) => <option key={a}>{a}</option>)}
        </select>
        <select value={action} onChange={(e) => setAction(e.target.value)} className={cx(inputCls, "w-auto")}>
          <option value="all">All actions</option>
          {actions.map((a) => <option key={a}>{a}</option>)}
        </select>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={cx(inputCls, "w-auto")} />
        {date && <Btn variant="ghost" onClick={() => setDate("")}>Clear date</Btn>}
        <span className="ml-auto self-center font-mono text-xs text-slate-400">{rows.length} entries</span>
      </div>

      <ol className="rounded border border-slate-200 bg-white">
        {rows.map((a) => (
          <li key={a.id} className="flex flex-wrap items-baseline gap-2 border-b border-slate-100 px-4 py-3 text-sm last:border-b-0">
            <span className="font-mono text-xs text-slate-400">{fmtTime(a.at)}</span>
            <span className="font-medium">{a.actor}</span>
            <Pill tone="teal">{a.action}</Pill>
            <span className="text-slate-600">{a.target}</span>
            <span className="w-full text-xs text-slate-500 sm:w-auto">{a.description}</span>
          </li>
        ))}
        {rows.length === 0 && (
          <li className="p-10 text-center text-sm text-slate-500">No matching records.</li>
        )}
      </ol>
    </div>
  );
}

function Blocked() {
  return (
    <div className="rounded border border-amber-200 bg-amber-50 p-8 text-center">
      <AlertTriangle className="mx-auto mb-2 h-6 w-6 text-amber-600" />
      <div className="font-medium text-amber-900">Only admins can open this page</div>
      <p className="mt-1 text-sm text-amber-800">
        Your role is staff. To open this page, ask an administrator to change your role to admin in the users table, then refresh.
      </p>
    </div>
  );
}

/* ============================ 机器清单 ============================ */

/**
 * Machine ID 从清单里选，Location 跟着带出来。
 *
 * 为什么不让人自由打：打错的机号会一路带到 FINEXUS 核实才被发现，
 * 那时候顾客早就不在机器旁边了。选单选不出不存在的机器。
 *
 * 但**旧资料不能因此消失**：顾客身上原本那串机号如果不在清单里
 * （手打错的、已撤机的、清单还没建好的），照样列出来并标一下，
 * 不能因为改了输入方式就把已有的值洗掉。
 */
function MachinePicker({ machines, machineId, onPick }) {
  const current = String(machineId || "");
  const known = machines.some((m) => m.machineId === current);

  if (!machines.length) {
    // 清单还没建。退回自由输入，不挡人做事 —— 但讲清楚为什么。
    return (
      <>
        <input
          value={current}
          onChange={(e) => onPick({ machineId: e.target.value })}
          placeholder="RFH-142"
          className={inputCls}
        />
        <p className="mt-1 text-[11px] text-amber-700">
          The machine list is empty. Once you add machines on the “Machine list” page, this becomes a dropdown.
        </p>
      </>
    );
  }

  return (
    <>
      <select
        value={known ? current : "__other__"}
        onChange={(e) => {
          const picked = machines.find((m) => m.machineId === e.target.value);
          if (picked) onPick({ machineId: picked.machineId, locationName: picked.locationName });
          else if (e.target.value === "") onPick({ machineId: "", locationName: "" });
        }}
        className={inputCls}
      >
        <option value="">— Not selected —</option>
        {!known && current && <option value="__other__">{current} (not in the list)</option>}
        {machines.map((m) => (
          <option key={m.id} value={m.machineId}>
            {m.machineId} · {m.locationName}
            {m.status !== "active" ? ` (${MACHINE_STATUS_LABEL[m.status]})` : ""}
          </option>
        ))}
      </select>
      {!known && current && (
        <p className="mt-1 text-[11px] text-amber-700">
          This machine ID is not in the list. It may be a typo, or the machine has not been added yet.
        </p>
      )}
    </>
  );
}

const MACHINE_STATUS_LABEL = { active: "Active", paused: "Paused", retired: "Removed" };
const MACHINE_STATUSES = ["active", "paused", "retired"];

/**
 * 机器清单页。
 *
 * 第一次用的人要做的事只有一件：把 35 台贴进去。
 * 所以贴上汇入是主要入口，逐台新增是补充。
 */
function Machines({ machines, reload, setToast }) {
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [report, setReport] = useState(null);
  const [draft, setDraft] = useState(null);

  const call = async (path, init) => {
    const res = await fetch(path, {
      headers: { "content-type": "application/json" },
      ...init,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
    return data;
  };

  const doImport = async () => {
    setBusy("import");
    setErr("");
    setReport(null);
    try {
      const data = await call("/api/machines/import", { method: "POST", body: JSON.stringify({ text: paste }) });
      setReport({ saved: data.saved, errors: data.errors || [], duplicates: data.duplicates || [] });
      if (data.saved) {
        setPaste("");
        setToast(`${data.saved} machines added / updated`);
      }
      await reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  const save = async (machine) => {
    setBusy("save");
    setErr("");
    try {
      await call("/api/machines", { method: "POST", body: JSON.stringify({ machine }) });
      setDraft(null);
      await reload();
      setToast("Saved");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  const remove = async (m) => {
    if (!window.confirm(`Delete ${m.machineId} (${m.locationName})?\n\nOld cases keep this machine ID, but you can no longer select it.\nIf it is only out of use for now, set its status to “Removed” instead.`)) return;
    setBusy("delete");
    try {
      await call(`/api/machines/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      await reload();
      setToast("Deleted");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Machine list</h2>
            <p className="text-xs text-slate-500">
              {machines.length} machines · The Machine ID on the customer page comes from here and fills in the location automatically
            </p>
          </div>
          <Btn className="ml-auto" onClick={() => setDraft({ machineId: "", locationName: "", aliases: "", area: "", status: "active", notes: "" })}>
            <Plus className="mr-1 inline h-4 w-4" />Add machine
          </Btn>
        </div>

        {err && (
          <div className="flex gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />{err}
          </div>
        )}

        {machines.length === 0 && !draft && (
          <div className="px-4 py-8 text-center text-sm text-slate-500">
            No machines yet. The quickest way is “Paste to import” below, which adds them all at once.
          </div>
        )}

        {machines.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Machine ID</th>
                  <th className="px-3 py-2">Location</th>
                  <th className="px-3 py-2">Aliases</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {machines.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-xs">{m.machineId}</td>
                    <td className="px-3 py-2">{m.locationName}</td>
                    <td className="px-3 py-2 text-xs text-slate-500">
                      {m.aliases ? m.aliases.split("\n").filter(Boolean).join(", ") : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      <Pill tone={m.status === "active" ? "green" : m.status === "paused" ? "amber" : "slate"}>
                        {MACHINE_STATUS_LABEL[m.status]}
                      </Pill>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Btn variant="ghost" onClick={() => setDraft({ ...m })}>
                        <Pencil className="h-4 w-4" />
                      </Btn>
                      <Btn variant="ghost" onClick={() => remove(m)}>
                        <Trash2 className="h-4 w-4" />
                      </Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {draft && (
        <section className="rounded border border-teal-300 bg-white">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold">{draft.id ? "Edit machine" : "Add machine"}</h2>
          </div>
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Field label="Machine ID (on the left of the screen)">
              <input value={draft.machineId} onChange={(e) => setDraft({ ...draft, machineId: e.target.value })} className={inputCls} />
            </Field>
            <Field label="Full location name">
              <input value={draft.locationName} onChange={(e) => setDraft({ ...draft, locationName: e.target.value })} className={inputCls} />
            </Field>
            <Field label="Aliases (one per line)">
              <textarea
                rows={3}
                value={draft.aliases}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                placeholder={"selayang\nhospital"}
                className={inputCls}
              />
            </Field>
            <div className="space-y-3">
              <Field label="Area (optional)">
                <input value={draft.area} onChange={(e) => setDraft({ ...draft, area: e.target.value })} className={inputCls} />
              </Field>
              <Field label="Status">
                <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} className={inputCls}>
                  {MACHINE_STATUSES.map((v) => <option key={v} value={v}>{MACHINE_STATUS_LABEL[v]}</option>)}
                </select>
              </Field>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
            <Btn onClick={() => setDraft(null)}>Cancel</Btn>
            <Btn variant="primary" disabled={busy === "save" || !draft.machineId.trim() || !draft.locationName.trim()} onClick={() => save(draft)}>
              {busy === "save" ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Saving…</> : "Save"}
            </Btn>
          </div>
        </section>
      )}

      <section className="rounded border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold">Paste to import</h2>
          <p className="text-xs text-slate-500">
            One machine per line, with location and machine ID separated by a comma or tab, in either order. The column with digits and no spaces is taken as the machine ID.
          </p>
        </div>
        <div className="space-y-3 p-4">
          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            rows={8}
            placeholder={"Hospital Selayang Lobby, RFH012\nPusat Bandar Puchong, RFH013\nRFH014\tSMK Taman Melawati"}
            className={cx(inputCls, "font-mono text-xs")}
          />
          <Btn variant="primary" onClick={doImport} disabled={busy === "import" || !paste.trim()}>
            {busy === "import" ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Importing…</> : "Import"}
          </Btn>
          <p className="text-xs text-slate-500">
            The same machine ID overwrites the existing one, so there are no duplicates. You can try a few lines first.
          </p>

          {report && (
            <div className="space-y-2 rounded bg-slate-50 p-3 text-sm">
              <div className="font-medium text-slate-800">{report.saved} machines added / updated.</div>
              {report.duplicates.length > 0 && (
                <div className="text-amber-800">
                  Duplicate machine IDs in the pasted text (the later one is used): {report.duplicates.join(", ")}
                </div>
              )}
              {report.errors.length > 0 && (
                <div className="space-y-1 text-red-700">
                  <div>These lines were not understood and were not imported:</div>
                  {report.errors.map((e, i) => (
                    <div key={i} className="font-mono text-xs">
                      {e.line ? `Line ${e.line}: ` : ""}{e.text} — {e.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

/* ============================ 回覆剧本 ============================ */

/**
 * 「顾客可能讲什么 -> 我们怎么回」的那张表，在这里改。
 *
 * 改完的剧本会跟着每一次产草稿送给 AI。所以这一页是喂 AI 的地方，
 * 不是设定页 —— 写在这里的每一句都会影响顾客真的收到什么。
 */
function Playbook({ setToast }) {
  const [scenarios, setScenarios] = useState(null);
  const [meta, setMeta] = useState({ source: "", updatedAt: "", updatedBy: "", added: [] });
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [openId, setOpenId] = useState("");

  const load = useCallback(async () => {
    setErr("");
    try {
      const res = await fetch("/api/playbook", { cache: "no-store" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Could not load");
      setScenarios(data.scenarios);
      setMeta({
        source: data.source,
        updatedAt: data.updatedAt || "",
        updatedBy: data.updatedBy || "",
        added: data.addedFromDefaults || [],
      });
    } catch (e) {
      setErr("Could not load the playbook: " + e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const patch = (id, changes) =>
    setScenarios((list) => list.map((s) => (s.id === id ? { ...s, ...changes } : s)));

  const remove = (id) => setScenarios((list) => list.filter((s) => s.id !== id));

  const add = () => {
    const id = `custom_${Date.now().toString(36)}`;
    setScenarios((list) => [...list, { id, label: "New scenario", when: "", reply: "", next: "", escalate: false }]);
    setOpenId(id);
  };

  const save = async () => {
    setSaving(true);
    setErr("");
    try {
      const res = await fetch("/api/settings/playbook.scenarios", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          value: JSON.stringify({ scenarios }),
          // 乐观锁：有人在我读完之后改过，这里会被挡下来，不会静静盖掉
          updatedAt: meta.updatedAt || undefined,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error === "conflict" ? "Someone just changed this. Reload first" : data.error);
      setMeta((m) => ({ ...m, updatedAt: data.updatedAt, source: "stored", added: [] }));
      setToast("Playbook saved");
    } catch (e) {
      setErr("Save failed: " + e.message);
    } finally {
      setSaving(false);
    }
  };

  if (!scenarios) {
    return (
      <div className="rounded border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        {err || "Loading…"}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Reply playbook</h2>
            <p className="text-xs text-slate-500">
              {scenarios.length} scenarios · {meta.source === "stored" ? "customised" : "using the defaults"}
              {meta.updatedBy ? ` · last changed by ${meta.updatedBy}` : ""}
            </p>
          </div>
          <div className="ml-auto flex gap-2">
            <Btn onClick={load}><RefreshCw className="mr-1 inline h-4 w-4" />Reload</Btn>
            <Btn onClick={add}><Plus className="mr-1 inline h-4 w-4" />Add scenario</Btn>
            <Btn variant="primary" onClick={save} disabled={saving}>
              {saving ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Saving…</> : "Save"}
            </Btn>
          </div>
        </div>

        {err && (
          <div className="flex gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />{err}
          </div>
        )}

        {meta.added.length > 0 && (
          <div className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-sm text-amber-800">
            {meta.added.length} new default scenarios were added ({meta.added.join(", ")}). Review them, then press Save to keep them.
          </div>
        )}

        <div className="divide-y divide-slate-100">
          {scenarios.map((s) => (
            <div key={s.id} className="px-4 py-3">
              <button
                type="button"
                onClick={() => setOpenId(openId === s.id ? "" : s.id)}
                className="flex w-full items-center gap-2 text-left"
              >
                {openId === s.id ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
                <span className="text-sm font-medium">{s.label || s.id}</span>
                {s.escalate && <Pill tone="red">Hand to staff</Pill>}
                <span className="ml-auto font-mono text-xs text-slate-400">{s.id}</span>
              </button>

              {openId === s.id && (
                <div className="mt-3 space-y-3 pl-6">
                  <Field label="Name">
                    <input value={s.label || ""} onChange={(e) => patch(s.id, { label: e.target.value })} className={inputCls} />
                  </Field>
                  <Field label="When to use this">
                    <textarea rows={2} value={s.when || ""} onChange={(e) => patch(s.id, { when: e.target.value })} className={inputCls} />
                  </Field>
                  <Field label="Reply example (AI copies the tone, not the words)">
                    <textarea rows={4} value={s.reply || ""} onChange={(e) => patch(s.id, { reply: e.target.value })} className={inputCls} />
                  </Field>
                  <Field label="Next step">
                    <textarea rows={2} value={s.next || ""} onChange={(e) => patch(s.id, { next: e.target.value })} className={inputCls} />
                  </Field>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={Boolean(s.escalate)}
                      onChange={(e) => patch(s.id, { escalate: e.target.checked })}
                    />
                    Hand this one to staff (if ticked, AI is not called)
                  </label>
                  <Btn variant="danger" onClick={() => remove(s.id)}>
                    <Trash2 className="mr-1 inline h-4 w-4" />Delete this scenario
                  </Btn>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <PlaybookTest />
    </div>
  );
}

/**
 * 拿一则假讯息试跑整条判断。
 *
 * 「分诊」不呼叫 AI，只看规则怎么判 —— 改完剧本先按这个，快而且不花钱。
 * 「产草稿」才会真的呼叫模型，而且一样只产草稿，不会送出去。
 */
function PlaybookTest() {
  const [text, setText] = useState("Saya dah bayar tapi barang tak keluar");
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  const run = async (mode) => {
    setBusy(mode);
    setErr("");
    setOut(null);
    try {
      const path = mode === "draft" ? "/api/ai/draft" : "/api/triage";
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!data.ok) {
        if (data.error === "ai_not_configured") {
          throw new Error("ANTHROPIC_API_KEY is not set on the Worker, so drafts are off. Triage still works.");
        }
        throw new Error(data.detail || data.error);
      }
      setOut({ mode, ...data });
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Try a message</h2>
        <p className="text-xs text-slate-500">Nothing is saved or sent. You can test right after editing the playbook.</p>
      </div>
      <div className="space-y-3 p-4">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className={inputCls} />
        <div className="flex gap-2">
          <Btn onClick={() => run("triage")} disabled={Boolean(busy) || !text.trim()}>
            {busy === "triage" ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Checking…</> : "Triage (no AI call)"}
          </Btn>
          <Btn variant="primary" onClick={() => run("draft")} disabled={Boolean(busy) || !text.trim()}>
            {busy === "draft" ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Generating…</> : "Create draft"}
          </Btn>
        </div>

        {err && (
          <div className="flex gap-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />{err}
          </div>
        )}

        {out && (
          <div className="space-y-3 rounded bg-slate-50 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={out.escalate ? "red" : "teal"}>
                {out.escalate ? "Hand to staff" : out.scenario || "No specific scenario matched"}
              </Pill>
              {out.matched && <span className="font-mono text-xs text-slate-500">Matched: {out.matched}</span>}
              {out.afterHours && <Pill tone="amber">Outside working hours</Pill>}
            </div>

            {out.missing?.length > 0 && (
              <div className="text-slate-700">Still missing: {out.missing.join(", ")}</div>
            )}

            {out.extracted && Object.keys(out.extracted).length > 0 && (
              <div className="text-slate-700">
                Read: {Object.entries(out.extracted).map(([k, v]) => `${k}=${v}`).join(", ")}
              </div>
            )}

            {out.draft && (
              <div className="whitespace-pre-wrap rounded border border-slate-200 bg-white p-3 text-slate-800">
                {out.draft}
              </div>
            )}

            {out.escalate && out.mode === "draft" && (
              <div className="text-red-700">AI is not called for this message. It goes straight to staff.</div>
            )}

            {out.summary && (
              <pre className="whitespace-pre-wrap rounded border border-slate-200 bg-white p-3 font-sans text-xs text-slate-600">
                {out.summary}
              </pre>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* ============================= AI 助理 ============================= */

function AiAssistant({ apps, setApps, customers, logActivity, addTimelineNote, setToast }) {
  const ai = apps.ai;
  const setAi = (patch) => setApps((a) => ({ ...a, ai: { ...a.ai, ...patch } }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">AI assistant</h1>
        <p className="text-sm text-slate-500">Knowledge and rules, quick test, draft review.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-700">Knowledge and rules</h2>
        <div className="grid gap-3 lg:grid-cols-2">
          {AI_BLOCKS.map((b) => (
            <KnowledgeBlock
              key={b.key}
              label={b.label}
              value={ai[b.key]}
              onSave={(v) => {
                setAi({ [b.key]: v });
                logActivity("AI settings changed", b.label, "Content updated and saved");
                setToast(`“${b.label}” saved. Tests use it right away`);
              }}
            />
          ))}
        </div>
      </section>

      <TestAi ai={ai} />

      <DraftReview
        ai={ai}
        customers={customers}
        setAi={setAi}
        logActivity={logActivity}
        addTimelineNote={addTimelineNote}
        setToast={setToast}
      />
    </div>
  );
}

function KnowledgeBlock({ label, value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  return (
    <div className="rounded border border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <span className="text-sm font-medium">{label}</span>
        {!editing ? (
          <button
            onClick={() => setEditing(true)}
            className="ml-auto flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
          >
            <Pencil className="h-3 w-3" /> Edit
          </button>
        ) : (
          <div className="ml-auto flex gap-1">
            <Btn variant="ghost" onClick={() => { setDraft(value); setEditing(false); }} className="px-2 py-1 text-xs">
              Cancel
            </Btn>
            <Btn variant="primary" className="px-2 py-1 text-xs" onClick={() => { onSave(draft); setEditing(false); }}>
              <Check className="mr-1 inline h-3 w-3" />Save
            </Btn>
          </div>
        )}
      </div>
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={10}
          className="w-full resize-y border-0 p-3 font-mono text-xs focus:outline-none"
        />
      ) : (
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap p-3 font-sans text-xs leading-relaxed text-slate-600">
          {value || "(empty)"}
        </pre>
      )}
    </div>
  );
}

function TestAi({ ai }) {
  const [msg, setMsg] = useState("Saya dah bayar tapi barang tak keluar");
  const [out, setOut] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setErr("");
    setOut("");
    try {
      const guard = checkEscalation(msg);
      if (guard.hit && guard.kind === "human") {
        setOut(`[Stopped by rule] Matched “${guard.rule.label}” (keyword: ${guard.matched}). In real use AI is not called and it goes straight to staff.`);
        return;
      }
      const text = await callClaude(buildSystem(ai, null), msg);
      setOut(text);
    } catch (e) {
      setErr("AI did not respond. Try again later. (" + e.message + ")");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Test AI</h2>
        <p className="text-xs text-slate-500">Nothing is saved here. Edit rules → Save → test again right away.</p>
      </div>
      <div className="space-y-3 p-4">
        <textarea
          value={msg}
          onChange={(e) => setMsg(e.target.value)}
          rows={2}
          placeholder="Type a sample customer message…"
          className={inputCls}
        />
        <Btn variant="primary" onClick={run} disabled={busy || !msg.trim()}>
          {busy ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Testing…</> : "Test"}
        </Btn>
        {err && (
          <div className="flex gap-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />{err}
          </div>
        )}
        {out && (
          <div className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-sm text-slate-800">{out}</div>
        )}
      </div>
    </section>
  );
}

function DraftReview({ ai, customers, setAi, logActivity, addTimelineNote, setToast }) {
  const [custId, setCustId] = useState("");
  const [msg, setMsg] = useState("");
  const [state, setState] = useState(null); // {kind:'human'|'draft', text, rule}
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState("");
  const [editing, setEditing] = useState(false);

  const cust = customers.find((c) => c.id === custId) || null;
  const stats = ai.draftStats || { used: 0, edited: 0, rejected: 0 };
  const total = stats.used + stats.edited + stats.rejected;
  const rate = total ? Math.round(((stats.used + stats.edited) / total) * 100) : 0;

  const generate = async () => {
    setBusy(true);
    setErr("");
    setState(null);
    setEditing(false);
    const guard = checkEscalation(msg);
    if (guard.hit && guard.kind === "human") {
      setState({ kind: "human", rule: guard.rule, matched: guard.matched });
      setBusy(false);
      return;
    }
    if (guard.hit && guard.kind === "unknown") {
      setState({ kind: "draft", text: UNKNOWN_REPLY, forcedUnknown: true, matched: guard.matched });
      setEdit(UNKNOWN_REPLY);
      setBusy(false);
      return;
    }
    try {
      const text = await callClaude(buildSystem(ai, cust), msg);
      setState({ kind: "draft", text });
      setEdit(text);
    } catch (e) {
      setErr("Could not create a draft. Try again later. (" + e.message + ")");
    } finally {
      setBusy(false);
    }
  };

  const record = (key, label, finalText) => {
    setAi({ draftStats: { ...stats, [key]: (stats[key] || 0) + 1 } });
    if (cust && finalText) addTimelineNote(cust.id, `AI draft (${label}): ${finalText}`);
    logActivity("AI settings changed", cust?.name || "Draft review", `Draft: ${label}`);
    setToast(`Recorded: ${label}`);
    setState(null);
    setMsg("");
  };

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Draft review</h2>
          <p className="text-xs text-slate-500">AI only writes drafts. Nothing is sent until you decide.</p>
        </div>
        <div className="ml-auto text-right">
          <div className="font-mono text-lg font-semibold tabular-nums">{rate}%</div>
          <div className="text-[11px] text-slate-500">
            Usage · as is {stats.used} / edited {stats.edited} / rejected {stats.rejected}
          </div>
        </div>
      </div>

      <div className="space-y-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Choose a customer">
            <select value={custId} onChange={(e) => setCustId(e.target.value)} className={inputCls}>
              <option value="">— Not selected —</option>
              {customers.slice(0, 300).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || c.whatsapp} · {STAGE_MAP[c.stage]?.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Customer message">
            <input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="e.g. dah bayar tapi tak keluar" className={inputCls} />
          </Field>
        </div>
        <Btn variant="primary" onClick={generate} disabled={busy || !msg.trim()}>
          {busy ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Generating…</> : "Create draft"}
        </Btn>

        {err && (
          <div className="flex gap-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />{err}
          </div>
        )}

        {state?.kind === "human" && (
          <div className="rounded border-2 border-red-300 bg-red-50 p-4">
            <div className="flex items-center gap-2 font-semibold text-red-700">
              <ShieldAlert className="h-5 w-5" />Needs staff
            </div>
            <p className="mt-1 text-sm text-red-800">
              Matched “{state.rule.label}” (keyword: {state.matched}). AI was not called. Staff should take over.
            </p>
          </div>
        )}

        {state?.kind === "draft" && (
          <div className="rounded border border-slate-200 bg-slate-50 p-4">
            {state.forcedUnknown && (
              <div className="mb-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">
                Product knowledge does not cover this (keyword: {state.matched}). AI does not guess: it gives the fixed reply and flags the case for staff.
              </div>
            )}
            {editing ? (
              <textarea value={edit} onChange={(e) => setEdit(e.target.value)} rows={4} className={inputCls} />
            ) : (
              <div className="whitespace-pre-wrap text-sm text-slate-800">{state.text}</div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {!editing ? (
                <>
                  <Btn variant="primary" onClick={() => record("used", "Use as is", state.text)}>Use as is</Btn>
                  <Btn onClick={() => setEditing(true)}>Edit, then use</Btn>
                  <Btn variant="danger" onClick={() => record("rejected", "Reject", "")}>Reject</Btn>
                </>
              ) : (
                <>
                  <Btn variant="primary" disabled={!edit.trim()} onClick={() => record("edited", "Sent after editing", edit.trim())}>
                    Send edited version
                  </Btn>
                  <Btn variant="ghost" onClick={() => setEditing(false)}>Cancel edit</Btn>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/* ========================== 自动化与测试 =========================== */

function Automation({ apps, setApps, customers, logActivity, pushRun, setToast }) {
  const au = apps.automation;
  const setAu = (patch) =>
    setApps((a) => ({ ...a, automation: { ...a.automation, ...patch } }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Automation & testing</h1>
        <p className="text-sm text-slate-500">Master switch, conversation flows, keyword rules, test bench.</p>
      </div>

      {/* 第一区 总开关 */}
      <section
        className={cx(
          "rounded border-2 p-4",
          au.masterEnabled ? "border-emerald-400 bg-emerald-50" : "border-slate-400 bg-slate-100"
        )}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-sm font-semibold">Auto-send master switch</div>
            <div className="text-xs text-slate-600">
              {au.masterEnabled ? "On: matching messages are really sent." : "Shadow mode: all rules are still matched and logged, but no message is sent."}
            </div>
          </div>
          <button
            onClick={() => {
              const next = !au.masterEnabled;
              setAu({ masterEnabled: next });
              logActivity("Automation switched", "Master switch", next ? "Turn on auto-send" : "Auto-send off, back to shadow mode");
              setToast(next ? "Auto-send is on" : "Back to shadow mode");
            }}
            className={cx(
              "ml-auto rounded px-4 py-2 text-sm font-medium text-white",
              au.masterEnabled ? "bg-emerald-600 hover:bg-emerald-700" : "bg-slate-600 hover:bg-slate-700"
            )}
          >
            {au.masterEnabled ? "Turn off auto-send" : "Turn on auto-send"}
          </button>
        </div>
      </section>

      {/* 第二区 Flow */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-700">Conversation flows</h2>
        {au.flows.map((f) => (
          <FlowEditor
            key={f.id}
            flow={f}
            onChange={(next) => setAu({ flows: au.flows.map((x) => (x.id === f.id ? next : x)) })}
            logActivity={logActivity}
            setToast={setToast}
          />
        ))}
      </section>

      {/* 第三区 关键字规则 */}
      <KeywordRules au={au} setAu={setAu} logActivity={logActivity} setToast={setToast} />

      {/* 第四区 测试台 */}
      <TestBench
        apps={apps}
        au={au}
        setAu={setAu}
        customers={customers}
        pushRun={pushRun}
        logActivity={logActivity}
      />
    </div>
  );
}

function FlowEditor({ flow, onChange, logActivity, setToast }) {
  const [openStep, setOpenStep] = useState(null);
  const [dirty, setDirty] = useState(false);

  const patchStep = (id, patch) => {
    onChange({ ...flow, steps: flow.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)), status: "draft" });
    setDirty(true);
  };

  return (
    <div className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <span className="text-sm font-medium">{flow.name}</span>
        <Pill tone={flow.status === "enabled" ? "green" : "slate"}>
          {flow.status === "enabled" ? "Active" : "Draft"}
        </Pill>
        {dirty && <span className="text-xs text-amber-700">Changed, not active yet</span>}
        <div className="ml-auto flex gap-2">
          {flow.status === "enabled" ? (
            <Btn
              onClick={() => {
                onChange({ ...flow, status: "draft" });
                logActivity("Automation switched", flow.name, "Set back to draft, stopped");
              }}
            >
              Disable
            </Btn>
          ) : (
            <Btn
              variant="primary"
              onClick={() => {
                onChange({ ...flow, status: "enabled" });
                setDirty(false);
                logActivity("Automation switched", flow.name, "Flow enabled");
                setToast(`“${flow.name}” enabled`);
              }}
            >
              Enable
            </Btn>
          )}
        </div>
      </div>

      <ol className="p-4">
        {flow.steps.map((s, i) => {
          const open = openStep === s.id;
          return (
            <li key={s.id} className="relative pl-8 pb-4 last:pb-0">
              {i < flow.steps.length - 1 && (
                <span className="absolute left-3 top-7 h-full w-px bg-slate-200" />
              )}
              <span className="absolute left-0 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-slate-200 font-mono text-[11px] text-slate-600">
                {i + 1}
              </span>
              <button
                onClick={() => setOpenStep(open ? null : s.id)}
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-slate-50"
              >
                <span className="text-sm font-medium">{s.title}</span>
                <ChevronRight className={cx("ml-auto h-4 w-4 text-slate-400 transition", open && "rotate-90")} />
              </button>
              {!open && (
                <p className="px-2 text-xs text-slate-500 line-clamp-2">{s.message}</p>
              )}
              {open && (
                <div className="mt-2 space-y-3 rounded border border-slate-200 bg-slate-50 p-3">
                  <Field label="Step name">
                    <input value={s.title} onChange={(e) => patchStep(s.id, { title: e.target.value })} className={inputCls} />
                  </Field>
                  <Field label="Text">
                    <textarea value={s.message} onChange={(e) => patchStep(s.id, { message: e.target.value })} rows={3} className={inputCls} />
                  </Field>
                  <Field label="Options (one per line)">
                    <textarea
                      value={(s.options || []).join("\n")}
                      onChange={(e) => patchStep(s.id, { options: e.target.value.split("\n").filter(Boolean) })}
                      rows={3}
                      className={inputCls}
                    />
                  </Field>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function KeywordRules({ au, setAu, logActivity, setToast }) {
  const [openId, setOpenId] = useState(null);

  const patch = (id, p) =>
    setAu({ keywordRules: au.keywordRules.map((r) => (r.id === id ? { ...r, ...p } : r)) });

  const addRule = () => {
    const r = {
      id: uid(),
      name: "New rule",
      keywords: [],
      reply: "",
      enabled: false,
      delayMinutes: 2,
      dailyCap: 100,
      lastRunAt: "",
      runsToday: 0,
    };
    setAu({ keywordRules: [...au.keywordRules, r] });
    setOpenId(r.id);
    logActivity("Automation switched", "Keyword rules", "Rule added");
  };

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Keyword auto-reply rules</h2>
        <Btn className="ml-auto" onClick={addRule}>
          <Plus className="mr-1 inline h-4 w-4" />Add rule
        </Btn>
      </div>
      <ul className="divide-y divide-slate-100">
        {au.keywordRules.map((r) => (
          <li key={r.id} className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => setOpenId(openId === r.id ? null : r.id)} className="text-sm font-medium hover:underline">
                {r.name}
              </button>
              <div className="flex flex-wrap gap-1">
                {r.keywords.map((k) => (
                  <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">{k}</span>
                ))}
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                Delay {r.delayMinutes} min · Daily limit {r.dailyCap} · Last run {r.lastRunAt ? fmtTime(r.lastRunAt) : "—"}
              </span>
              <button
                onClick={() => {
                  patch(r.id, { enabled: !r.enabled });
                  logActivity("Automation switched", r.name, r.enabled ? "Disable" : "Enable");
                }}
                className={cx(
                  "ml-auto rounded px-3 py-1 text-xs font-medium",
                  r.enabled ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"
                )}
              >
                {r.enabled ? "Enabled" : "Disabled"}
              </button>
            </div>
            {!au.masterEnabled && r.enabled && (
              <p className="mt-1 text-xs text-slate-500">The master switch is off, so this rule only matches and logs. Nothing is sent.</p>
            )}
            {openId === r.id && (
              <div className="mt-3 space-y-3 rounded border border-slate-200 bg-slate-50 p-3">
                <Field label="Rule name">
                  <input value={r.name} onChange={(e) => patch(r.id, { name: e.target.value })} className={inputCls} />
                </Field>
                <Field label="Keywords (comma separated)">
                  <input
                    value={r.keywords.join(", ")}
                    onChange={(e) => patch(r.id, { keywords: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Reply text">
                  <textarea value={r.reply} onChange={(e) => patch(r.id, { reply: e.target.value })} rows={6} className={inputCls} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Minutes to wait before sending (cancelled if staff reply first)">
                    <input type="number" min="0" value={r.delayMinutes} onChange={(e) => patch(r.id, { delayMinutes: Number(e.target.value) })} className={inputCls} />
                  </Field>
                  <Field label="Daily limit (times)">
                    <input type="number" min="1" value={r.dailyCap} onChange={(e) => patch(r.id, { dailyCap: Number(e.target.value) })} className={inputCls} />
                  </Field>
                </div>
                <Btn
                  variant="primary"
                  onClick={() => {
                    logActivity("AI settings changed", r.name, "Keyword rule updated");
                    setOpenId(null);
                    setToast("Rule saved");
                  }}
                >
                  Save
                </Btn>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TestBench({ apps, au, setAu, customers, pushRun, logActivity }) {
  const [custId, setCustId] = useState("");
  const [msg, setMsg] = useState("Dah bayar tapi barang tak keluar");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(3);
  const [ttCustId, setTtCustId] = useState("");
  const [ttResult, setTtResult] = useState(null);

  const cust = customers.find((c) => c.id === custId) || null;

  const simulate = async () => {
    setBusy(true);
    setResult(null);
    const text = msg.toLowerCase();
    const rule = au.keywordRules.find(
      (r) => r.enabled && r.keywords.some((k) => text.includes(k.toLowerCase()))
    );
    const guard = checkEscalation(msg);
    const flow = au.flows.find((f) => f.status === "enabled");
    let draft = "";
    let draftNote = "";

    if (guard.hit && guard.kind === "human") {
      draftNote = `Matched “${guard.rule.label}” → AI not called, straight to staff`;
    } else if (rule) {
      draft = rule.reply;
      draftNote = `Using the rule text, sent after ${rule.delayMinutes} min`;
    } else {
      try {
        draft = await callClaude(buildSystem(apps.ai, cust), msg);
        draftNote = "No keyword matched, AI writes a draft";
      } catch (e) {
        draftNote = "AI draft failed: " + e.message;
      }
    }

    const shadow = !au.masterEnabled;
    const res = {
      rule,
      guard,
      flow: rule ? flow : null,
      draft,
      draftNote,
      shadow,
    };
    setResult(res);

    if (rule) {
      setAu({
        keywordRules: au.keywordRules.map((r) =>
          r.id === rule.id ? { ...r, lastRunAt: new Date().toISOString(), runsToday: (r.runsToday || 0) + 1 } : r
        ),
      });
    }

    pushRun({
      type: guard.hit && guard.kind === "human" ? "fail" : shadow ? "shadow" : "success",
      title: `Simulated message · ${cust ? cust.name : "no customer"}`,
      detail:
        (rule ? `Matched rule “${rule.name}”` : guard.hit && guard.kind === "human" ? `To staff: ${guard.rule.label}` : "AI writes a draft") +
        (shadow ? " | matched, not sent (shadow mode)" : " | sent"),
    });
    logActivity("Automation switched", "Test bench", `Simulated message: ${msg.slice(0, 40)}`);
    setBusy(false);
  };

  const timeTravel = () => {
    const c = customers.find((x) => x.id === ttCustId);
    if (!c) return;
    const hits = [];
    if (c.stage === "awaiting_data" && days >= 1)
      hits.push("In “Awaiting details” for over 1 day → Follow Up, asking only for what is missing");
    if (c.stage === "awaiting_next_visit" && days >= 6 && days < 7)
      hits.push("Day 6 → send one friendly reminder");
    if (c.stage === "awaiting_next_visit" && days >= 7)
      hits.push("In “Awaiting next visit” for 7 days with no reply → moves to “Dormant”, follow-up stops");
    if (c.nextFollowUpDate && addDays(days) >= c.nextFollowUpDate && !QUIET_STAGES.includes(c.stage))
      hits.push(`Follow-up date ${c.nextFollowUpDate} reached → goes to the overdue list`);
    if (hits.length === 0) hits.push("No time-based rule is triggered in this period.");

    setTtResult({ name: c.name, stage: STAGE_MAP[c.stage]?.label, hits });
    pushRun({
      type: au.masterEnabled ? "success" : "shadow",
      title: `Fast-forward ${days} days · ${c.name}`,
      detail: hits.join("; ") + (au.masterEnabled ? "" : " | matched, not sent (shadow mode)"),
    });
    logActivity("Automation switched", "Test bench", `Fast-forward ${days} days: ${c.name}`);
  };

  const logTone = { success: "text-emerald-700 bg-emerald-50", fail: "text-red-700 bg-red-50", shadow: "text-slate-500 bg-slate-100" };

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-slate-700">Test bench</h2>

      <div className="rounded border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-medium">1 · Simulate a message</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Choose a customer">
            <select value={custId} onChange={(e) => setCustId(e.target.value)} className={inputCls}>
              <option value="">— Not selected —</option>
              {customers.slice(0, 300).map((c) => (
                <option key={c.id} value={c.id}>{c.name || c.whatsapp}</option>
              ))}
            </select>
          </Field>
          <Field label="Message">
            <input value={msg} onChange={(e) => setMsg(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <Btn variant="primary" className="mt-3" onClick={simulate} disabled={busy || !msg.trim()}>
          {busy ? <><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Running…</> : "Run the message flow"}
        </Btn>

        {result && (
          <div className="mt-3 space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
            <div
              className={cx(
                "inline-block rounded px-2 py-1 text-xs font-medium",
                result.shadow ? "bg-slate-300 text-slate-800" : "bg-emerald-600 text-white"
              )}
            >
              {result.shadow ? "Matched, not sent (shadow mode)" : "Sent"}
            </div>
            <div>
              <span className="text-slate-500">Matched: </span>
              {result.guard.hit && result.guard.kind === "human"
                ? <span className="font-medium text-red-700">To staff — {result.guard.rule.label}</span>
                : result.rule
                ? <span className="font-medium">Rule “{result.rule.name}”</span>
                : <span className="text-slate-600">No keyword rule matched</span>}
            </div>
            {result.flow && (
              <div><span className="text-slate-500">Flow: </span>{result.flow.name} → {result.flow.steps[1]?.title}</div>
            )}
            <div className="text-xs text-slate-500">{result.draftNote}</div>
            {result.draft && (
              <pre className="whitespace-pre-wrap rounded bg-white p-2 text-xs text-slate-800">{result.draft}</pre>
            )}
          </div>
        )}
      </div>

      <div className="rounded border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-medium">2 · Fast-forward time</h3>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[180px] flex-1">
            <Field label="Choose a customer">
              <select value={ttCustId} onChange={(e) => setTtCustId(e.target.value)} className={inputCls}>
                <option value="">— Not selected —</option>
                {customers.slice(0, 300).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.whatsapp} · {STAGE_MAP[c.stage]?.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-32">
            <Field label="Pretend this many days passed">
              <input type="number" min="1" value={days} onChange={(e) => setDays(Number(e.target.value))} className={inputCls} />
            </Field>
          </div>
          <Btn variant="primary" onClick={timeTravel} disabled={!ttCustId}>
            <FastForward className="mr-1 inline h-4 w-4" />Fast-forward
          </Btn>
        </div>
        {ttResult && (
          <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
            <div className="mb-1 text-xs text-slate-500">
              {ttResult.name} · now in “{ttResult.stage}”
            </div>
            <ul className="list-disc space-y-1 pl-4">
              {ttResult.hits.map((h, i) => <li key={i}>{h}</li>)}
            </ul>
          </div>
        )}
      </div>

      <div className="rounded border border-slate-200 bg-white">
        <div className="flex items-center border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-medium">3 · Run log</h3>
          <span className="ml-auto font-mono text-xs text-slate-400">Latest {au.runLog.length} / 50</span>
        </div>
        <ul className="divide-y divide-slate-100">
          {au.runLog.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-2 px-4 py-2 text-sm">
              <span className={cx("rounded px-1.5 py-0.5 text-[11px] font-medium", logTone[r.type])}>
                {r.type === "success" ? "Success" : r.type === "fail" ? "Hand to staff" : "Shadow"}
              </span>
              <span className="font-mono text-xs text-slate-400">{fmtTime(r.at)}</span>
              <span className="font-medium">{r.title}</span>
              <span className="w-full text-xs text-slate-500 sm:w-auto">{r.detail}</span>
            </li>
          ))}
          {au.runLog.length === 0 && (
            <li className="p-8 text-center text-sm text-slate-500">No runs yet. Run a simulation to see one.</li>
          )}
        </ul>
      </div>
    </section>
  );
}

/* ========================= 群发 Campaign =========================== */

const CAMPAIGN_STATUS = {
  draft: { label: "Draft", tone: "slate" },
  sending: { label: "Sending", tone: "teal" },
  paused: { label: "Paused", tone: "amber" },
  done: { label: "Done", tone: "green" },
  cancelled: { label: "Cancelled", tone: "red" },
};

function Campaigns({ apps, setApps, customers, logActivity, silentTimeline, setToast }) {
  const [building, setBuilding] = useState(false);
  const list = apps.campaigns;

  const setList = (next) => setApps((a) => ({ ...a, campaigns: next }));

  return (
    <div className="space-y-5">
      <div className="rounded border border-amber-300 bg-amber-100 px-4 py-3 text-sm font-medium text-amber-900">
        Sending is simulated. No messaging platform is connected yet.
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h1 className="text-lg font-semibold">Campaigns</h1>
          <p className="text-sm text-slate-500">Build list → write message → adjust → confirm sending speed.</p>
        </div>
        <Btn variant="primary" className="ml-auto" onClick={() => setBuilding(true)}>
          <Plus className="mr-1 inline h-4 w-4" />Create campaign
        </Btn>
      </div>

      {building && (
        <CampaignWizard
          customers={customers}
          existing={list}
          onCancel={() => setBuilding(false)}
          onCreate={(c) => {
            setList([c, ...list]);
            setBuilding(false);
            logActivity("Create campaign", c.name, `${c.recipients.length} recipients, sent over ${c.days} days`);
            setToast("Campaign created as a draft");
          }}
        />
      )}

      {list.map((c) => (
        <CampaignCard
          key={c.id}
          campaign={c}
          customers={customers}
          onChange={(next) => setList(list.map((x) => (x.id === c.id ? next : x)))}
          logActivity={logActivity}
          silentTimeline={silentTimeline}
          setToast={setToast}
        />
      ))}

      {list.length === 0 && !building && (
        <div className="rounded border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          No campaigns yet. The most common is New Product Listed. Start with “Create campaign”.
        </div>
      )}
    </div>
  );
}

function CampaignWizard({ customers, existing, onCancel, onCreate }) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("New Product Listed");
  const [f, setF] = useState({
    stages: [],
    lastContactDays: 90,
    channels: ["customer"],
    tags: [],
    purchase: "any",
  });
  const [ex, setEx] = useState({ tags: [], inOtherCampaign: true, needsReply: true });
  const [body, setBody] = useState(
    "Hi {{name}}, 我们上新品啦 ☺️ 欢迎到 Rasa Foodhub 机器试试看！\nThank you for your supporting ❤️"
  );
  const [removed, setRemoved] = useState([]);
  const [throttle, setThrottle] = useState({ secondsPer: 20, dailyCap: 200 });
  const [confirmed, setConfirmed] = useState(false);
  const [q, setQ] = useState("");
  const [pageNo, setPageNo] = useState(0);

  const allTags = useMemo(
    () => Array.from(new Set(customers.flatMap((c) => c.tags || []))),
    [customers]
  );
  const inOther = useMemo(() => {
    const s = new Set();
    existing.forEach((c) =>
      c.recipients.forEach((r) => {
        if (r.status !== "removed") s.add(r.id);
      })
    );
    return s;
  }, [existing]);

  /* 先算符合条件的，再逐条套排除，好交代 0 人是谁挡的 */
  const analysis = useMemo(() => {
    const cutoff = addDays(-f.lastContactDays);
    const base = customers.filter((c) => {
      if (f.stages.length && !f.stages.includes(c.stage)) return false;
      if (!f.channels.includes(c.contactType)) return false;
      if (f.tags.length && !(c.tags || []).some((t) => f.tags.includes(t))) return false;
      if (f.lastContactDays && (c.lastInteractionAt || "").slice(0, 10) < cutoff) return false;
      if (f.purchase === "yes" && !c.receiptAmount) return false;
      if (f.purchase === "no" && c.receiptAmount) return false;
      return true;
    });
    const reasons = [];
    let pool = base;
    const drop = (fn, label) => {
      const before = pool.length;
      pool = pool.filter((c) => !fn(c));
      const n = before - pool.length;
      if (n > 0) reasons.push({ label, n });
    };
    drop((c) => c.contactType === "supplier", "in supplier list");
    if (ex.tags.length) drop((c) => (c.tags || []).some((t) => ex.tags.includes(t)), `has excluded tag ${ex.tags.map(tagText).join(" / ")}`);
    if (ex.inOtherCampaign) drop((c) => inOther.has(c.id), "already in another campaign");
    if (ex.needsReply) drop((c) => c.needsReply || c.stage === "escalated", "being handled or needs reply");
    drop((c) => c.stage === "closed", "case closed");
    return { base: base.length, pool, reasons };
  }, [customers, f, ex, inOther]);

  const pool = analysis.pool;
  const active = pool.filter((c) => !removed.includes(c.id));
  const first = active[0];

  const render = (text, c) => text.replace(/\{\{name\}\}/g, c?.name || "亲");

  const schedule = useMemo(() => {
    const perDay = Math.max(1, throttle.dailyCap);
    const days = Math.max(1, Math.ceil(active.length / perDay));
    return { days, perDay };
  }, [active.length, throttle]);

  const filteredList = active.filter((c) =>
    (c.name + c.whatsapp).toLowerCase().includes(q.trim().toLowerCase())
  );
  const PER = 25;
  const pageRows = filteredList.slice(pageNo * PER, pageNo * PER + PER);

  const create = () => {
    const start = Date.now();
    const recipients = pool.map((c, i) => {
      const isRemoved = removed.includes(c.id);
      const idx = pool.slice(0, i).filter((x) => !removed.includes(x.id)).length;
      const dayOffset = Math.floor(idx / schedule.perDay);
      const withinDay = idx % schedule.perDay;
      return {
        id: c.id,
        name: c.name,
        whatsapp: c.whatsapp,
        status: isRemoved ? "removed" : "pending",
        scheduledAt: new Date(start + dayOffset * 864e5 + withinDay * throttle.secondsPer * 1000).toISOString(),
      };
    });
    onCreate({
      id: uid(),
      name,
      body,
      status: "draft",
      throttle,
      days: schedule.days,
      createdAt: new Date().toISOString(),
      recipients,
      summary: null,
    });
  };

  const Toggle = ({ on, onClick, children }) => (
    <button
      onClick={onClick}
      className={cx(
        "rounded border px-2 py-1 text-xs",
        on ? "border-teal-700 bg-teal-700 text-white" : "border-slate-300 bg-white text-slate-600"
      )}
    >
      {children}
    </button>
  );

  return (
    <div className="rounded border-2 border-teal-300 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <span className="text-sm font-semibold">Create campaign</span>
        <div className="flex gap-1">
          {["Build list", "Write message", "Adjust list", "Speed and confirm"].map((s, i) => (
            <span
              key={s}
              className={cx(
                "rounded px-2 py-0.5 text-xs",
                step === i + 1 ? "bg-teal-700 text-white" : "bg-slate-100 text-slate-500"
              )}
            >
              {i + 1} {s}
            </span>
          ))}
        </div>
        <button onClick={onCancel} className="ml-auto rounded p-1 hover:bg-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-4 p-4">
        {step === 1 && (
          <>
            <Field label="Campaign name">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </Field>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3 rounded border border-slate-200 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Filters</div>
                <div>
                  <div className="mb-1 text-xs text-slate-500">Stage (none selected = all)</div>
                  <div className="flex flex-wrap gap-1">
                    {STAGES.map((s) => (
                      <Toggle
                        key={s.id}
                        on={f.stages.includes(s.id)}
                        onClick={() =>
                          setF((v) => ({
                            ...v,
                            stages: v.stages.includes(s.id) ? v.stages.filter((x) => x !== s.id) : [...v.stages, s.id],
                          }))
                        }
                      >
                        {s.label}
                      </Toggle>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-xs text-slate-500">Source channel</div>
                  <div className="flex flex-wrap gap-1">
                    {CONTACT_TYPES.map((t) => (
                      <Toggle
                        key={t.id}
                        on={f.channels.includes(t.id)}
                        onClick={() =>
                          setF((v) => ({
                            ...v,
                            channels: v.channels.includes(t.id) ? v.channels.filter((x) => x !== t.id) : [...v.channels, t.id],
                          }))
                        }
                      >
                        {t.label}
                      </Toggle>
                    ))}
                  </div>
                </div>
                <Field label="Last contacted within (days)">
                  <input type="number" min="1" value={f.lastContactDays} onChange={(e) => setF({ ...f, lastContactDays: Number(e.target.value) })} className={inputCls} />
                </Field>
                <div>
                  <div className="mb-1 text-xs text-slate-500">Tags (none selected = any)</div>
                  <div className="flex flex-wrap gap-1">
                    {allTags.length === 0 && <span className="text-xs text-slate-400">No tags yet</span>}
                    {allTags.map((t) => (
                      <Toggle
                        key={t}
                        on={f.tags.includes(t)}
                        onClick={() => setF((v) => ({ ...v, tags: v.tags.includes(t) ? v.tags.filter((x) => x !== t) : [...v.tags, t] }))}
                      >
                        {tagText(t)}
                      </Toggle>
                    ))}
                  </div>
                </div>
                <Field label="Purchased / not purchased">
                  <select value={f.purchase} onChange={(e) => setF({ ...f, purchase: e.target.value })} className={inputCls}>
                    <option value="any">Any</option>
                    <option value="yes">Purchased (has receipt amount)</option>
                    <option value="no">Not purchased</option>
                  </select>
                </Field>
              </div>

              <div className="space-y-3 rounded border border-red-200 bg-red-50 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-red-700">Do not send to these customers</div>
                <p className="text-xs text-red-800">The supplier list is always excluded. This cannot be turned off.</p>
                <div>
                  <div className="mb-1 text-xs text-red-700">Excluded tags</div>
                  <div className="flex flex-wrap gap-1">
                    {allTags.map((t) => (
                      <Toggle
                        key={t}
                        on={ex.tags.includes(t)}
                        onClick={() => setEx((v) => ({ ...v, tags: v.tags.includes(t) ? v.tags.filter((x) => x !== t) : [...v.tags, t] }))}
                      >
                        {tagText(t)}
                      </Toggle>
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm text-red-900">
                  <input type="checkbox" checked={ex.inOtherCampaign} onChange={(e) => setEx({ ...ex, inOtherCampaign: e.target.checked })} />
                  Exclude people already in another campaign
                </label>
                <label className="flex items-center gap-2 text-sm text-red-900">
                  <input type="checkbox" checked={ex.needsReply} onChange={(e) => setEx({ ...ex, needsReply: e.target.checked })} />
                  Exclude people with an open complaint / needing a reply
                </label>
              </div>
            </div>

            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="text-sm font-medium">{pool.length} people match</div>
              {pool.length === 0 && (
                <div className="mt-1 space-y-1 text-sm font-medium text-red-600">
                  <div>{analysis.base} people match the filters, but all were excluded:</div>
                  <ul className="list-disc pl-5 font-normal">
                    {analysis.reasons.map((r, i) => (
                      <li key={i}>{r.n} — {r.label}</li>
                    ))}
                    {analysis.reasons.length === 0 && <li>Nobody matches the filters. Try more stages or a longer last-contact period.</li>}
                  </ul>
                </div>
              )}
              {pool.length > 0 && (
                <>
                  <div className="mt-1 text-xs text-slate-500">
                    {analysis.base} people match the filters
                    {analysis.reasons.map((r) => `, minus ${r.n} (${r.label})`).join("")}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {pool.slice(0, 8).map((c) => (
                      <span key={c.id} className="rounded bg-white px-2 py-0.5 text-xs">{c.name}</span>
                    ))}
                    {pool.length > 8 && <span className="text-xs text-slate-400">…and {pool.length - 8} more</span>}
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {step === 2 && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Field label="Message (you can use {{name}})">
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={10} className={inputCls} />
            </Field>
            <div>
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
                Preview · {first ? first.name : "no recipients"}
              </div>
              <div className="whitespace-pre-wrap rounded border border-slate-200 bg-emerald-50 p-3 text-sm">
                {render(body, first)}
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
                <input value={q} onChange={(e) => { setQ(e.target.value); setPageNo(0); }} placeholder="Search recipients" className={cx(inputCls, "pl-8")} />
              </div>
              <span className="font-mono text-xs text-slate-400">
                {active.length} in the list · {removed.length} removed
              </span>
            </div>
            <ul className="divide-y divide-slate-100 rounded border border-slate-200">
              {pool
                .filter((c) => (c.name + c.whatsapp).toLowerCase().includes(q.trim().toLowerCase()))
                .slice(pageNo * PER, pageNo * PER + PER)
                .map((c) => {
                  const out = removed.includes(c.id);
                  return (
                    <li key={c.id} className={cx("flex items-center gap-2 px-3 py-2 text-sm", out && "bg-slate-50 text-slate-400")}>
                      <span className={cx("font-medium", out && "line-through")}>{c.name}</span>
                      <span className="font-mono text-xs text-slate-400">{c.whatsapp}</span>
                      {out && <Pill>Removed</Pill>}
                      <Btn
                        className="ml-auto px-2 py-1 text-xs"
                        variant={out ? "default" : "danger"}
                        onClick={() =>
                          setRemoved((r) => (out ? r.filter((x) => x !== c.id) : [...r, c.id]))
                        }
                      >
                        {out ? "Put back" : "Remove"}
                      </Btn>
                    </li>
                  );
                })}
            </ul>
            <div className="flex items-center justify-center gap-2">
              <Btn disabled={pageNo === 0} onClick={() => setPageNo((p) => p - 1)}>Previous</Btn>
              <span className="text-xs text-slate-500">Page {pageNo + 1}</span>
              <Btn disabled={(pageNo + 1) * PER >= pool.length} onClick={() => setPageNo((p) => p + 1)}>Next</Btn>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Seconds between messages">
                <input type="number" min="1" value={throttle.secondsPer} onChange={(e) => setThrottle({ ...throttle, secondsPer: Number(e.target.value) })} className={inputCls} />
              </Field>
              <Field label="Daily limit (messages)">
                <input type="number" min="1" value={throttle.dailyCap} onChange={(e) => setThrottle({ ...throttle, dailyCap: Number(e.target.value) })} className={inputCls} />
              </Field>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="font-medium">
                {active.length} people · up to {schedule.perDay} per day · sent over {schedule.days} days
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Each person's send time is fixed when the list is created and does not change later.
              </div>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" />
              I confirm the list and sending speed. Create this campaign (it stays a draft until you press “Start sending”)
            </label>
          </>
        )}

        <div className="flex justify-between border-t border-slate-200 pt-3">
          <Btn onClick={step === 1 ? onCancel : () => setStep(step - 1)}>
            {step === 1 ? "Cancel" : "Back"}
          </Btn>
          {step < 4 ? (
            <Btn variant="primary" disabled={step === 1 && pool.length === 0} onClick={() => setStep(step + 1)}>
              Next step
            </Btn>
          ) : (
            <Btn variant="primary" disabled={!confirmed || active.length === 0} onClick={create}>
              Create campaign
            </Btn>
          )}
        </div>
      </div>
    </div>
  );
}

function CampaignCard({ campaign: cp, customers, onChange, logActivity, silentTimeline, setToast }) {
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const stRef = useRef(cp);
  stRef.current = cp;

  const total = cp.recipients.filter((r) => r.status !== "removed").length;
  const sent = cp.recipients.filter((r) => r.status === "sent").length;
  const skipped = cp.recipients.filter((r) => r.status === "skipped").length;
  const pct = total ? Math.round(((sent + skipped) / total) * 100) : 0;

  /* 模拟发送：加速跑，逐一送出前再检查一次状态 */
  useEffect(() => {
    if (cp.status !== "sending") {
      clearInterval(timer.current);
      return;
    }
    timer.current = setInterval(() => {
      const cur = stRef.current;
      const next = cur.recipients.find((r) => r.status === "pending");
      if (!next) {
        clearInterval(timer.current);
        const s = {
          sent: cur.recipients.filter((r) => r.status === "sent").length,
          skipped: cur.recipients.filter((r) => r.status === "skipped").length,
          removed: cur.recipients.filter((r) => r.status === "removed").length,
        };
        onChange({ ...cur, status: "done", summary: s });
        logActivity("Send campaign", cur.name, `Done: ${s.sent} sent, ${s.skipped} skipped, ${s.removed} removed`);
        setToast(`“${cur.name}” finished sending`);
        return;
      }
      const c = customers.find((x) => x.id === next.id);
      const skip =
        !c || c.needsReply || c.stage === "closed" || c.stage === "escalated" || c.contactType === "supplier";
      if (!skip) {
        silentTimeline(c.id, `Received campaign: ${cur.name} (simulated)`);
      }
      onChange({
        ...cur,
        recipients: cur.recipients.map((r) =>
          r.id === next.id ? { ...r, status: skip ? "skipped" : "sent", doneAt: new Date().toISOString() } : r
        ),
      });
    }, 420);
    return () => clearInterval(timer.current);
  }, [cp.status, customers]);

  const st = CAMPAIGN_STATUS[cp.status];

  return (
    <div className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <button onClick={() => setOpen(!open)} className="text-sm font-semibold hover:underline">
          {cp.name}
        </button>
        <Pill tone={st.tone}>{st.label}</Pill>
        <span className="font-mono text-xs text-slate-400">
          {total} people · over {cp.days} days · 1 message every {cp.throttle.secondsPer} s
        </span>
        <div className="ml-auto flex gap-2">
          {cp.status === "draft" && (
            <Btn
              variant="primary"
              onClick={() => {
                onChange({ ...cp, status: "sending" });
                logActivity("Send campaign", cp.name, `Started sending (simulated), ${total} recipients`);
              }}
            >
              <Play className="mr-1 inline h-4 w-4" />Start sending
            </Btn>
          )}
          {cp.status === "sending" && (
            <Btn onClick={() => { onChange({ ...cp, status: "paused" }); logActivity("Send campaign", cp.name, "Sending paused"); }}>
              <Pause className="mr-1 inline h-4 w-4" />Paused
            </Btn>
          )}
          {cp.status === "paused" && (
            <>
              <Btn variant="primary" onClick={() => { onChange({ ...cp, status: "sending" }); logActivity("Send campaign", cp.name, "Sending resumed"); }}>
                Resume
              </Btn>
              <Btn variant="danger" onClick={() => { onChange({ ...cp, status: "cancelled" }); logActivity("Send campaign", cp.name, "Campaign cancelled"); }}>
                Cancel
              </Btn>
            </>
          )}
        </div>
      </div>

      {(cp.status === "sending" || cp.status === "paused" || cp.status === "done") && (
        <div className="px-4 py-3">
          <div className="h-2 w-full overflow-hidden rounded bg-slate-200">
            <div className="h-full bg-teal-600 transition-all" style={{ width: pct + "%" }} />
          </div>
          <div className="mt-1 font-mono text-xs text-slate-500">
            {sent + skipped} / {total} · {sent} sent · {skipped} skipped
          </div>
        </div>
      )}

      {cp.summary && (
        <div className="mx-4 mb-3 rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Finished (simulated): {cp.summary.sent} sent, {cp.summary.skipped} skipped (became needs reply / closed / escalated before sending), {cp.summary.removed} removed when created.
        </div>
      )}

      {open && (
        <div className="border-t border-slate-200 p-4">
          <div className="mb-3 whitespace-pre-wrap rounded bg-slate-50 p-3 text-sm">{cp.body}</div>
          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200">
            {cp.recipients.slice(0, 200).map((r) => (
              <li key={r.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                <span className="font-medium">{r.name}</span>
                <span className="font-mono text-slate-400">{r.whatsapp}</span>
                <span className="ml-auto font-mono text-slate-400">
                  Scheduled {fmtTime(r.scheduledAt)}
                </span>
                <Pill tone={r.status === "sent" ? "green" : r.status === "skipped" ? "amber" : "slate"}>
                  {({ pending: "Pending", sent: "Sent", skipped: "Skipped", removed: "Removed" })[r.status]}
                </Pill>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ============================== Expiry ============================== */

/**
 * driver 群组回报的过期 / 回收 / 破损，以及 remote drop 核对。
 *
 * 资料从哪里来：桥接机把 WA_OPS_GROUPS 那个群组的讯息转进来，Worker 读成纪录
 * （src/expiry.js）。这一页只做三件事：确认系统拿不准的那几笔、看核对结果、看报表。
 * 系统拿不准的不进报表 —— 所以「待确认」那一栏要每天清空。
 */

const EXPIRY_REASON_LABEL = { in_machine: "Expired in machine", pickup_tray: "Collected from tray", damaged: "Damaged" };
const DROP_CHECK = {
  verified: { label: "Matched", tone: "green" },
  short: { label: "Short", tone: "red" },
  overdue: { label: "Overdue, not collected", tone: "amber" },
  pending: { label: "To collect", tone: "slate" },
  void: { label: "Void", tone: "slate" },
};
const ISSUE_TYPE_LABEL = { empty_slot: "Slot empty", low_stock: "Low stock", jammed: "Jammed", display: "Screen / payment device", other: "Other" };
const ISSUE_STATUS = {
  open: { label: "Waiting for reply", tone: "amber" },
  no_stock: { label: "No stock, restock / order", tone: "red" },
  restocked: { label: "Restocked", tone: "green" },
  false_alarm: { label: "False alarm", tone: "slate" },
};
const OPS_OUTCOME = {
  recorded: { label: "Recorded", tone: "green" },
  needs_review: { label: "To confirm", tone: "amber" },
  none: { label: "No record", tone: "slate" },
  failed: { label: "Could not load", tone: "red" },
};

/** 马来西亚当地日期 YYYY-MM-DD */
const mytDate = (offsetDays = 0) =>
  new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);

const monthRange = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, "0")}` };
};

const rm = (n) => `RM ${Number(n || 0).toFixed(2)}`;

async function opsCall(path, init) {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, cache: "no-store", ...init });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    const err = new Error(data.detail || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function downloadCsv(filename, rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // 开头加 BOM，Excel 打开中文才不会变乱码
  const text = "\ufeff" + rows.map((r) => r.map(esc).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Expiry({ machines, isAdmin, setToast }) {
  const [tab, setTab] = useState("review");
  const [products, setProducts] = useState([]);
  const [review, setReview] = useState([]);
  const [messages, setMessages] = useState({ list: [], groupsConfigured: null });
  const [issueCount, setIssueCount] = useState(0);
  const [err, setErr] = useState("");

  const machineName = useCallback(
    (id) => machines.find((m) => m.machineId === id)?.locationName || id || "—",
    [machines]
  );

  const loadProducts = useCallback(async () => {
    try {
      setProducts((await opsCall("/api/ops/products")).products);
    } catch (e) {
      setErr(e.message);
    }
  }, []);
  const loadReview = useCallback(async () => {
    try {
      setReview((await opsCall("/api/expiry?status=needs_review")).records);
    } catch (e) {
      setErr(e.message);
    }
  }, []);
  const loadMessages = useCallback(async () => {
    try {
      const d = await opsCall("/api/ops/messages?limit=200");
      setMessages({ list: d.messages, groupsConfigured: d.groupsConfigured });
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  const loadIssueCount = useCallback(async () => {
    try {
      setIssueCount((await opsCall("/api/ops/issues?status=outstanding")).issues.length);
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => {
    loadProducts();
    loadReview();
    loadMessages();
    loadIssueCount();
  }, [loadProducts, loadReview, loadMessages, loadIssueCount]);

  const msgById = useMemo(() => new Map(messages.list.map((m) => [m.id, m])), [messages.list]);

  const TABS = [
    { id: "review", label: `To confirm${review.length ? ` (${review.length})` : ""}` },
    { id: "issues", label: `Machine check${issueCount ? ` (${issueCount})` : ""}` },
    { id: "records", label: "All records" },
    { id: "drops", label: "Remote drop check" },
    { id: "report", label: "Report" },
    { id: "messages", label: "Group messages" },
    { id: "products", label: "Product costs" },
  ];

  return (
    <div className="space-y-4">
      <section className="rounded border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Expiry records</h2>
            <p className="text-xs text-slate-500">
              Driver commands are recorded directly. Photos are read by AI into “To confirm” and count in the report only after you check the photo and press Confirm.
              Empty slots seen in full machine photos are asked about in the group right away. Unsolved ones get a reminder at 8am every day.
            </p>
          </div>
        </div>
        {messages.groupsConfigured === 0 && (
          <div className="flex gap-2 border-b border-amber-100 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            The driver group is not set (WA_OPS_GROUPS), so group messages do not come in. See the Expiry section in the README for setup.
          </div>
        )}
        {err && (
          <div className="flex gap-2 border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {err}
            <button className="ml-auto text-xs underline" onClick={() => setErr("")}>Close</button>
          </div>
        )}
        <div className="flex gap-1 overflow-x-auto px-2 py-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cx(
                "shrink-0 rounded px-3 py-1.5 text-sm font-medium",
                tab === t.id ? "bg-teal-700 text-white" : "text-slate-600 hover:bg-slate-100"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>

      {tab === "review" && (
        <ExpiryReview
          records={review}
          machines={machines}
          products={products}
          msgById={msgById}
          reload={loadReview}
          setToast={setToast}
          setErr={setErr}
        />
      )}
      {tab === "issues" && (
        <ExpiryIssues machines={machines} machineName={machineName} msgById={msgById} setToast={setToast} setErr={setErr} onChange={loadIssueCount} />
      )}
      {tab === "records" && (
        <ExpiryRecords machines={machines} products={products} machineName={machineName} setToast={setToast} setErr={setErr} onChange={loadReview} />
      )}
      {tab === "drops" && (
        <ExpiryDrops machines={machines} products={products} machineName={machineName} setToast={setToast} setErr={setErr} />
      )}
      {tab === "report" && <ExpiryReport machineName={machineName} products={products} setErr={setErr} />}
      {tab === "messages" && <ExpiryMessages messages={messages.list} reload={loadMessages} />}
      {tab === "products" && (
        <ExpiryProducts products={products} isAdmin={isAdmin} reload={loadProducts} setToast={setToast} setErr={setErr} />
      )}
    </div>
  );
}

function ExpiryRecordEditor({ value, onChange, machines, products }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid gap-2 sm:grid-cols-6">
      <Field label="Date">
        <input type="date" value={value.foundDate} onChange={set("foundDate")} className={inputCls} />
      </Field>
      <Field label="Machine">
        <select value={value.machineId} onChange={set("machineId")} className={inputCls}>
          <option value="">— Choose machine —</option>
          {machines.filter((m) => m.status !== "retired").map((m) => (
            <option key={m.id} value={m.machineId}>{m.locationName}</option>
          ))}
        </select>
      </Field>
      <Field label="Product">
        <select value={value.productCode} onChange={set("productCode")} className={inputCls}>
          <option value="">— Choose product —</option>
          {products.map((p) => (
            <option key={p.code} value={p.code}>{p.code} · {p.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Qty">
        <input type="number" min="0" value={value.qty} onChange={set("qty")} className={inputCls} />
      </Field>
      <Field label="Expiry date">
        <input type="date" value={value.expiryDate || ""} onChange={set("expiryDate")} className={inputCls} />
      </Field>
      <Field label="Reason">
        <select value={value.reason} onChange={set("reason")} className={inputCls}>
          {Object.entries(EXPIRY_REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
    </div>
  );
}

function ExpiryReview({ records, machines, products, msgById, reload, setToast, setErr }) {
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState("");
  const draftOf = (r) => drafts[r.id] || r;

  const save = async (r, status) => {
    const d = draftOf(r);
    setBusy(r.id);
    try {
      await opsCall(`/api/expiry/${encodeURIComponent(r.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          foundDate: d.foundDate,
          machineId: d.machineId,
          productCode: d.productCode,
          qty: Number(d.qty),
          expiryDate: d.expiryDate || "",
          reason: d.reason,
          status,
          expectedUpdatedAt: r.updatedAt,
        }),
      });
      setDrafts((x) => { const n = { ...x }; delete n[r.id]; return n; });
      setToast(status === "void" ? "Voided" : "Confirmed");
      await reload();
    } catch (e) {
      setErr(e.status === 409 ? "Someone just changed this record. It has been reloaded, please check again." : e.message);
      if (e.status === 409) await reload();
    } finally {
      setBusy("");
    }
  };

  if (!records.length) {
    return (
      <section className="rounded border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">
        <Check className="mx-auto mb-2 h-6 w-6 text-emerald-600" />
        Nothing to confirm.
      </section>
    );
  }

  return (
    <div className="space-y-3">
      {records.map((r) => {
        const d = draftOf(r);
        const src = msgById.get(r.sourceMsgId);
        const ready = d.machineId && d.productCode && Number(d.qty) > 0;
        return (
          <section key={r.id} className="rounded border border-amber-200 bg-white">
            <div className="space-y-1 border-b border-slate-100 px-4 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone="amber">To confirm</Pill>
                <span className="text-slate-500">
                  Driver wrote: <span className="font-medium text-slate-800">{r.machineText || "(no machine)"}</span>
                  {" · "}
                  {r.productText || "(no product)"} {r.qty || "?"}
                </span>
              </div>
              {r.reviewNote && (
                <div className={cx("text-xs", r.reviewNote.startsWith("AI read the photo") ? "text-slate-500" : "text-amber-800")}>
                  {r.reviewNote.startsWith("AI read the photo") ? r.reviewNote : `Check carefully: ${r.reviewNote}`}
                </div>
              )}
              {src && (
                <div className="text-xs text-slate-500">
                  Original message ({src.senderName || src.sender}, {new Date(src.ts).toLocaleString("en-GB")}):
                  {src.hasMedia && <Pill>Photo</Pill>} {src.body || <span className="text-slate-400">(photo only)</span>}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-4 p-4 sm:flex-row">
              {src?.hasPhoto && (
                <a
                  href={`/api/ops/media/${encodeURIComponent(src.id)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0"
                  title="Click to see the original"
                >
                  <img
                    src={`/api/ops/media/${encodeURIComponent(src.id)}`}
                    alt="Photo from the driver"
                    loading="lazy"
                    className="h-48 w-48 rounded border border-slate-200 bg-slate-50 object-contain"
                  />
                </a>
              )}
              <div className="min-w-0 flex-1">
                <ExpiryRecordEditor value={d} onChange={(v) => setDrafts((x) => ({ ...x, [r.id]: v }))} machines={machines} products={products} />
                {src?.hasMedia && !src?.hasPhoto && (
                  <p className="mt-2 text-xs text-slate-400">This photo was not kept (too large or older than 60 days). See the original in the WhatsApp group.</p>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 px-4 py-2">
              <Btn variant="danger" disabled={busy === r.id} onClick={() => save(r, "void")}>Void</Btn>
              <Btn variant="primary" disabled={busy === r.id || !ready} onClick={() => save(r, "confirmed")}>
                {busy === r.id ? <Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> : <Check className="mr-1 inline h-4 w-4" />}
                Confirm
              </Btn>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function ExpiryRecords({ machines, products, machineName, setToast, setErr, onChange }) {
  const [month, setMonth] = useState(mytDate().slice(0, 7));
  const [status, setStatus] = useState("");
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { from, to } = monthRange(month);
      const qs = new URLSearchParams({ from, to, ...(status ? { status } : {}) });
      setRecords((await opsCall(`/api/expiry?${qs}`)).records);
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [month, status, setErr]);
  useEffect(() => { load(); }, [load]);

  const cost = useMemo(() => new Map(products.map((p) => [p.code, p.unitCost])), [products]);

  const add = async () => {
    try {
      await opsCall("/api/expiry", { method: "POST", body: JSON.stringify({ record: { ...draft, qty: Number(draft.qty) } }) });
      setDraft(null);
      setToast("Added");
      await load();
      onChange();
    } catch (e) {
      setErr(e.message);
    }
  };

  const voidIt = async (r) => {
    if (!window.confirm(`Void this record?\n${machineName(r.machineId)} · ${r.productCode} ${r.qty}`)) return;
    try {
      await opsCall(`/api/expiry/${encodeURIComponent(r.id)}`, { method: "PATCH", body: JSON.stringify({ status: "void", expectedUpdatedAt: r.updatedAt }) });
      await load();
    } catch (e) {
      setErr(e.message);
    }
  };

  const exportCsv = () =>
    downloadCsv(`expiry-${month}.csv`, [
      ["Date", "Machine", "Product", "Qty", "Expiry date", "Reason", "Status", "Unit cost", "Amount", "Notes", "Last modified by"],
      ...records.map((r) => [
        r.foundDate, machineName(r.machineId) || r.machineText, r.productCode || r.productText, r.qty, r.expiryDate,
        EXPIRY_REASON_LABEL[r.reason], r.status, cost.get(r.productCode) ?? "", ((cost.get(r.productCode) || 0) * r.qty).toFixed(2),
        r.reviewNote || r.note, r.updatedBy,
      ]),
    ]);

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 px-4 py-3">
        <Field label="Month">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
            <option value="">All</option>
            <option value="confirmed">Confirmed</option>
            <option value="needs_review">To confirm</option>
            <option value="void">Void</option>
          </select>
        </Field>
        <div className="ml-auto flex gap-2">
          <Btn onClick={exportCsv} disabled={!records.length}>Export CSV</Btn>
          <Btn onClick={() => setDraft({ foundDate: mytDate(), machineId: "", productCode: "", qty: 1, expiryDate: "", reason: "in_machine" })}>
            <Plus className="mr-1 inline h-4 w-4" />Add manually
          </Btn>
        </div>
      </div>

      {draft && (
        <div className="space-y-2 border-b border-teal-200 bg-teal-50/40 p-4">
          <ExpiryRecordEditor value={draft} onChange={setDraft} machines={machines} products={products} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setDraft(null)}>Cancel</Btn>
            <Btn variant="primary" disabled={!draft.machineId || !draft.productCode || !(Number(draft.qty) > 0)} onClick={add}>Add</Btn>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Machine</th>
              <th className="px-3 py-2">Product</th>
              <th className="px-3 py-2 text-right">Qty</th>
              <th className="px-3 py-2">Expiry date</th>
              <th className="px-3 py-2">Reason</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {records.map((r) => (
              <tr key={r.id} className={cx("hover:bg-slate-50", r.status === "void" && "text-slate-400 line-through")}>
                <td className="px-3 py-2 font-mono text-xs">{r.foundDate}</td>
                <td className="px-3 py-2">{r.machineId ? machineName(r.machineId) : <span className="text-amber-700">{r.machineText || "?"}</span>}</td>
                <td className="px-3 py-2">{r.productCode || <span className="text-amber-700">{r.productText || "?"}</span>}</td>
                <td className="px-3 py-2 text-right">{r.qty}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.expiryDate || "—"}</td>
                <td className="px-3 py-2">{EXPIRY_REASON_LABEL[r.reason]}</td>
                <td className="px-3 py-2">
                  <Pill tone={r.status === "confirmed" ? "green" : r.status === "needs_review" ? "amber" : "slate"}>
                    {{ confirmed: "Confirmed", needs_review: "To confirm", void: "Void" }[r.status]}
                  </Pill>
                </td>
                <td className="px-3 py-2 text-right">{rm((cost.get(r.productCode) || 0) * r.qty)}</td>
                <td className="px-3 py-2 text-right">
                  {r.status !== "void" && (
                    <Btn variant="ghost" onClick={() => voidIt(r)}><Trash2 className="h-4 w-4" /></Btn>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!records.length && (
          <div className="px-4 py-8 text-center text-sm text-slate-500">{loading ? "Loading…" : "No records this month."}</div>
        )}
      </div>
    </section>
  );
}

function ExpiryDrops({ machines, products, machineName, setToast, setErr }) {
  const [month, setMonth] = useState(mytDate().slice(0, 7));
  const [data, setData] = useState({ drops: [], overdueDays: 8 });
  const [draft, setDraft] = useState(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      const { from, to } = monthRange(month);
      const d = await opsCall(`/api/drops?${new URLSearchParams({ from, to })}`);
      setData({ drops: d.drops, overdueDays: d.overdueDays });
    } catch (e) {
      setErr(e.message);
    }
  }, [month, setErr]);
  useEffect(() => { load(); }, [load]);

  const patch = async (d, body, msg) => {
    try {
      await opsCall(`/api/drops/${encodeURIComponent(d.id)}`, { method: "PATCH", body: JSON.stringify(body) });
      setToast(msg);
      await load();
    } catch (e) {
      setErr(e.message);
    }
  };

  const add = async () => {
    try {
      await opsCall("/api/drops", { method: "POST", body: JSON.stringify({ drop: { ...draft, qty: Number(draft.qty) } }) });
      setDraft(null);
      setToast("Drop added");
      await load();
    } catch (e) {
      setErr(e.message);
    }
  };

  const counts = useMemo(() => {
    const c = {};
    for (const d of data.drops) c[d.check] = (c[d.check] || 0) + 1;
    return c;
  }, [data.drops]);
  const shown = filter ? data.drops.filter((d) => d.check === filter) : data.drops;
  const takenTotal = data.drops.reduce((s, d) => s + (d.taken || 0), 0);

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 px-4 py-3">
        <Field label="Month">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
        </Field>
        <div className="flex flex-wrap gap-1 pb-1">
          <button onClick={() => setFilter("")} className={cx("rounded px-2 py-1 text-xs", !filter ? "bg-slate-800 text-white" : "bg-slate-100")}>
            All {data.drops.length}
          </button>
          {Object.entries(DROP_CHECK).map(([k, v]) => (
            <button key={k} onClick={() => setFilter(k)} className={cx("rounded px-2 py-1 text-xs", filter === k ? "bg-slate-800 text-white" : "bg-slate-100")}>
              {v.label} {counts[k] || 0}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-2">
          <Btn onClick={() => setDraft({ dropDate: mytDate(), machineId: "", productCode: "", qty: 1 })}>
            <Plus className="mr-1 inline h-4 w-4" />Add manually
          </Btn>
        </div>
      </div>

      <div className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">
        How it is checked: each drop is matched, oldest first, with “Collected from tray” records for the same machine and product on or after the drop date.
        Not collected after {data.overdueDays} days counts as overdue. If Khai finds the tray empty, send <span className="font-mono">ZERO machine product</span> in the group.
        {takenTotal > 0 && <span className="ml-1 font-medium text-red-700">{takenTotal} pcs missing this month.</span>}
      </div>

      {draft && (
        <div className="grid gap-2 border-b border-teal-200 bg-teal-50/40 p-4 sm:grid-cols-5">
          <Field label="Drop date">
            <input type="date" value={draft.dropDate} onChange={(e) => setDraft({ ...draft, dropDate: e.target.value })} className={inputCls} />
          </Field>
          <Field label="Machine">
            <select value={draft.machineId} onChange={(e) => setDraft({ ...draft, machineId: e.target.value })} className={inputCls}>
              <option value="">— Choose machine —</option>
              {machines.filter((m) => m.status !== "retired").map((m) => <option key={m.id} value={m.machineId}>{m.locationName}</option>)}
            </select>
          </Field>
          <Field label="Product">
            <select value={draft.productCode} onChange={(e) => setDraft({ ...draft, productCode: e.target.value })} className={inputCls}>
              <option value="">— Choose product —</option>
              {products.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
            </select>
          </Field>
          <Field label="Qty">
            <input type="number" min="1" value={draft.qty} onChange={(e) => setDraft({ ...draft, qty: e.target.value })} className={inputCls} />
          </Field>
          <div className="flex items-end justify-end gap-2">
            <Btn onClick={() => setDraft(null)}>Cancel</Btn>
            <Btn variant="primary" disabled={!draft.machineId || !draft.productCode || !(Number(draft.qty) > 0)} onClick={add}>Add</Btn>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Drop date</th>
              <th className="px-3 py-2">Machine</th>
              <th className="px-3 py-2">Product</th>
              <th className="px-3 py-2 text-right">Drop</th>
              <th className="px-3 py-2 text-right">Collected</th>
              <th className="px-3 py-2 text-right">Missing</th>
              <th className="px-3 py-2">Check</th>
              <th className="px-3 py-2">Recorded by</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((d) => (
              <tr key={d.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-mono text-xs">{d.dropDate}</td>
                <td className="px-3 py-2">{d.machineId ? machineName(d.machineId) : <span className="text-amber-700">{d.machineText || "?"}</span>}</td>
                <td className="px-3 py-2">{d.productCode}</td>
                <td className="px-3 py-2 text-right">{d.qty}</td>
                <td className="px-3 py-2 text-right">{d.got}</td>
                <td className={cx("px-3 py-2 text-right", d.taken ? "font-semibold text-red-700" : "")}>{d.taken || ""}</td>
                <td className="px-3 py-2">
                  <Pill tone={DROP_CHECK[d.check].tone}>{DROP_CHECK[d.check].label}</Pill>
                  {d.zeroConfirmed && <span className="ml-1 text-xs text-slate-500">(tray reported empty)</span>}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">{d.loggedBy}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  {d.status !== "void" && !d.zeroConfirmed && ["pending", "overdue"].includes(d.check) && (
                    <Btn variant="ghost" onClick={() => patch(d, { zeroConfirmed: true }, "Marked tray as empty")}>Tray empty</Btn>
                  )}
                  {d.zeroConfirmed && (
                    <Btn variant="ghost" onClick={() => patch(d, { zeroConfirmed: false }, "Cancelled")}>Undo empty</Btn>
                  )}
                  {d.status !== "void" && (
                    <Btn variant="ghost" onClick={() => window.confirm("Void this drop?") && patch(d, { status: "void" }, "Voided")}>
                      <Trash2 className="h-4 w-4" />
                    </Btn>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <div className="px-4 py-8 text-center text-sm text-slate-500">No drop records.</div>}
      </div>
    </section>
  );
}

function ExpiryBars({ title, rows, label }) {
  const max = Math.max(1, ...rows.map((r) => r.cost));
  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold">{title}</div>
      <div className="space-y-1.5 p-4">
        {rows.length === 0 && <div className="text-sm text-slate-400">No data</div>}
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[8rem_1fr_7rem] items-center gap-2 text-sm">
            <span className="truncate" title={label(r.key)}>{label(r.key)}</span>
            <div className="h-3 rounded bg-slate-100">
              <div className="h-3 rounded bg-teal-600" style={{ width: `${(r.cost / max) * 100}%` }} />
            </div>
            <span className="text-right font-mono text-xs">{r.qty} pcs · {rm(r.cost)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ExpiryReport({ machineName, products, setErr }) {
  const [from, setFrom] = useState(mytDate(-6));
  const [to, setTo] = useState(mytDate());
  const [report, setReport] = useState(null);

  const load = useCallback(async () => {
    try {
      setReport((await opsCall(`/api/expiry/report?${new URLSearchParams({ from, to })}`)).report);
    } catch (e) {
      setErr(e.message);
    }
  }, [from, to, setErr]);
  useEffect(() => { load(); }, [load]);

  const preset = (days) => { setFrom(mytDate(-(days - 1))); setTo(mytDate()); };
  const productName = (code) => products.find((p) => p.code === code)?.name || code || "—";
  const matrixProducts = useMemo(() => [...new Set((report?.matrix || []).map((m) => m.productCode))].sort(), [report]);
  const matrixMachines = useMemo(() => [...new Set((report?.matrix || []).map((m) => m.machineId))], [report]);
  const cell = (mid, pc) => report?.matrix.find((m) => m.machineId === mid && m.productCode === pc);

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-end gap-2 rounded border border-slate-200 bg-white px-4 py-3">
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} /></Field>
        <Btn onClick={() => preset(7)}>Last 7 days</Btn>
        <Btn onClick={() => { const r = monthRange(mytDate().slice(0, 7)); setFrom(r.from); setTo(r.to); }}>This month</Btn>
        {report && (
          <div className="ml-auto text-right">
            <div className="text-xs text-slate-500">Confirmed loss</div>
            <div className="text-lg font-semibold">{report.total.qty} pcs · {rm(report.total.cost)}</div>
          </div>
        )}
      </section>
      {report?.pendingReview > 0 && (
        <div className="flex gap-2 rounded border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />{report.pendingReview} records still to confirm. They are not included above.
        </div>
      )}
      {report && (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <ExpiryBars title="By machine" rows={report.byMachine} label={machineName} />
            <ExpiryBars title="By product" rows={report.byProduct} label={productName} />
            <ExpiryBars title="By reason" rows={report.byReason} label={(k) => EXPIRY_REASON_LABEL[k] || k} />
          </div>
          <section className="rounded border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold">Machine × product (pcs)</div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Machine</th>
                    {matrixProducts.map((p) => <th key={p} className="px-3 py-2 text-right">{p}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matrixMachines.map((mid) => (
                    <tr key={mid}>
                      <td className="px-3 py-2">{machineName(mid)}</td>
                      {matrixProducts.map((p) => {
                        const c = cell(mid, p);
                        return <td key={p} className={cx("px-3 py-2 text-right", c?.qty >= 5 && "font-semibold text-red-700")}>{c?.qty || ""}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              {!matrixMachines.length && <div className="px-4 py-6 text-center text-sm text-slate-400">No confirmed loss in this period.</div>}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function ExpiryMessages({ messages, reload }) {
  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex items-center border-b border-slate-200 px-4 py-2">
        <div className="text-sm font-semibold">Group messages (latest 200)</div>
        <Btn variant="ghost" className="ml-auto" onClick={reload}><RefreshCw className="h-4 w-4" /></Btn>
      </div>
      <div className="divide-y divide-slate-100">
        {messages.map((m) => (
          <div key={m.id} className="space-y-0.5 px-4 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-medium text-slate-700">{m.fromMe ? "(company number)" : m.senderName || m.sender}</span>
              <span>{new Date(m.ts).toLocaleString("en-GB")}</span>
              {m.hasMedia && (m.hasPhoto ? (
                <a href={`/api/ops/media/${encodeURIComponent(m.id)}`} target="_blank" rel="noreferrer" className="text-teal-700 underline">Photo</a>
              ) : <Pill>Photo</Pill>)}
              <Pill>{{ command: "Command", ai: "AI read", ignored: "Ignored" }[m.kind]}</Pill>
              {m.kind !== "ignored" && <Pill tone={OPS_OUTCOME[m.outcome].tone}>{OPS_OUTCOME[m.outcome].label}</Pill>}
            </div>
            <div className="whitespace-pre-wrap">{m.body || <span className="text-slate-400">(photo only)</span>}</div>
            {m.detail && <div className="text-xs text-amber-800">{m.detail}</div>}
          </div>
        ))}
        {!messages.length && <div className="px-4 py-8 text-center text-sm text-slate-500">No group messages yet.</div>}
      </div>
    </section>
  );
}

function ExpiryProducts({ products, isAdmin, reload, setToast, setErr }) {
  const [rows, setRows] = useState(products);
  useEffect(() => setRows(products), [products]);
  const set = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  const save = async () => {
    try {
      await opsCall("/api/ops/products", {
        method: "PUT",
        body: JSON.stringify({ products: rows.map((r) => ({ ...r, unitCost: Number(r.unitCost), shelfDays: Number(r.shelfDays) })) }),
      });
      setToast("Product costs saved");
      await reload();
    } catch (e) {
      setErr(e.message);
    }
  };

  return (
    <section className="rounded border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
        <div>
          <div className="text-sm font-semibold">Products and unit cost</div>
          <p className="text-xs text-slate-500">
            Cost = ingredients + packaging (no labour). Aliases are the ways a driver may write it, one per line. Group commands and AI both use this list.
          </p>
        </div>
        {isAdmin && (
          <div className="ml-auto flex gap-2">
            <Btn onClick={() => setRows([...rows, { code: "", name: "", aliases: "", unitCost: 0, shelfDays: 0, active: true }])}>
              <Plus className="mr-1 inline h-4 w-4" />Add product
            </Btn>
            <Btn variant="primary" onClick={save}>Save</Btn>
          </div>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Code</th>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Aliases</th>
              <th className="px-3 py-2 text-right">Unit cost RM</th>
              <th className="px-3 py-2 text-right">Shelf life (days)</th>
              <th className="px-3 py-2">In use</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((p, i) => (
              <tr key={i}>
                <td className="px-3 py-2">
                  {isAdmin && !p.updatedAt ? (
                    <input value={p.code} onChange={(e) => set(i, "code", e.target.value.toUpperCase())} className={cx(inputCls, "w-20 font-mono")} />
                  ) : (
                    <span className="font-mono">{p.code}</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {isAdmin ? <input value={p.name} onChange={(e) => set(i, "name", e.target.value)} className={inputCls} /> : p.name}
                </td>
                <td className="px-3 py-2">
                  {isAdmin ? (
                    <textarea rows={2} value={p.aliases} onChange={(e) => set(i, "aliases", e.target.value)} className={cx(inputCls, "text-xs")} />
                  ) : (
                    <span className="text-xs text-slate-500">{String(p.aliases || "").split("\n").filter(Boolean).join(", ")}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  {isAdmin ? (
                    <input type="number" step="0.01" min="0" value={p.unitCost} onChange={(e) => set(i, "unitCost", e.target.value)} className={cx(inputCls, "w-24 text-right")} />
                  ) : (
                    Number(p.unitCost).toFixed(2)
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  {isAdmin ? (
                    <input type="number" min="0" value={p.shelfDays} onChange={(e) => set(i, "shelfDays", e.target.value)} className={cx(inputCls, "w-20 text-right")} />
                  ) : (
                    p.shelfDays
                  )}
                </td>
                <td className="px-3 py-2">
                  <input type="checkbox" disabled={!isAdmin} checked={p.active !== false} onChange={(e) => set(i, "active", e.target.checked)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!isAdmin && <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Only admins can change costs.</div>}
    </section>
  );
}

function ExpiryIssues({ machines, machineName, msgById, setToast, setErr, onChange }) {
  const [filter, setFilter] = useState("outstanding");
  const [issues, setIssues] = useState([]);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const qs = filter === "all" ? `from=${mytDate(-30)}` : "status=outstanding";
      setIssues((await opsCall(`/api/ops/issues?${qs}`)).issues);
    } catch (e) {
      setErr(e.message);
    }
  }, [filter, setErr]);
  useEffect(() => { load(); }, [load]);

  const patch = async (i, body, msg) => {
    setBusy(i.id);
    try {
      await opsCall(`/api/ops/issues/${encodeURIComponent(i.id)}`, { method: "PATCH", body: JSON.stringify(body) });
      setToast(msg);
      await load();
      onChange();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-3">
      <section className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-white px-4 py-3">
        {[["outstanding", "Open"], ["all", "All, last 30 days"]].map(([k, v]) => (
          <button key={k} onClick={() => setFilter(k)} className={cx("rounded px-3 py-1 text-sm", filter === k ? "bg-slate-800 text-white" : "bg-slate-100")}>
            {v}
          </button>
        ))}
        <span className="ml-auto text-xs text-slate-500">
          Replying in the group also works: <span className="font-mono">HABIS #12</span> (no stock) / <span className="font-mono">ISI #12</span> (restocked) / <span className="font-mono">OK #12</span> (false alarm).
        </span>
      </section>

      {!issues.length && (
        <section className="rounded border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">
          <Check className="mx-auto mb-2 h-6 w-6 text-emerald-600" />
          {filter === "outstanding" ? "No open machine issues." : "No machine issues in the last 30 days."}
        </section>
      )}

      {issues.map((i) => {
        const src = msgById.get(i.sourceMsgId);
        const st = ISSUE_STATUS[i.status];
        const live = i.status === "open" || i.status === "no_stock";
        return (
          <section key={i.id} className={cx("rounded border bg-white", i.status === "no_stock" ? "border-red-200" : live ? "border-amber-200" : "border-slate-200")}>
            <div className="flex flex-col gap-4 p-4 sm:flex-row">
              {src?.hasPhoto && (
                <a href={`/api/ops/media/${encodeURIComponent(src.id)}`} target="_blank" rel="noreferrer" className="shrink-0" title="Click to see the original">
                  <img
                    src={`/api/ops/media/${encodeURIComponent(src.id)}`}
                    alt="Machine photo"
                    loading="lazy"
                    className="h-40 w-40 rounded border border-slate-200 bg-slate-50 object-contain"
                  />
                </a>
              )}
              <div className="min-w-0 flex-1 space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-semibold">#{i.no}</span>
                  <Pill tone={st.tone}>{st.label}</Pill>
                  <span className="text-xs text-slate-500">{i.foundDate}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {i.machineId ? (
                    <span className="font-medium">{machineName(i.machineId)}</span>
                  ) : (
                    <select
                      value=""
                      onChange={(e) => patch(i, { machineId: e.target.value }, "Machine filled in")}
                      className={cx(inputCls, "w-48 border-amber-400")}
                    >
                      <option value="">{i.machineText ? `Which machine is “${i.machineText}”?` : "Machine unclear, choose one"}</option>
                      {machines.filter((m) => m.status !== "retired").map((m) => <option key={m.id} value={m.machineId}>{m.locationName}</option>)}
                    </select>
                  )}
                  <span>{ISSUE_TYPE_LABEL[i.issueType]}</span>
                  {i.slot && <span>Slot <span className="font-mono">{i.slot}</span></span>}
                  {i.productText && <span className="text-slate-600">Usually holds: {i.productText}</span>}
                </div>
                {i.detail && <div className="text-xs text-slate-500">{i.detail}</div>}
                {!live && i.updatedBy && <div className="text-xs text-slate-400">Closed by {i.updatedBy}</div>}
              </div>
              {live && (
                <div className="flex shrink-0 flex-row gap-2 sm:flex-col">
                  {i.status === "open" && (
                    <Btn variant="danger" disabled={busy === i.id} onClick={() => patch(i, { status: "no_stock" }, `#${i.no} marked no stock`)}>No stock</Btn>
                  )}
                  <Btn variant="primary" disabled={busy === i.id} onClick={() => patch(i, { status: "restocked" }, `#${i.no} restocked`)}>Restocked</Btn>
                  <Btn disabled={busy === i.id} onClick={() => patch(i, { status: "false_alarm" }, `#${i.no} marked false alarm`)}>False alarm</Btn>
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
