/**
 * 从 driver 群组的讯息里找「机器有问题」和「补货完成」。
 *
 * 前端（贴上讯息）与 Worker（群组讯息自动进来）共用同一份规则，
 * 两边找到的东西才会一样。这是关键字比对，会漏、会认错 ——
 * 所以找到的一律进「待确认」，人按了确认才算数。
 */

export const PLACE_ALIAS = {
  "TRX TOWER B": "TRX B", "TRX TOWER": "TRX A", "TRANSIT KL": "TKL", "NOVO AMPANG": "NOVO",
  "TUCK SUN A": "TS A", "TUCK SUN B": "TS B", "HAPAQ LLOYD B": "HAPAQ B", "HAPAQ LLOYD": "HAPAQ A",
  "WAH KONG": "WK", WAHKONG: "WK", MYCRONSTEEL: "MYCRON", JNT: "J&T", "J&T": "J&T", "LIVE VIBE": "LV",
  INCIEF: "INCEIF", "PLANET KL": "PKL", "STANDARD CHARTERED A": "SC A", "STANDARD CHARTERED B": "SC B",
  "STANDARD CHARTERED C": "SC C", "MAHSA WHITE": "MAHSA W", "MAHSA BLACK": "MAHSA B", "CONLAY COFF": "CONLAY COFFEE",
};

/** 这一行讲的是哪个点位。长的名字先比，「CONLAY COFFEE」才不会被「CONLAY」抢走。 */
export function placeIn(line, places) {
  const text = " " + String(line).toUpperCase().replace(/[()]/g, " ") + " ";
  const all = [...Object.entries(PLACE_ALIAS), ...places.map((p) => [String(p).toUpperCase(), p])]
    .sort((a, b) => b[0].length - a[0].length);
  for (const [name, place] of all) {
    const body = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*");
    if (new RegExp("(^|[^A-Z0-9])" + body + "(?![A-Z0-9])").test(text)) return place;
  }
  return "";
}

const NOBAD = /(tak ?ada|takde|takda|tiada|no|x ?ada) (masalah|problem|issue)|没(有)?问题|沒(有)?問題/i;
const BAD = /\b(tak|tk|x|tidak)\s*(boleh|blh|bole|sejuk|gerak|jalan|keluar|dapat|dpt|hidup|on|jatuh|function|berfungsi|pusing|detect|baca)|\btak(boleh|sejuk|gerak)|\b(rosak|masalah|problem|error|stuck|sangkut|bocor|offline|mati|pecah|patah|tukar|ganti|faulty|broken|jammed|leak\w*|blackout|trip)\b|\b(not|no|can'?t|cannot)\s*(cool|cold|cooling|working|work|moving|move|power|connect\w*|pay|signal|line)|不冷|不凉|不动|不動|不能|不到|坏|壞|卡住|卡货|漏|没电|沒電|故障|问题|問題|要换|要換/i;
const NOTYET = /\b(belum|blm|not)\s*(siap|done|selesai)|还没|還沒/i;
const OKAY = /\b(siap|done|selesai|complete[d]?|settle[d]?|refill(ed)?|replenished)\b|完成|补好|補好/i;

const hash = (s) => {
  let a = 5381, b = 52711;
  for (const c of s) { const n = c.codePointAt(0); a = ((a * 33) ^ n) >>> 0; b = (b * 31 + n) >>> 0; }
  return a.toString(36) + b.toString(36);
};

/**
 * txt    一则或一大段讯息（可以是 WhatsApp 复制出来、每行带时间与名字的）
 * def    讯息没写日期时用哪一天（YYYY-MM-DD）
 * seed   { who, time, place }：单则讯息已知是谁讲的、同一人刚才讲的点位
 */
export function parseReports(txt, def, places, seed = {}) {
  const D = "(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{2,4})", T = "(\\d{1,2}[:.]\\d{2}(?:[:.]\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)";
  const A = new RegExp("^\\[?" + D + ",?\\s+" + T + "\\]?\\s*(?:-\\s*)?([^:]{1,40}):\\s?(.*)$", "i");
  const B = new RegExp("^\\[?" + T + ",\\s*" + D + "\\]?\\s*(?:-\\s*)?([^:]{1,40}):\\s?(.*)$", "i");
  const mk = (a, b, y) => {
    a = +a; b = +b;
    if (b > 12) [a, b] = [b, a];
    y = +y < 100 ? 2000 + +y : +y;
    return y + "-" + String(b).padStart(2, "0") + "-" + String(a).padStart(2, "0");
  };
  let who = seed.who || "", date = def, time = seed.time || "";
  const last = seed.place ? { [who + date]: seed.place } : {}, out = [];
  for (let l of String(txt).replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/[\u202f\u00a0]/g, " ").split(/\r?\n/)) {
    let m;
    if ((m = A.exec(l))) { date = mk(m[1], m[2], m[3]); time = m[4]; who = m[5].trim(); l = m[6]; }
    else if ((m = B.exec(l))) { time = m[1]; date = mk(m[2], m[3], m[4]); who = m[5].trim(); l = m[6]; }
    l = l.trim();
    if (!l || /^<?(media|image|video|sticker).{0,12}omitted>?$/i.test(l)) continue;
    const k = who + date, p = placeIn(l, places);
    if (p) last[k] = p;
    const bad = BAD.test(l.replace(NOBAD, "")), ok = !bad && OKAY.test(l) && !NOTYET.test(l);
    if (!bad && !ok) continue;
    const place = p || last[k] || "";
    out.push({ id: "W" + hash([date, time, who, l, place].join("|")), kind: bad ? "report" : "done", place, guess: !p, date, text: l, raw: l, who, time, status: "pending" });
  }
  return out;
}
