#!/usr/bin/env node
/**
 * 照一个设定档剪影片：剪段落、接起来、上字、放 logo、配乐、改尺寸。
 *
 *   node scripts/edit-video.mjs video.json
 *
 * 设定档怎么写看 docs/edit-video.md。需要电脑上有 ffmpeg。
 * 跟 CRM 本身没有关系，不碰资料库，也不会改到原始影片。
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SIZES = { vertical: [1080, 1920], square: [1080, 1080], landscape: [1920, 1080] };
const FPS = 30;
const IMAGE = /\.(jpe?g|png|webp)$/i;

/** 要能显示中文，所以中文字型排前面。 */
const FONTS = [
  "/System/Library/Fonts/PingFang.ttc",
  "/System/Library/Fonts/STHeiti Medium.ttc",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "C:/Windows/Fonts/msyhbd.ttc",
  "C:/Windows/Fonts/msyh.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
  "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
];

/** 接受 12.5、"12.5"、"1:05"、"1:02:03"，回传秒数。 */
export function parseTime(value) {
  const parts = String(value).trim().split(":");
  if (parts.length > 3 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p))) {
    throw new Error(`看不懂的时间：${value}（写秒数，或 "1:05" 这种格式）`);
  }
  return parts.reduce((sum, p) => sum * 60 + Number(p), 0);
}

const charWidth = (ch) => (ch.codePointAt(0) > 0x2e7f ? 1 : 0.6);
const textWidth = (s) => [...s].reduce((n, ch) => n + charWidth(ch), 0);

/** drawtext 不会自动换行。maxEm 是一行放得下几个中文字；英文在空白处断。 */
export function wrapText(text, maxEm) {
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    let line = "";
    for (const token of paragraph.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+|\s+/g) ?? []) {
      if (textWidth((line + token).trimEnd()) <= maxEm) {
        line += token;
        continue;
      }
      if (line.trim()) lines.push(line.trim());
      line = "";
      // 单一个字就比整行长（例如网址）：硬切
      for (const ch of token.trimStart()) {
        if (textWidth(line + ch) > maxEm) {
          lines.push(line);
          line = "";
        }
        line += ch;
      }
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
}

function num(value, fallback, min, max, label) {
  const n = value ?? fallback;
  if (typeof n !== "number" || !(n >= min && n <= max)) {
    throw new Error(`${label} 要是 ${min} 到 ${max} 之间的数字，现在是 ${JSON.stringify(value)}`);
  }
  return n;
}

function oneOf(value, fallback, options, label) {
  const v = value ?? fallback;
  if (!options.includes(v)) throw new Error(`${label} 只能是 ${options.join(" / ")}，现在是 ${v}`);
  return v;
}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (r.error?.code === "ENOENT") {
    throw new Error(`找不到 ${cmd}。先装 ffmpeg（安装方式看 docs/edit-video.md）`);
  }
  if (r.error) throw r.error;
  return r;
}

function probe(file) {
  const r = run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", file]);
  if (r.status !== 0) throw new Error(`读不了这个档案：${file}\n${r.stderr}`);
  const info = JSON.parse(r.stdout);
  const has = (type) => (info.streams ?? []).some((s) => s.codec_type === type);
  return { duration: Number(info.format?.duration), video: has("video"), audio: has("audio") };
}

/** atempo 旧版一次只能 0.5 到 2 倍，超过就串两个。 */
function atempo(speed) {
  if (speed >= 0.5 && speed <= 2) return `atempo=${speed}`;
  const half = Math.sqrt(speed);
  return `atempo=${half},atempo=${half}`;
}

