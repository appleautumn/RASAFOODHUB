/**
 * Cloudflare Access JWT 验证
 *
 * Access 会在每个通过登入的请求上加一个标头：Cf-Access-Jwt-Assertion，
 * 内容是一个 RS256 签名的 JWT。这里做的事：
 *   1. 只接受 RS256（挡掉 alg:none / HS256 这类「用公钥当密钥」的伪造手法）
 *   2. 用你的 team domain 的 JWKS 公钥验签名
 *   3. 检查 iss（发行者）= https://<team>.cloudflareaccess.com
 *   4. 检查 aud（Application Audience Tag）= 你那个 Access Application 的 AUD
 *   5. 检查 exp / nbf（时效），允许 60 秒时钟误差
 *
 * 签名先验，claims 后验 —— 没验过签名的 payload 一律不信。
 */

const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 60 * 60 * 1000; // 公钥快取一小时
const JWKS_MIN_REFETCH_MS = 60 * 1000; // 遇到没看过的 kid，最多每分钟重抓一次

/** certsUrl -> { fetchedAt, lastAttemptAt, keys: Map<kid, CryptoKey> } */
const jwksCache = new Map();

/* ----------------------------- 小工具 ----------------------------- */

function base64urlToBytes(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64urlToJSON(input) {
  return JSON.parse(new TextDecoder().decode(base64urlToBytes(input)));
}

/**
 * 设定档里的占位说明文字。还留着这些就是没填过，当作没设定 ——
 * 跟 parseAudList 同一个理由：不这样的话 /api/authcheck 会说「已设定」，
 * 然后拿假 team domain 去抓 JWKS，错误讯息会把人指向错的方向。
 */
const TEAM_DOMAIN_PLACEHOLDERS = new Set([
  "your-team",
  "your-team.cloudflareaccess.com",
  "team-name",
  "team-name.cloudflareaccess.com",
  "example",
  "example.cloudflareaccess.com",
]);

/**
 * 把使用者可能填的各种写法都收敛成 team domain：
 *   "rasafoodhub"                              -> rasafoodhub.cloudflareaccess.com
 *   "rasafoodhub.cloudflareaccess.com"         -> 原样
 *   "https://rasafoodhub.cloudflareaccess.com/"-> 去掉协定与结尾斜线
 *
 * 没填、填的是占位文字、或根本不是主机名 -> 回空字串（呼叫端当作没设定）。
 */
export function normalizeTeamDomain(raw) {
  let value = String(raw || "").trim().toLowerCase();
  if (!value) return "";
  value = value.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  // 主机名只会是可见 ASCII。含空白或中文的多半是还没换掉的说明文字。
  if (!/^[\x21-\x7e]+$/.test(value)) return "";
  if (/^[<{].*[>}]$/.test(value)) return "";
  if (!value.includes(".")) value = `${value}.cloudflareaccess.com`;
  if (TEAM_DOMAIN_PLACEHOLDERS.has(value)) return "";
  return value;
}

export function issuerFor(teamDomain) {
  return `https://${normalizeTeamDomain(teamDomain)}`;
}

export function certsUrlFor(teamDomain) {
  return `${issuerFor(teamDomain)}/cdn-cgi/access/certs`;
}

/**
 * 允许用逗号分隔填多个 AUD（例如同一份 code 跑 staging 与 production）。
 *
 * 真正的 AUD tag 是一串十六进位字元。设定档里还留着占位说明文字时
 * （含空白或非 ASCII），当作没设定 —— 否则 /api/authcheck 会说
 * 「已设定」，害人往错的方向找问题。
 */
export function parseAudList(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && /^[\x21-\x7e]+$/.test(s) && !/^[<{].*[>}]$/.test(s));
}

/* ------------------------------ JWKS ------------------------------ */

async function importJwk(jwk) {
  return crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
}

