// 把已实测通过的 installer 打包成 MV3 扩展（MAIN world + ISOLATED 桥 + service worker）
// 用法：node src/build-extension.mjs
// 同一份 installer.mjs 两种产物：脚本注入版 EXT_MODE=false，扩展版 EXT_MODE=true
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 所有路径都相对「脚本自身位置」推导，克隆到任意机器/盘符都能直接构建
const HERE = path.dirname(fileURLToPath(import.meta.url)); // .../src
const ROOT = path.dirname(HERE);                            // 仓库根
const BASE = HERE;                                          // 真源目录 src/
const EXT = path.join(ROOT, "extension");                   // 产物目录 extension/

await fs.mkdir(EXT, { recursive: true });

const src = await fs.readFile(path.join(BASE, "installer.mjs"), "utf8");
if (!src.includes("export const installer = () => {")) {
  throw new Error("installer.mjs shape changed, refuse to build");
}
const fnBody = src.replace("export const installer = () => {", "(() => {").trimEnd();
if (!fnBody.endsWith("};")) throw new Error("installer.mjs tail changed");
if (!fnBody.includes("const EXT_MODE = false;")) throw new Error("EXT_MODE marker missing, refuse to build");
const withMode = fnBody.replace("const EXT_MODE = false;", "const EXT_MODE = true;");
const content = withMode.slice(0, -2) + "})();\n";

const header =
  "/* X Media Button - auto-built from installer.mjs.\n" +
  "   MAIN world / document_start: GraphQL interception + action-bar button.\n" +
  "   EXT_MODE=true -> hands downloads to extension-background.js via window.postMessage.\n" +
  "   No remote code, no telemetry. */\n";
await fs.writeFile(path.join(EXT, "content-main.js"), header + content, "utf8");

for (const f of ["extension-bridge.js", "extension-background.js"]) {
  await fs.copyFile(path.join(BASE, f), path.join(EXT, f));
}

const matches = ["https://x.com/*", "https://twitter.com/*"];
const manifest = {
  manifest_version: 3,
  name: "X 帖子媒体一键下载",
  short_name: "XMediaBtn",
  version: "1.4.4",
  description: "在 X 帖子操作栏注入下载按钮，按 @账号_时间[_帖子标题] 命名，保存最高画质图片与视频。v1.4.4 修复视频帖按钮被插进播放器容器并被 lg:hidden 隐藏的问题。",
  permissions: ["downloads", "storage"],
  host_permissions: [],
  background: { service_worker: "extension-background.js" },
  content_scripts: [
    {
      matches,
      js: ["content-main.js"],
      run_at: "document_start",
      world: "MAIN",
      all_frames: false,
    },
    {
      matches,
      js: ["extension-bridge.js"],
      run_at: "document_start",
      world: "ISOLATED",
      all_frames: false,
    },
  ],
};
await fs.writeFile(path.join(EXT, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

const readme =
  "X 帖子媒体一键下载 — MV3 扩展 v1.4.4\n\n" +
  "v1.4.4 (2026-12-18): 视频帖的 role=group 播放器容器不再被误当操作栏；\n" +
  "操作栏按互动语义识别（回复/转帖/点赞/书签/分享/analytics），模板优先选可见按钮。\n" +
  "v1.4.3 (2026-12-18): 修正 v1.4.2 时间线按钮全消失的问题；\n" +
  "详情页只保留 URL 焦点帖子（/user/status/<id>），按 id 精确排除回复；\n" +
  "时间线/个人页不按 wrapper 排除，所有帖子恢复按钮。\n" +
  "v1.4.2 (2026-12-18): 排除帖子详情页的评论区回复误挂下载按钮。\n" +
  "v1.4.1 (2026-12-18): 修复部分视频帖没有 /status/ 链接时不显示按钮；\n" +
  "改用视频封面 amplify_video_thumb ID 反查 tweetId，并允许有媒体+操作栏的 article 通过识别。\n" +
  "v1.4.0 (2026-12-13): 新增自愈 —— X 若再次改版导致认不出推文，\n" +
  "自动把当前 DOM 结构快照存到「下载目录/X媒体/诊断/」，\n" +
  "方便据此快速适配。同一种结构只留一份，不会刷屏。\n" +
  "v1.3.0: 适配 X 撤销全部 data-testid 的改版（语义锚点 + snowflake 反推时间）。\n\n" +
  "安装（ego / Chrome / Edge 通用）:\n" +
  "1. 打开 chrome://extensions （ego 里地址栏输入即可）\n" +
  "2. 右上角打开「开发者模式」\n" +
  "3. 点「加载已解压的扩展程序」，选择 extension/ 文件夹\n" +
  "4. 刷新 X 页面，操作栏 analytics 与书签之间会出现下载图标\n" +
  "5. 改过代码后，在扩展卡片上点刷新按钮才生效\n\n" +
  "命名: {@账号}_{时间}[_{帖子标题}][_序号].mp4 / .png / .webp / .jpg\n" +
  "例如 @someone_20261107-1248_帖子标题.mp4\n" +
  "帖子无正文时自动省略标题段，例如 @someone_20261107-1248.mp4\n\n" +
  "最高清:\n" +
  "- 图片保留原始 format（png / webp / jpg）+ name=orig，不强制转 JPG\n" +
  "- 视频取 variants 里最高码率 MP4；缺 bitrate 时按 URL 中的 /宽x高/ 兜底打分\n" +
  "- 视频封面图不单独下载，避免同一张图下两次\n\n" +
  "混合帖: 按 article 内所有 /status/<id> 归集媒体，引用帖图片与主帖视频一起下载\n" +
  "诊断: 按钮 title 显示「捕获 N → 提交 N → 成功 N」，可定位是哪一层丢的\n" +
  "多文件: 走 chrome.downloads 逐个下载，不受浏览器「一次点击多个下载」拦截\n" +
  "下载位置: 浏览器下载目录下的 X媒体/ 子目录\n" +
  "权限: 仅 downloads。无远程代码、无遥测、无数据上报。\n";
await fs.writeFile(path.join(EXT, "README.txt"), readme, "utf8");

console.log("EXT_DIR " + EXT);
console.log("MODE " + (content.includes("const EXT_MODE = true;") ? "extension" : "MISMATCH"));
console.log("WORLDS " + manifest.content_scripts.map((c) => c.world).join(","));
console.log("CONTENT_BYTES " + (await fs.stat(path.join(EXT, "content-main.js"))).size);
