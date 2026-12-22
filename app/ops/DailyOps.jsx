import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Upload } from "lucide-react";
import { mountDashboard } from "./dashboard.js";

/** 每日营运：销售、过期、driver 班表、机器历史。画面在 dashboard.js，这里只负责挂上去与汇入。 */
export default function DailyOps({ isAdmin, setToast }) {
  const host = useRef(null);
  const [status, setStatus] = useState({ ok: true });

  useEffect(() => {
    const stop = mountDashboard(host.current, { onStatus: setStatus });
    // 销售与 5 key points 只给 admin —— 伺服器本来就不送，这里只是不要留一块空白
    if (!isAdmin) host.current.querySelectorAll("#sale, #top5, #pending").forEach((n) => n.remove());
    return stop;
  }, [isAdmin]);

  return (
    <div className="space-y-4">
      {!status.ok && (
        <div className="flex items-center gap-2 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" /> 读不到最新资料（{status.error}）。画面上的可能是旧的，重新整理再试一次。
        </div>
      )}
      {status.ok && status.empty && (
        <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          还没有机器清单与班表。{isAdmin ? "用下面的「汇入资料」放进从旧 dashboard 带出来的档案。" : "请 admin 先汇入资料。"}
        </div>
      )}
      {isAdmin && <ImportBox open={Boolean(status.empty)} setToast={setToast} />}
      <div ref={host} />
    </div>
  );
}

const LABEL = {
  machines: "机器", mhist: "机器变更", schedule: "班表", expired: "过期总数", slots: "货道建议", soldout: "售罄",
  highlights: "重点", sales: "天销售", log: "机器纪录", visits: "到访", inbox: "待确认", resched: "改期", expitems: "新增品项",
};

function ImportBox({ open, setToast }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function send(body) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/opsdash/import", {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body,
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.detail || d.error || "HTTP " + r.status);
      const done = Object.entries(d.imported).map(([k, n]) => `${LABEL[k] || k} ${n}`).join("、");
      setMsg({ ok: true, text: "已汇入：" + done });
      setToast("已汇入");
      setText("");
      window.dispatchEvent(new Event("ops-reload"));
    } catch (e) {
      setMsg({ ok: false, text: "没有汇入任何东西：" + (e.message || e) });
    }
    setBusy(false);
  }

  return (
    <details open={open || undefined} className="rounded border border-slate-200 bg-white p-3 text-sm">
      <summary className="cursor-pointer font-medium text-slate-700">
        <Upload className="mr-1 inline h-4 w-4" /> 汇入资料（只有 admin 看得到）
      </summary>
      <div className="mt-3 space-y-2">
        <p className="text-slate-500">选档案，或把 JSON 贴进来。员工在页面上记的东西不会被盖掉。</p>
        <input
          type="file" accept=".json,application/json" disabled={busy} aria-label="选择要汇入的档案"
          onChange={async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) send(await f.text()); }}
        />
        <textarea
          id="ops-import-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="贴上 JSON"
          placeholder='{"docs":{"sales":{"2026-12-22":{…}}}}'
          className="block w-full rounded border border-slate-300 p-2 font-mono text-xs"
        />
        <button
          id="ops-import-go" type="button" disabled={busy || !text.trim()} onClick={() => send(text)}
          className="rounded bg-teal-700 px-3 py-2 font-medium text-white disabled:opacity-50"
        >
          {busy ? "汇入中…" : "汇入"}
        </button>
        {msg && <p id="ops-import-result" role="status" className={msg.ok ? "text-teal-700" : "text-red-700"}>{msg.text}</p>}
      </div>
    </details>
  );
}