/** 检查设定档，把每一段的实际长度算好。有问题在这里就讲清楚，不要等 ffmpeg 喷错。 */
export function plan(recipe, baseDir) {
  const locate = (file, label) => {
    if (typeof file !== "string" || !file) throw new Error(`${label} 没有写 file`);
    const path = resolve(baseDir, file);
    if (!existsSync(path)) throw new Error(`${label} 找不到档案：${path}`);
    return path;
  };

  if (!Array.isArray(recipe.clips) || recipe.clips.length === 0) throw new Error("clips 至少要有一段");

  const clips = recipe.clips.map((c, i) => {
    const label = `第 ${i + 1} 段`;
    const path = locate(c.file, label);
    const common = {
      path,
      text: c.text ?? "",
      textPosition: oneOf(c.textPosition, "bottom", ["top", "middle", "bottom"], `${label} textPosition`),
    };
    if (IMAGE.test(path)) {
      const length = num(c.seconds, 3, 0.1, 600, `${label} seconds`);
      return { ...common, image: true, audio: false, start: 0, length, speed: 1, duration: length };
    }
    const info = probe(path);
    if (!info.video) throw new Error(`${label} 不是影片：${path}`);
    const start = parseTime(c.start ?? 0);
    const end = Math.min(c.end === undefined ? Infinity : parseTime(c.end), info.duration);
    if (!Number.isFinite(end)) throw new Error(`${label} 读不到影片长度，请写 end`);
    if (end <= start) {
      throw new Error(`${label} 结束要在开始之后（开始 ${start} 秒，结束 ${end} 秒，影片全长 ${info.duration} 秒）`);
    }
    const speed = num(c.speed, 1, 0.25, 4, `${label} speed`);
    const length = end - start;
    return { ...common, image: false, audio: info.audio && !c.mute, start, length, speed, duration: length / speed };
  });

  const output = resolve(baseDir, recipe.output ?? "output.mp4");
  if (extname(output).toLowerCase() !== ".mp4") throw new Error("output 要是 .mp4 档");

  const logo = recipe.logo && {
    path: locate(recipe.logo.file, "logo"),
    width: num(recipe.logo.width, 0.18, 0.02, 1, "logo width"),
    position: oneOf(recipe.logo.position, "top-right", ["top-left", "top-right", "bottom-left", "bottom-right"], "logo position"),
  };
  const music = recipe.music && {
    path: locate(recipe.music.file, "music"),
    volume: num(recipe.music.volume, 0.25, 0, 2, "music volume"),
  };
  if (music && !probe(music.path).audio) throw new Error(`music 里面没有声音：${music.path}`);

  if ([...clips, logo, music].some((x) => x && x.path === output)) {
    throw new Error("output 跟来源档案同名，会盖掉原始档。换一个名字");
  }

  return {
    clips,
    logo,
    music,
    output,
    size: SIZES[oneOf(recipe.size, "vertical", Object.keys(SIZES), "size")],
    fit: oneOf(recipe.fit, "crop", ["crop", "blur"], "fit"),
    font: recipe.font && locate(recipe.font, "font"),
    total: clips.reduce((n, c) => n + c.duration, 0),
  };
}

