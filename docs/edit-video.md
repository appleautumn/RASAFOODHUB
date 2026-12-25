# 剪影片

`scripts/edit-video.mjs` 照一个设定档剪影片：剪段落、接起来、上字、放 logo、配乐、改尺寸。
原始影片不会被改到。

## 先装 ffmpeg（一次就好）

- Windows：`winget install Gyan.FFmpeg`，装完重开终端机
- Mac：`brew install ffmpeg-full`，再照它最后印出来的指示加进 PATH
  （一般的 `ffmpeg` 套件可能没有上字功能）
- Ubuntu：`sudo apt install ffmpeg fonts-wqy-zenhei`

另外需要 Node.js。不需要 `npm install`。

## 用法

把影片、logo、音乐放在同一个资料夹，里面建一个 `video.json`：

```json
{
  "output": "promo.mp4",
  "size": "vertical",
  "clips": [
    { "file": "cooking.mp4", "start": "0:03", "end": "0:08", "text": "每天新鲜现煮" },
    { "file": "machine.mp4", "start": 10, "end": 20, "speed": 2, "mute": true },
    { "file": "menu.jpg", "seconds": 3, "text": "Order now!", "textPosition": "middle" }
  ],
  "logo": { "file": "logo.png", "position": "top-right" },
  "music": { "file": "music.mp3", "volume": 0.25 }
}
```

```bash
node scripts/edit-video.mjs 资料夹/video.json
```

档案路径从 `video.json` 所在的资料夹算起。重跑会盖掉上一次的 `output`。

## 设定

| 栏位 | 说明 | 没写的话 |
|---|---|---|
| `output` | 成品档名，要 `.mp4` | `output.mp4` |
| `size` | `vertical` 1080x1920（Reels / TikTok）、`square` 1080x1080、`landscape` 1920x1080 | `vertical` |
| `fit` | 比例不合时：`crop` 裁掉边缘填满，`blur` 保留整个画面、旁边补模糊背景 | `crop` |
| `font` | 字型档路径 | 自动找系统的中文字型 |
| `clips` | 照顺序接起来，影片和照片都可以 | 必填 |
| `logo` | `file`、`position`（`top-left` 等四个角）、`width`（占画面宽度的比例） | 不放；右上角、0.18 |
| `music` | `file`、`volume`（1 是原音量）。不够长会重复，结尾淡出 | 不放；0.25 |

每一段 `clips`：

| 栏位 | 说明 | 没写的话 |
|---|---|---|
| `file` | 影片或照片（jpg / png / webp） | 必填 |
| `start`、`end` | 秒数或 `"1:05"` | 从头到尾 |
| `speed` | 0.25 到 4，2 是两倍快 | 1 |
| `mute` | `true` 关掉这段的原音 | `false` |
| `seconds` | 照片停留几秒 | 3 |
| `text` | 这段的字，太长自动换行，`\n` 手动换行。不支援 emoji | 不上字 |
| `textPosition` | `top` / `middle` / `bottom` | `bottom` |
