# X 帖子媒体一键下载

一个 Manifest V3 浏览器扩展：在 X（原 Twitter）帖子的操作栏注入一个下载按钮，一键把该帖的图片和视频保存到本地，按 `@账号_时间[_标题]` 自动命名，优先保存最高画质。

适用于 **ego 浏览器 / Chrome / Edge** 等 Chromium 内核浏览器。

## 它能做什么

- **最高画质**：图片保留原始格式（PNG / WebP / JPG）与 `name=orig`，不强制转 JPG；视频取码率最高的 MP4，缺码率信息时按分辨率兜底。
- **智能去重**：同一张图的多种 URL 形式归一到同一个媒体 ID，视频封面不会被当成独立图片重复下载。
- **混合帖 / 引用帖**：按帖子内所有 `/status/<id>` 归集媒体，主帖视频和引用帖图片一起下载，且不会串到别的帖子。
- **规范命名**：`@账号_时间戳[_帖子标题][_序号].扩展名`。新版 X 取消了 `<time>` 元素，时间戳改由推文 ID（snowflake）反推，精确到分钟。
- **易于诊断**：按钮 title 显示「捕获 N → 提交 N → 已发起 N」，出问题能立刻定位是哪一层丢了。
- **自愈快照**：万一 X 再次改版导致按钮消失，扩展会自动把当前页面的 DOM 结构快照存到浏览器下载目录的 `X媒体/诊断/` 下（JSON 文件），拿它就能快速适配。同一种结构只留一份，不会反复刷屏。

## 隐私与安全

- 权限仅 `downloads` 与 `storage`（后者用于自愈快照的结构签名去重），无 `host_permissions`。
- 无远程代码、无遥测、无任何数据上报。
- 媒体抓取通过拦截页面自身的 GraphQL 响应完成，不需要账号密码、不接触 cookies。

## 安装

1. 下载本仓库（Code → Download ZIP）并解压。
2. 打开 `chrome://extensions`（在 ego 浏览器里于地址栏输入即可）。
3. 打开右上角的「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择仓库中的 `extension/` 文件夹。
5. 刷新 X 页面，帖子操作栏的「分析」与「书签」之间会出现下载图标。

> 小提示：改过扩展代码后，需要在扩展卡片上点一下刷新按钮（↻）才会生效。

下载的文件保存在浏览器默认下载目录下的 `X媒体/` 子目录。

## 目录结构

```
.
├── extension/                  # 成品：直接「加载已解压的扩展程序」选这个文件夹
│   ├── manifest.json
│   ├── content-main.js         # 页面主世界注入脚本（构建生成）
│   ├── extension-bridge.js     # ISOLATED 世界消息桥
│   ├── extension-background.js # Service Worker，调用 chrome.downloads
│   └── README.txt
└── src/                        # 真源与工具链
    ├── installer.mjs           # 核心逻辑真源（改这里）
    ├── build-extension.mjs     # 构建脚本：installer.mjs → extension/
    ├── test-media-logic.mjs    # 纯 Node 自检
    ├── extension-bridge.js
    └── extension-background.js
```

## 修改与重新构建

所有路径都基于脚本自身位置推导，克隆到任意机器、任意盘符都能直接运行。**只改真源 `src/installer.mjs`，产物由构建脚本生成，不要手改 `extension/content-main.js`**（否则下次构建会被覆盖）。

```bash
# 重新构建产物（会覆盖 extension/ 下的生成文件）
node src/build-extension.mjs

# 运行数据层自检（应输出 SELFTEST_PASS 15/15）
node src/test-media-logic.mjs
```

## 兼容性说明

X 在 2026 年 12 月撤销了整套 `data-testid`，导致基于 `article[data-testid="tweet"]` 等标识定位的旧版下载扩展集体失效。v1.3.0 起，按钮定位改为语义锚点（`article` + `role=group` + `/status/` 链接 + `aria-label`），并对新旧 DOM 做了双兼容。v1.4.0 增加了自愈兜底：一旦连语义锚点也失效（X 又改版），会连续多次确认后自动导出 DOM 快照（含 HTML 结构、testid 分布、aria-label 清单等），据此可在不联网探测的情况下快速适配。快照结构签名去重，同一种改版只导一份。

v1.4.1 修复了部分视频帖（尤其推广视频）没有 `/status/<id>` 链接时不显示按钮的问题：识别逻辑改为「有操作栏 + 有视频/图片媒体」即可通过，并从视频封面的 `amplify_video_thumb/<mediaId>` 反查推文 ID，保证没有状态链接的视频帖也能下载。

v1.4.2 尝试修复帖子详情页的评论区回复误挂下载按钮，但“按 `div[role=article]` 包裹排除”的规则同时误伤了时间线，导致所有帖子按钮消失。v1.4.3 改为语义化判据：只有在 URL 是帖子详情页（`/user/status/<id>`）时，才只保留焦点帖子并排除回复；时间线/个人页不按 wrapper 排除，所有帖子恢复按钮。

v1.4.4 修复视频帖按钮“DOM 里存在但看不见”的问题：视频播放器容器本身也是 `role=group`，旧逻辑会误把它当操作栏，并克隆其中的 `lg:hidden` 移动端按钮。现在按互动语义（`data-engagement-action`、analytics、书签、回复/转帖/点赞/分享）精准识别操作栏，模板优先选择当前可见的按钮。

## License

MIT