/** 组 ffmpeg 参数。文字与字型写进 workDir 用相对路径引用，避开滤镜字串的逃脱问题。 */
function buildArgs(p, workDir) {
  const [W, H] = p.size;
  const inputs = [];
  const graph = [];
  const fontSize = Math.round(Math.min(W, H) * 0.065);
  const lineHeight = Math.round(fontSize * 1.35);

  p.clips.forEach((c, i) => {
    if (c.image) inputs.push("-loop", "1", "-framerate", String(FPS));
    else inputs.push("-ss", String(c.start));
    inputs.push("-t", String(c.length), "-i", c.path);

    const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
    if (p.fit === "blur") {
      graph.push(
        `[${i}:v:0]split[bg${i}][fg${i}]`,
        `[bg${i}]${cover},gblur=sigma=40[blur${i}]`,
        `[fg${i}]scale=${W}:${H}:force_original_aspect_ratio=decrease[full${i}]`,
        `[blur${i}][full${i}]overlay=(W-w)/2:(H-h)/2[fit${i}]`,
      );
    } else {
      graph.push(`[${i}:v:0]${cover}[fit${i}]`);
    }

    const lines = c.text ? wrapText(c.text, (W * 0.86) / fontSize) : [];
    const block = lines.length * lineHeight;
    const top = { top: H * 0.12, middle: (H - block) / 2, bottom: H * 0.86 - block }[c.textPosition];
    const draw = lines.map((line, n) => {
      const file = `text-${i}-${n}.txt`;
      writeFileSync(join(workDir, file), line);
      return `drawtext=fontfile=font:textfile=${file}:expansion=none:fontsize=${fontSize}:fontcolor=white` +
        `:borderw=${Math.round(fontSize * 0.09)}:bordercolor=black:x=(w-text_w)/2:y=${Math.round(top + n * lineHeight)}`;
    });
    // 画面比预定短一两格时补最后一格，再切到刚好的长度，声音才不会越接越歪
    graph.push(
      `[fit${i}]` + [
        `setpts=(PTS-STARTPTS)/${c.speed}`, `fps=${FPS}`, "setsar=1",
        "tpad=stop_mode=clone:stop_duration=1", `trim=duration=${c.duration}`, "setpts=PTS-STARTPTS",
        ...draw, "format=yuv420p",
      ].join(",") + `[v${i}]`,
    );

    const audioFormat = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
    graph.push(
      c.audio
        ? `[${i}:a:0]asetpts=PTS-STARTPTS,${atempo(c.speed)},${audioFormat},apad,atrim=duration=${c.duration}[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${c.duration},${audioFormat}[a${i}]`,
    );
  });

  graph.push(p.clips.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${p.clips.length}:v=1:a=1[video][sound]`);
  let video = "video";
  let sound = "sound";
  let next = p.clips.length;

  if (p.logo) {
    const margin = Math.round(Math.min(W, H) * 0.04);
    const [v, h] = p.logo.position.split("-");
    inputs.push("-i", p.logo.path);
    graph.push(
      `[${next}:v:0]scale=${Math.round(W * p.logo.width)}:-1[logo]`,
      `[${video}][logo]overlay=${h === "left" ? margin : `W-w-${margin}`}:${v === "top" ? margin : `H-h-${margin}`}[branded]`,
    );
    video = "branded";
    next++;
  }

  if (p.music) {
    const fade = Math.min(2, p.total / 2);
    inputs.push("-stream_loop", "-1", "-i", p.music.path);
    graph.push(
      `[${next}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${p.total},` +
        `volume=${p.music.volume},afade=t=out:st=${p.total - fade}:d=${fade}[music]`,
      `[${sound}][music]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=disabled[mixed]`,
    );
    sound = "mixed";
  }

  return [
    "-hide_banner", "-loglevel", "error", "-stats", "-y", ...inputs,
    "-filter_complex", graph.join(";"), "-map", `[${video}]`, "-map", `[${sound}]`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-t", String(p.total), "-movflags", "+faststart", "result.mp4",
  ];
}

export function editVideo(recipeFile) {
  let recipe;
  try {
    recipe = JSON.parse(readFileSync(recipeFile, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`读不了设定档 ${recipeFile}：${e.message}`);
  }
  const p = plan(recipe, dirname(resolve(recipeFile)));

  mkdirSync(dirname(p.output), { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "edit-video-"));
  try {
    if (p.clips.some((c) => c.text)) {
      const font = p.font ?? FONTS.find((f) => existsSync(f));
      if (!font) throw new Error('找不到中文字型。在设定档加 "font": "字型档路径"');
      copyFileSync(font, join(workDir, "font"));
      if (!/ drawtext /.test(run("ffmpeg", ["-hide_banner", "-filters"]).stdout)) {
        throw new Error("这个 ffmpeg 没有上字功能（drawtext）。换完整版，看 docs/edit-video.md");
      }
    }
    const r = run("ffmpeg", buildArgs(p, workDir), { cwd: workDir, stdio: ["ignore", "inherit", "inherit"] });
    if (r.status !== 0) throw new Error("ffmpeg 失败，原因在上面");
    // 成功了才放到目的地：失败时不会盖掉上一次剪好的
    const partial = `${p.output}.partial`;
    copyFileSync(join(workDir, "result.mp4"), partial);
    renameSync(partial, p.output);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  return p;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error("用法：node scripts/edit-video.mjs video.json");
    process.exit(1);
  }
  try {
    const { output, total } = editVideo(file);
    console.log(`完成：${output}（${total.toFixed(1)} 秒）`);
  } catch (e) {
    console.error(`失败：${e.message}`);
    process.exit(1);
  }
}