async function fetchJwks(certsUrl, fetchImpl) {
  const res = await fetchImpl(certsUrl, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
  const body = await res.json();
  const keys = new Map();
  for (const jwk of body.keys || []) {
    // 只收 RSA 公钥；其它类型直接忽略，不给伪造留后门
    if (jwk.kty !== "RSA" || !jwk.n || !jwk.e || !jwk.kid) continue;
    if (jwk.alg && jwk.alg !== "RS256") continue;
    try {
      keys.set(jwk.kid, await importJwk(jwk));
    } catch {
      /* 单一把钥匙坏掉不该拖垮其它把 */
    }
  }
  if (keys.size === 0) throw new Error("No usable RSA public key in the JWKS");
  return keys;
}

/**
 * 拿 kid 对应的公钥。快取过期、或遇到没看过的 kid（Cloudflare 会轮换金钥）时重抓，
 * 但重抓有最短间隔，避免有人乱送 kid 就把 worker 变成 JWKS 打手。
 */
async function getVerificationKey(certsUrl, kid, fetchImpl) {
  const now = Date.now();
  let entry = jwksCache.get(certsUrl);
  const expired = !entry || now - entry.fetchedAt > JWKS_TTL_MS;
  const unknownKid = entry && !entry.keys.has(kid);
  const mayRefetch = !entry || now - entry.lastAttemptAt > JWKS_MIN_REFETCH_MS;

  if (expired || (unknownKid && mayRefetch)) {
    const previous = entry;
    entry = { fetchedAt: previous?.fetchedAt ?? 0, lastAttemptAt: now, keys: previous?.keys ?? new Map() };
    jwksCache.set(certsUrl, entry);
    try {
      entry.keys = await fetchJwks(certsUrl, fetchImpl);
      entry.fetchedAt = Date.now();
    } catch (err) {
      // 抓不到而且手上一把旧钥匙都没有 —— 只能承认拿不到公钥
      if (!previous || previous.keys.size === 0) {
        jwksCache.delete(certsUrl);
        throw err;
      }
    }
  }
  return entry.keys.get(kid) || null;
}

/** 测试与除错用：清掉公钥快取 */
export function clearJwksCache() {
  jwksCache.clear();
}

/* ----------------------------- 主验证 ----------------------------- */

function fail(reason, detail) {
  return { ok: false, reason, detail: detail || "" };
}

/**
 * @param {string} token  Cf-Access-Jwt-Assertion 的值（或 CF_Authorization cookie）
 * @param {{teamDomain: string, aud: string, now?: number, fetchImpl?: typeof fetch}} options
 * @returns {Promise<{ok: boolean, reason?: string, detail?: string, claims?: object, email?: string}>}
 */
export async function verifyAccessJwt(token, options) {
  const teamDomain = normalizeTeamDomain(options.teamDomain);
  const audList = parseAudList(options.aud);
  const fetchImpl = options.fetchImpl || fetch;
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);

  if (!teamDomain) return fail("config_missing_team_domain", "ACCESS_TEAM_DOMAIN is not set");
  if (audList.length === 0) return fail("config_missing_aud", "ACCESS_AUD is not set");
  if (!token) return fail("no_token", "The request has no Cf-Access-Jwt-Assertion");

  const parts = token.split(".");
  if (parts.length !== 3) return fail("malformed_token", "The JWT is not in header.payload.signature form");

  let header;
  let claims;
  try {
    header = base64urlToJSON(parts[0]);
    claims = base64urlToJSON(parts[1]);
  } catch {
    return fail("malformed_token", "The header or payload is not valid base64url JSON");
  }

  // 只认 RS256。alg:none 与 HS256 都是拿公钥当共享密钥的经典伪造路数。
  if (header.alg !== "RS256") return fail("unsupported_alg", `alg=${header.alg ?? "(none)"}, only RS256 is accepted`);
  if (!header.kid) return fail("malformed_token", "The header has no kid");

  const certsUrl = certsUrlFor(teamDomain);
  let key;
  try {
    key = await getVerificationKey(certsUrl, header.kid, fetchImpl);
  } catch (err) {
    return fail("jwks_unavailable", `Could not fetch the public keys: ${err.message}`);
  }
  if (!key) return fail("unknown_kid", `kid=${header.kid} is not in the public key list`);

  const signature = base64urlToBytes(parts[2]);
  const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let signatureValid = false;
  try {
    signatureValid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signedData);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) return fail("bad_signature", "Signature check failed");

  // ↓ 以下的 claims 已经被签章保护，可以信了
  const expectedIssuer = issuerFor(teamDomain);
  if (claims.iss !== expectedIssuer) {
    return fail("iss_mismatch", `iss=${claims.iss ?? "(none)"}, expected ${expectedIssuer}`);
  }

  const tokenAud = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!tokenAud.some((a) => audList.includes(a))) {
    return fail("aud_mismatch", "The token's aud is not allowed (wrong Application AUD?)");
  }

  if (typeof claims.exp !== "number") return fail("malformed_token", "The payload has no exp");
  if (claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    return fail("expired", `Expired at ${new Date(claims.exp * 1000).toISOString()}`);
  }
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
    return fail("not_yet_valid", "The token is not valid yet");
  }

  const email = String(claims.email || "").trim().toLowerCase();
  if (!email) return fail("no_email", "The token has no email (check the Access application's identity settings)");

  return { ok: true, claims, email };
}

/** Access 会同时放标头与 cookie；标头优先，cookie 是给直接开网页的情况用的 */
export function readAccessToken(request) {
  const header = request.headers.get("Cf-Access-Jwt-Assertion");
  if (header) return header.trim();
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}
