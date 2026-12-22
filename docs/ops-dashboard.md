# 每日营运（原 Rasa Daily Operations Dashboard）

原本独立的 dashboard 已经搬进 CRM，左边选单「每日营运」。跟 WhatsApp 用同一个资料库、同一个登入。

| 以前 | 现在 |
|---|---|
| 群组讯息要复制贴上 | driver 群组的「KLIA A tak sejuk」「SC B siap」自动进 **Waiting to confirm** |
| 过期数量要再填一次 | Expiry 页确认过的，自动算进按机器的过期数量（同一天同一台同一种只算一次） |
| 机器照片的问题在另一处 | 出现在机器历史与班表的未解决数 |

**谁看得到什么**：销售、5 key points、汇入 = 只有 admin；其余 staff 都可以看、可以记。

**RTE 成本**只有一个来源：Expiry 页的「产品成本」（材料 + 包装）。改了那边，每日营运的金额（包括以前的日子）跟着重算。

## 上线（顺序不能反：合并到 `main` 会自动部署）

1. **先更新资料库**：`npm run db:migrate`，或在 Cloudflare → D1 → `rasa-crm` → Console 贴上 0006 与 0007 的 SQL。
   两支都是只加表，重跑没关系。
2. **合并到 `main`**，等 Workers Builds 跑完。
3. admin 登入 → 每日营运 → 汇入资料 → 选从旧 dashboard 带出来的 JSON。
4. 加员工：Access 的 Policy 加 email，`users` 表加一列（见 [cloudflare-access-setup.md](cloudflare-access-setup.md) 最后一节）。
5. driver 群组自动进来：设 `WA_OPS_GROUPS`（见 README 的 Expiry 模组）。没设之前，其它功能照常可用。

⚠️ 营业资料（销售、TID…）**不要** commit 进这个 repo。

## 汇入格式

`POST /api/opsdash/import`（admin），或页面上的「汇入资料」：

```json
{
  "datasets": { "highlights": [{ "rank": 1, "title": "…", "detail": "…", "action": "…" }] },
  "docs": { "sales": { "2026-12-22": {
    "date": "2026-12-22", "at": "2026-12-22T15:16:20Z", "tcn": "ok", "vendsys": "ok",
    "rows": [{ "p": "KLIA A", "s": "Vendsys", "a": 148, "n": 53, "f": 0 }] } } }
}
```

- `datasets`：`machines` `mhist` `schedule` `expired` `slots` `soldout` `highlights`，有给的整份换新，没给的不动
- `docs.sales`：一天一份，同一天重汇就换新
- 有任何一笔格式不对，整批都不算；员工在页面上记的东西不会被盖掉

TCN / Vendsys 没有 API：每小时的浏览器任务读到销售后，在已登入的 CRM 页面把上面的 JSON 贴进
`#ops-import-text`、按 `#ops-import-go`，结果会写在 `#ops-import-result`。
