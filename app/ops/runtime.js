/**
 * 每日营运页底下的小引擎：拿资料、算、重画、存档。
 *
 *   dash.data(id)          原始资料或 calc 的结果 → { status, data, truncated }
 *   dash.calc(id, {...})   从别的资料算出来的东西；资料没变就不重算
 *   dash.draw(name[, fn])  给 fn = 登记怎么画 [data-draw=name]；没给 = 现在重画
 *   dash.onData(fn)        资料每次变动都会叫一次
 *   claude.use("db")       存档（每一笔各自一个请求，互不覆盖）
 *   claude.use("assets")   照片
 */

const REFRESH_MS = 60_000;
const LIMIT = 2000;
/** 路径里的集合名 → 画面用的资料名 */
const SOURCE_OF = { expired: "expm" };

async function call(path, init) {
  const r = await fetch("/api/opsdash" + path, { credentials: "include", ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.ok) throw new Error(body.detail || body.error || "HTTP " + r.status);
  return body;
}

export function createRuntime(root, { onStatus = () => {} } = {}) {
  let store = null, raw = "", version = 0, failed = false, alive = true, timer = null, writes = 0;
  const calcs = new Map(), draws = new Map(), listeners = [], windowEvents = [];

  const data = (id) => {
    if (!store) return { status: failed ? "error" : "loading", data: [] };
    const c = calcs.get(id);
    if (!c) return id in store ? { status: "ok", data: store[id], truncated: store[id].length >= LIMIT } : { status: "missing", data: [] };
    if (c.version !== version) {
      c.version = version;
      try {
        c.result = { status: "ok", data: c.fn(...c.inputs.map((i) => data(i).data)) };
      } catch (e) {
        console.error("[ops] " + id, e);
        c.result = { status: "error", data: [] };
      }
    }
    return c.result;
  };

  const paint = (name) => {
    const fn = draws.get(name);
    if (fn) for (const el of root.querySelectorAll(`[data-draw="${name}"]`)) {
      // 一块画坏了不要连累其它块
      try { fn(el); } catch (e) { console.error("[ops] draw " + name, e); }
    }
  };
  const repaint = () => { for (const name of draws.keys()) paint(name); listeners.forEach((f) => f()); };

  const dash = {
    data,
    calc: (id, { inputs, fn }) => calcs.set(id, { inputs, fn, version: -1, result: null }),
    draw: (name, fn) => (fn ? draws.set(name, fn) : paint(name)),
    onData: (fn) => listeners.push(fn),
  };

  async function load() {
    const before = writes;
    try {
      const body = await call("/data");
      // 读到一半有人（自己）存了东西，这份就是旧的 —— 丢掉，等下一轮
      if (!alive || before !== writes) return;
      failed = false;
      const text = JSON.stringify(body.data);
      if (text !== raw) { raw = text; store = body.data; version++; repaint(); }
      onStatus({ ok: true, isAdmin: body.isAdmin, empty: !body.data.machines.length, sales: body.data.sales });
    } catch (e) {
      if (!alive) return;
      if (!store) { failed = true; repaint(); }
      onStatus({ ok: false, error: String(e.message || e) });
    }
  }

  /** 存档成功后先更新画面上的那一笔，再重新读一次 */
  const applied = (coll, id, doc) => {
    writes++;
    const key = SOURCE_OF[coll] || coll;
    if (store?.[key]) {
      store = { ...store, [key]: [...store[key].filter((r) => r.id !== id), ...(doc ? [doc] : [])] };
      raw = ""; version++; repaint();
    }
    load();
  };
  const send = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const db = {
    collection: (path) => {
      const coll = path.split("/").pop();
      return { add: async (row) => { const r = await call("/docs/" + coll, send("POST", row)); applied(coll, r.doc.id, r.doc); } };
    },
    doc: (path) => {
      const parts = path.split("/"), id = parts.pop(), coll = parts.pop();
      const url = `/docs/${coll}/${encodeURIComponent(id)}`;
      return {
        set: async (row) => { const r = await call(url, send("PUT", row)); applied(coll, id, r.doc); },
        update: async (row) => { const r = await call(url, send("PATCH", row)); applied(coll, id, r.doc); },
        delete: async () => { await call(url, { method: "DELETE" }); applied(coll, id, null); },
      };
    },
  };
  const assets = {
    upload: (blob) => call("/photos", { method: "POST", headers: { "content-type": blob.type || "image/jpeg" }, body: blob }),
    delete: (id) => call("/photos/" + id, { method: "DELETE" }),
  };

  const on = (type, fn, target = window) => { target.addEventListener(type, fn); windowEvents.push([target, type, fn]); };

  return {
    dash,
    claude: { use: async (name) => ({ db, assets })[name] },
    on,
    start() {
      repaint();
      load();
      timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
      on("visibilitychange", () => { if (!document.hidden) load(); }, document);
      on("ops-reload", load);
    },
    stop() {
      alive = false;
      clearInterval(timer);
      windowEvents.forEach(([t, type, fn]) => t.removeEventListener(type, fn));
      root.replaceChildren();
    },
  };
}
