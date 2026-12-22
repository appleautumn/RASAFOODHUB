import test from "node:test";
import assert from "node:assert/strict";
import { extractMessage } from "../src/wa.js";

const wrap = (over = {}) => ({
  key: { remoteJid: "60123456789@s.whatsapp.net", id: "MSG-1", fromMe: false, ...over.key },
  message: over.message ?? { conversation: "hello" },
  messageTimestamp: "messageTimestamp" in over ? over.messageTimestamp : 1712345678,
  pushName: over.pushName ?? "Ah Kit",
});

test("一般文字讯息抽得出该有的栏位", () => {
  assert.deepEqual(extractMessage(wrap()), {
    id: "MSG-1",
    from: "60123456789@s.whatsapp.net",
    fromMe: false,
    text: "hello",
    timestamp: 1712345678,
    pushName: "Ah Kit",
  });
});

test("群组讯息不收", () => {
  assert.equal(extractMessage(wrap({ key: { remoteJid: "123-456@g.us" } })), null);
});

test("没有 message id 就不收", () => {
  assert.equal(extractMessage(wrap({ key: { id: "" } })), null);
});

test("各种讯息型别的文字都抽得到", () => {
  const cases = [
    [{ conversation: "A" }, "A"],
    [{ extendedTextMessage: { text: "B" } }, "B"],
    [{ imageMessage: { caption: "C" } }, "C"],
    [{ videoMessage: { caption: "D" } }, "D"],
    [{ documentMessage: { caption: "E" } }, "E"],
  ];
  for (const [message, expected] of cases) {
    assert.equal(extractMessage(wrap({ message })).text, expected, JSON.stringify(message));
  }
});

test("没有文字的讯息照收，body 是空字串 —— 不能因为没文字就丢掉讯息", () => {
  const r = extractMessage(wrap({ message: { imageMessage: {} } }));
  assert.equal(r.text, "");
  assert.equal(r.id, "MSG-1");
});

test("timestamp 原样往下传，不在这里判读", () => {
  // 三种型别都要原封不动交给 Worker 的 toEpochSeconds，
  // 在两个地方各写一套判读规则，迟早会不一致
  for (const ts of [1712345678, "1712345678", { low: 1712345678, high: 0, unsigned: true }]) {
    assert.deepEqual(extractMessage(wrap({ messageTimestamp: ts })).timestamp, ts);
  }
});

test("timestamp 缺失时传 null，让 Worker 那端略过整则", () => {
  assert.equal(extractMessage(wrap({ messageTimestamp: undefined })).timestamp, null);
});

test("fromMe 会照实传", () => {
  assert.equal(extractMessage(wrap({ key: { fromMe: true } })).fromMe, true);
});

/* --------------------------- 内部营运群组 --------------------------- */

import { parseGroupList } from "../src/config.js";

const OPS = "120363012345678901@g.us";

test("列在 WA_OPS_GROUPS 的群组才收，并带上 participant", () => {
  const groups = parseGroupList(`${OPS}, 999-111@g.us`);
  const r = extractMessage(
    wrap({ key: { remoteJid: OPS, participant: "60111222333@s.whatsapp.net" }, message: { conversation: "DROP KLIA A SE 3" } }),
    { opsGroups: groups }
  );
  assert.equal(r.from, OPS);
  assert.equal(r.group, true);
  assert.equal(r.participant, "60111222333@s.whatsapp.net");
  assert.equal(r.text, "DROP KLIA A SE 3");
});

test("没列的群组照旧不收", () => {
  const groups = parseGroupList(OPS);
  assert.equal(extractMessage(wrap({ key: { remoteJid: "555-666@g.us" } }), { opsGroups: groups }), null);
});

test("私讯不会多出 group / participant 栏位", () => {
  const r = extractMessage(wrap(), { opsGroups: parseGroupList(OPS) });
  assert.equal("group" in r, false);
  assert.equal("participant" in r, false);
});

test("WA_OPS_GROUPS 打错字就是没放行，不会变成全部放行", () => {
  assert.equal(parseGroupList("").size, 0);
  assert.equal(parseGroupList("*").size, 0);
  assert.equal(parseGroupList("@g.us").size, 0);
  assert.equal(parseGroupList("hello, 60123@s.whatsapp.net").size, 0);
  assert.deepEqual([...parseGroupList(` ${OPS.toUpperCase()}\n123-456@g.us `)], [OPS, "123-456@g.us"]);
});
