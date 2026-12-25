import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTime, plan, wrapText } from "../scripts/edit-video.mjs";

// 这里只测不需要 ffmpeg 的部分，没装 ffmpeg 的机器也跑得过。

test("时间：秒数、分:秒、时:分:秒", () => {
  assert.equal(parseTime(12.5), 12.5);
  assert.equal(parseTime("1:05"), 65);
  assert.equal(parseTime("1:02:03"), 3723);
  for (const bad of ["abc", "", "-1", "1:", "1:2:3:4"]) assert.throws(() => parseTime(bad), /看不懂的时间/);
});

test("换行：中文按字断，英文按单字断，手动换行保留", () => {
  assert.deepEqual(wrapText("一二三四五", 3), ["一二三", "四五"]);
  assert.deepEqual(wrapText("hello world", 4), ["hello", "world"]);
  assert.deepEqual(wrapText("甲\n乙", 9), ["甲", "乙"]);
  assert.deepEqual(wrapText("aaaaaaaa", 3), ["aaaaa", "aaa"]);
});

test("设定档写错时讲清楚，也不准盖掉来源", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "edit-video-test-"));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, "a.jpg"), "");
  writeFileSync(join(dir, "logo.mp4"), "");
  const clips = [{ file: "a.jpg", seconds: 2 }];

  assert.equal(plan({ clips }, dir).total, 2);
  assert.throws(() => plan({ clips: [] }, dir), /至少要有一段/);
  assert.throws(() => plan({ clips: [{ file: "no.mp4" }] }, dir), /第 1 段 找不到档案/);
  assert.throws(() => plan({ clips, size: "tall" }, dir), /size 只能是/);
  assert.throws(() => plan({ clips: [{ file: "a.jpg", seconds: "2" }] }, dir), /seconds/);
  assert.throws(() => plan({ clips, output: "logo.mp4", logo: { file: "logo.mp4" } }, dir), /盖掉原始档/);
});
