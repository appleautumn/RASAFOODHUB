import {
  verifyAccessJwt,
  readAccessToken,
  issuerFor,
  certsUrlFor,
  normalizeTeamDomain,
  parseAudList,
} from "./access-jwt.js";
import { resolveUser } from "./users.js";
import { handleApi, json } from "./api.js";
import { handleWhatsApp, handleWhatsAppAdmin, sendViaBridge } from "./whatsapp.js";
import { sendDailyReminder } from "./expiry.js";

/* ---------------------------- 回应小工具 ---------------------------- */

function deniedPage(title, message) {
  const html = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  body{font:16px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
       background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:32px;max-width:520px}
  h1{font-size:18px;margin:0 0 8px}
  p{margin:0 0 8px;color:#475569;font-size:14px}
  code{background:#f1f5f9;padding:2px 5px;border-radius:4px;font-size:13px}
</style>
<div class="card"><h1>${title}</h1><p>${message}</p>
<p>For details, open <code>/api/authcheck</code>.</p></div>`;
  return new Response(html, {
    status: 403,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/* ------------------------------ 验证 ------------------------------ */

/**
 * 本机开发身分。
 *
 * 守门的是 __ALLOW_DEV_IDENTITY__，一个编译期常数：
 *   - wrangler.toml 的 [define] 把它固定成 false
 *   - 只有 npm run dev（--define __ALLOW_DEV_IDENTITY__:true）才是 true
 *
 * 打包时 `if (!false) return null` 会让整段后续程式码被消掉，
 * 正式产物里根本不存在这条路径。
 *
 * 刻意不用任何来自请求的讯号（hostname、cf-ray 之类）当条件——
 * 那些是请求方能影响的输入，编译期常数不是。
 */
function devIdentityEmail(env) {
  if (!__ALLOW_DEV_IDENTITY__) return null;
  return String(env.DEV_BYPASS_EMAIL || "").trim().toLowerCase() || null;
}

/* --------------------------- 观察模式 --------------------------- */

/**
 * ACCESS_ENFORCE 开关。
 *
 * "true"（预设）  = 验不过就挡下来
 * "false"（观察） = 验不过**也放行**，但 /api/authcheck 照实回报本来会失败在哪
 *
 * 为什么要这个：Access application 刚建好的时候，team domain 或 AUD 很容易
 * 贴错一个字。设定错 + 直接强制 = 你自己也进不去，而且进不去就看不到错在哪。
 * 先跑观察模式，用真实登入确认 authcheck 回 ok，再改成强制部署。
 */
function enforcing(env) {
  return String(env.ACCESS_ENFORCE ?? "true").trim().toLowerCase() !== "false";
}

/**
 * 这个请求有没有真的经过 Cloudflare Access？
 *
 * ⚠️ 观察模式**只放行「经过了 Access、但 worker 这边验不过」的请求**。
 * 完全没经过 Access 的请求，观察模式一样挡。
 *
 * 这一条是刻意加的，规格没写。少了它，观察模式 = 整个 CRM 连同顾客资料
 * 直接公开在网际网路上 —— 只要有人知道网址就看得到。那个代价太大，
 * 而它对「设定贴错字」这个真正要解决的问题一点帮助都没有：
 * 贴错字的情境里 Access 是在的，JWT 也在，只是 worker 对不上而已。
 */
function cameThroughAccess(request) {
  return Boolean(readAccessToken(request));
}

/** 观察模式下的身分。刻意是 staff：这个模式是拿来验证设定的，不是拿来当日常登入用的。 */
function observeIdentity(reason, detail) {
  return {
    ok: true,
    observeMode: true,
    wouldHaveFailed: { reason, detail },
    claims: null,
    user: { email: "", name: "Observe mode", role: "staff", knownUser: false },
  };
}

async function authenticate(request, env) {
  const bypass = devIdentityEmail(env);
  if (bypass) {
    const resolved = await resolveUser(env, bypass);
    if (!resolved.ok) {
      return { ok: false, reason: resolved.reason, detail: describeResolveFailure(resolved.reason, bypass) };
    }
    return { ok: true, claims: null, user: resolved.user, devBypass: true };
  }

  const token = readAccessToken(request);
  const result = await verifyAccessJwt(token, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD,
  });
  if (!result.ok) {
    if (!enforcing(env) && cameThroughAccess(request)) {
      return observeIdentity(result.reason, result.detail);
    }
    return result;
  }

  const resolved = await resolveUser(env, result.email);
  if (!resolved.ok) {
    const detail = describeResolveFailure(resolved.reason, result.email);
    if (!enforcing(env) && cameThroughAccess(request)) {
      return observeIdentity(resolved.reason, detail);
    }
    return { ok: false, reason: resolved.reason, detail };
  }

  return { ok: true, claims: result.claims, user: resolved.user };
}

/* --------------------------- /api/authcheck --------------------------- */

/**
 * 永远回 200，让你在没登入、设定填错的时候也看得到「为什么不通过」。
 * 这里不会回传 token 本身，AUD 也只露前 8 码方便你比对。
 */
async function handleAuthcheck(request, env) {
  const token = readAccessToken(request);
  const teamDomain = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const aud = String(env.ACCESS_AUD || "");

  const config = {
    teamDomain: teamDomain || null,
    issuer: teamDomain ? issuerFor(teamDomain) : null,
    certsUrl: teamDomain ? certsUrlFor(teamDomain) : null,
    audConfigured: parseAudList(aud).length > 0,
    audPrefix: parseAudList(aud).length > 0 ? `${aud.slice(0, 8)}…` : null,
    d1Bound: Boolean(env.DB),
    requireUserRow: String(env.REQUIRE_USER_ROW || "false").toLowerCase() === "true",
    // 观察模式开着的时候，这里一定要看得到 —— 它会放行验不过的请求
    enforce: enforcing(env),
    enforceWarning: enforcing(env)
      ? null
      : "⚠️ Observe mode: requests that pass Access but fail the Worker check are let through. Once ok below is true, set ACCESS_ENFORCE back to true and deploy.",
    // 本机开发身分：两个都要成立才会生效
    devIdentityCompiledIn: Boolean(__ALLOW_DEV_IDENTITY__),
    devIdentityConfigured: Boolean(String(env.DEV_BYPASS_EMAIL || "").trim()),
  };

  const headers = {
    hasJwtHeader: Boolean(request.headers.get("Cf-Access-Jwt-Assertion")),
    hasCfAuthorizationCookie: /(?:^|;\s*)CF_Authorization=/.test(request.headers.get("Cookie") || ""),
    // 纯文字标头，只列出来给你对照 —— 系统不拿它当授权依据
    plaintextEmailHeader: request.headers.get("Cf-Access-Authenticated-User-Email") || null,
  };

  const bypass = devIdentityEmail(env);
  if (bypass) {
    const resolved = await resolveUser(env, bypass);
    return json({
      ok: resolved.ok,
      devBypass: true,
      warning: "Using the local development identity (DEV_BYPASS_EMAIL). No JWT was checked. This never applies in production.",
      user: resolved.ok ? resolved.user : null,
      config,
      headers,
    });
  }

  const verification = await verifyAccessJwt(token, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD,
  });

  if (!verification.ok) {
    return json({
      ok: false,
      reason: verification.reason,
      detail: verification.detail,
      hint: HINTS[verification.reason] || "See detail.",
      config,
      headers,
    });
  }

  const resolved = await resolveUser(env, verification.email);
  const claims = verification.claims;

  return json({
    ok: resolved.ok,
    reason: resolved.ok ? null : resolved.reason,
    hint: resolved.ok ? null : HINTS[resolved.reason],
    jwt: {
      verified: true,
      email: verification.email,
      issuer: claims.iss,
      audienceMatched: true,
      issuedAt: claims.iat ? new Date(claims.iat * 1000).toISOString() : null,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
      identityNonce: claims.identity_nonce ? "present" : null,
    },
    user: resolved.ok ? resolved.user : null,
    config,
    headers,
  });
}

const RESOLVE_DETAIL = {
  user_inactive: (email) => `${email} is in the users table but disabled (is_active = 0)`,
  user_not_in_table: (email) => `${email} passed Access but is not in the users table`,
  db_not_bound: () => "the Worker has no D1 binding, so the users table cannot be checked",
};

const describeResolveFailure = (reason, email) =>
  (RESOLVE_DETAIL[reason] || (() => reason))(email);

const HINTS = {
  no_token:
    "This request did not go through Cloudflare Access. Check that the Access Application hostname matches this address exactly (including the full workers.dev hostname) and that its path covers this one.",
  config_missing_team_domain: "Set ACCESS_TEAM_DOMAIN under [vars] in wrangler.toml (a your-team… placeholder counts as not set).",
  config_missing_aud: "Set ACCESS_AUD under [vars] in wrangler.toml (the Application Audience Tag).",
  aud_mismatch: "ACCESS_AUD does not match this Application's AUD. Copy it again from the Zero Trust dashboard.",
  iss_mismatch: "ACCESS_TEAM_DOMAIN is wrong. It should be the team domain shown in Zero Trust > Settings > Custom Pages.",
  expired: "Your login has expired. Refresh the page to log in again.",
  unknown_kid: "Cloudflare rotated its signing keys. Try again. If it keeps happening, check the team domain.",
  bad_signature: "Wrong signature: this token was not issued by this team.",
  unsupported_alg: "The token algorithm is not RS256, so it was rejected.",
  db_not_bound: "D1 is not bound in wrangler.toml (binding = \"DB\").",
  user_inactive: "This email is in the users table but disabled (is_active = 0). Set it back to 1 to restore access.",
  user_not_in_table: "This email passed Access but is not in the users table. Add a row there, or turn REQUIRE_USER_ROW off.",
};

/* ------------------------------ 路由 ------------------------------ */

async function serveApp(request, env) {
  if (env.ASSETS) return env.ASSETS.fetch(request);
  // 还没接上前端静态档时的占位回应
  return new Response("The Worker is ready, but no static assets are bound ([assets] in wrangler.toml).", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

/* --------------------------- WhatsApp 路由 --------------------------- */

/** 桥接机（机器）打的：验 X-Bridge-Secret，不需要使用者身分 */
const BRIDGE_ROUTES = new Set(["/api/wa/status", "/api/wa/webhook", "/api/wa/send"]);

/** 「WhatsApp 连接」页（人）打的：走 Access 使用者身分，而且只有 admin */
const WA_ADMIN_ROUTES = new Set(["/api/wa/qr", "/api/wa/reconnect", "/api/wa/test-send"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 诊断端点：不挡，方便你自己检查设定
    if (url.pathname === "/api/authcheck") return handleAuthcheck(request, env);

    // WhatsApp 桥接的**机器**端点：验的是共用 secret 而不是使用者身分，
    // 所以走在 authenticate() 前面 —— 桥接机没有浏览器、拿不到 OTP。
    // WA_BRIDGE_SECRET 没设定时这一整组回 503，等于不存在。
    //
    // ⚠️ 这里刻意用明确列举，不是 startsWith("/api/wa/")。同一个前缀下面
    //    同时有「机器走 secret」和「人走 Access + admin」两种端点，前缀比对
    //    一旦写错边界，就会变成桥接端点对使用者开放、或管理端点对拿到
    //    secret 的人开放。列举写死，加错的成本会立刻反映在测试上。
    if (BRIDGE_ROUTES.has(url.pathname)) return handleWhatsApp(request, env, url);

    const auth = await authenticate(request, env);
    if (!auth.ok) {
      if (url.pathname.startsWith("/api/")) {
        return json({ ok: false, error: "unauthorized", reason: auth.reason, detail: auth.detail }, 401);
      }
      return deniedPage(
        "Cloudflare Access check failed",
        "Log in through Cloudflare Access to open this page."
      );
    }

    const { user } = auth;

    // 目前的登入身分（前端拿这个决定「团队活动」要不要出现）
    if (url.pathname === "/api/me") {
      return json({ ok: true, user: { ...user, isAdmin: user.role === "admin" } });
    }

    // 之后要放只有 admin 能读的资料，挂在这个前缀底下就自动受保护
    if (url.pathname.startsWith("/api/admin/")) {
      if (user.role !== "admin") {
        return json({ ok: false, error: "forbidden", detail: "Admin role required" }, 403);
      }
    }

    // 「WhatsApp 连接」页的两条。跟「团队活动」同一个等级：只有 admin。
    // 前端不显示这一页只是体贴，真正的把关在这里 —— staff 直接打 API 一样挡。
    if (WA_ADMIN_ROUTES.has(url.pathname)) {
      if (user.role !== "admin") {
        return json({ ok: false, error: "forbidden", detail: "Admin role required" }, 403);
      }
      return handleWhatsAppAdmin(request, env, url);
    }

    // CRM 的资料读写。资源导向的 REST，筛选与排序在 SQL 里做，
    // 更新只写有改到的栏位并带乐观锁 —— 前端的 window.storage 转接层打这里。
    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url, user);
    }

    return serveApp(request, env);
  },

  /**
   * 排程（wrangler.toml 的 [triggers] crons）：每天早上 8 点（马来西亚）在营运群组
   * 提醒还没解决的机器问题（空货道、没货）与待 Ella 确认的过期纪录。
   * 没设 WA_OPS_GROUPS 或没有未结案的，就什么都不发。
   */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      sendDailyReminder(env, sendViaBridge).then(
        (r) => console.log(JSON.stringify({ event: "ops_daily_reminder", ...r })),
        (e) => console.log(JSON.stringify({ event: "ops_daily_reminder_failed", error: String(e?.message || e) }))
      )
    );
  },
};
