// 纯 Node 自检：把生成的 content-main.js 放进 vm，验证修复逻辑
// 用法：node src/test-media-logic.mjs
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
const assert = (await import("node:assert/strict")).default;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const EXT = path.join(ROOT, "extension");
const code = await fs.readFile(path.join(EXT, "content-main.js"), "utf8");
const manifest = JSON.parse(await fs.readFile(path.join(EXT, "manifest.json"), "utf8"));
const bridgeSrc = await fs.readFile(path.join(EXT, "extension-bridge.js"), "utf8");
const bgSrc = await fs.readFile(path.join(EXT, "extension-background.js"), "utf8");

const fakeArticle = (imgs) => ({
  querySelector() { return null; },
  querySelectorAll(sel) {
    if (sel.includes("pbs.twimg.com/media")) return imgs.map((src) => ({ src }));
    return [];
  },
});

const listeners = {};
const ctx = {
  window: {
    fetch: () => Promise.resolve({}),
    addEventListener: (t, fn) => { listeners[t] = fn; },
    postMessage: () => {},
  },
  document: {
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, click() {}, remove() {} }),
  },
  location: { origin: "https://x.com" },
  URLSearchParams,
  URL: { createObjectURL: () => "", revokeObjectURL() {} },
  fetch: () => Promise.resolve({}),
  setInterval: () => 0,
  setTimeout: () => 0,
  console,
  XMLHttpRequest: function () {},
};
ctx.XMLHttpRequest.prototype = { open() {}, send() {}, addEventListener() {} };
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: "content-main.js" });

const D = ctx.window.__egoDl;
assert(D && D.on, "installer 未执行");
const { mediaKey, mediaFor, meta, fileNames, photoUrl, extFor, variantScore, collectNode, isTweetArticle, isReplyArticle, isEngagementGroup, tweetIdFromArticle } = D.debug;
const cases = [];
const check = (name, fn) => {
  fn();
  cases.push(name);
};

// 问题1a：同一张图两种 URL 形式必须归一到同一 key
check("dedup-key-normalized", () => {
  assert.equal(
    mediaKey("https://pbs.twimg.com/media/ABC.jpg?format=jpg&name=orig", "photo"),
    mediaKey("https://pbs.twimg.com/media/ABC?format=jpg&name=medium", "photo"),
  );
});

// 问题3a：PNG / WebP 原图不被强制转 JPG，扩展名跟着走
check("photo-original-format", () => {
  const png = photoUrl("https://pbs.twimg.com/media/ABC.png");
  assert.equal(png, "https://pbs.twimg.com/media/ABC.png?format=png&name=orig");
  assert.equal(extFor("photo", png), "png");
  const webp = photoUrl("https://pbs.twimg.com/media/ABC?format=webp&name=medium");
  assert.equal(webp, "https://pbs.twimg.com/media/ABC?format=webp&name=orig");
  assert.equal(extFor("photo", webp), "webp");
  assert.equal(extFor("video", "whatever"), "mp4");
});

// 问题3b：视频取最高码率 MP4
check("video-highest-bitrate", () => {
  const got = [];
  collectNode(
    { video_info: { variants: [
      { content_type: "video/mp4", bitrate: 832000, url: "https://video.twimg.com/amplify_video/9/vid/avc1/640x360/a.mp4" },
      { content_type: "video/mp4", bitrate: 5000000, url: "https://video.twimg.com/amplify_video/9/vid/avc1/1920x1080/b.mp4" },
      { content_type: "application/x-mpegURL", url: "https://video.twimg.com/9/master.m3u8" },
    ] } },
    "111", (x) => got.push(x), {},
  );
  assert.equal(got.length, 1);
  assert(got[0].url.includes("1920x1080"), "没选到 1080p");
});

// 问题3c：bitrate 缺失时按 URL 分辨率兜底，不能误取低画质
check("video-resolution-fallback", () => {
  const got = [];
  collectNode(
    { video_info: { variants: [
      { content_type: "video/mp4", url: "https://video.twimg.com/amplify_video/9/vid/avc1/640x360/a.mp4" },
      { content_type: "video/mp4", url: "https://video.twimg.com/amplify_video/9/vid/avc1/1280x720/b.mp4" },
    ] } },
    "111", (x) => got.push(x), {},
  );
  assert(got[0].url.includes("1280x720"), "分辨率兜底失效");
  assert(variantScore({ bitrate: 0, url: "https://x/1280x720/a.mp4" }) > variantScore({ bitrate: 0, url: "https://x/640x360/a.mp4" }));
});

// 问题1b：视频封面只登记 covers，不产生 photo 条目
check("video-cover-excluded", () => {
  const covers = {};
  const got = [];
  collectNode(
    {
      video_info: { variants: [{ content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/amplify_video/9/vid/avc1/1280x720/v.mp4" }] },
      media_url_https: "https://pbs.twimg.com/media/COVER.jpg",
    },
    "111", (x) => got.push(x), covers,
  );
  assert.equal(got.length, 1, "封面被当成第二张图");
  assert.equal(got[0].kind, "video");
  assert.equal(Object.keys(covers).length, 1, "封面未登记到 covers");
});

// 问题2（数据层）：图+视频混合帖必须全部返回，且 DOM 重复图片被去掉
check("mixed-media-all-and-dedup", () => {
  ctx.window.__egoSniffer.media = [
    { kind: "video", tweetId: "111", url: "https://video.twimg.com/amplify_video/9/vid/avc1/1920x1080/v.mp4" },
    { kind: "photo", tweetId: "111", url: "https://pbs.twimg.com/media/PIC.png?format=png&name=orig" },
  ];
  ctx.window.__egoSniffer.covers = {};
  const items = mediaFor(fakeArticle(["https://pbs.twimg.com/media/PIC?format=png&name=medium"]), "111");
  assert.equal(items.length, 2, "混合媒体只拿到 " + items.length + " 条");
  const names = fileNames({ base: "someone_20261107-1248_标题" }, items);
  assert.equal(names.length, 2);
  assert(names[0].filename.endsWith(".mp4"));
  assert(names[1].filename.endsWith(".png"));
  assert(names.every((n) => n.filename.includes("_1") || n.filename.includes("_2")));
});

// 无正文帖不带「无标题」占位
check("no-title-omitted", () => {
  const m = meta(fakeArticle([]));
  assert(!m.base.includes("无标题"));
  assert.equal(m.base, "unknown_unknown-time");
});

// 作者改用带 @ 的账号名，不用显示昵称
check("author-at-handle", () => {
  const art = {
    querySelector(sel) {
      if (sel.includes("/status/")) return { getAttribute: () => "/someone/status/2118857513164742980" };
      if (sel.includes("User-Name")) return { innerText: "显示昵称\n@someone\n·\n18小时" };
      if (sel === "time") return { getAttribute: () => "2026-11-07T04:48:00.000Z", innerText: "18小时" };
      if (sel.includes("tweetText")) return { innerText: "帖子正文内容" };
      return null;
    },
    querySelectorAll() { return []; },
  };
  const m = meta(art);
  assert.equal(m.author, "@someone");
  assert(m.base.startsWith("@someone_"));
  assert(m.base.includes("帖子正文内容"));
});

// 混合/引用帖：主帖视频 + 引用帖图片 tweetId 不同，必须一起返回，且不能串到别的帖
check("mixed-quote-post-ids", () => {
  ctx.window.__egoSniffer.media = [
    { kind: "video", tweetId: "111", url: "https://video.twimg.com/amplify_video/9/vid/avc1/1920x1080/v.mp4" },
    { kind: "photo", tweetId: "222", url: "https://pbs.twimg.com/media/QUOTE.png?format=png&name=orig" },
    { kind: "photo", tweetId: "333", url: "https://pbs.twimg.com/media/OTHER.png?format=png&name=orig" },
  ];
  ctx.window.__egoSniffer.covers = {};
  const art = {
    querySelectorAll(sel) {
      if (sel.includes("/status/")) return [
        { getAttribute: () => "/a/status/111" },
        { getAttribute: () => "/b/status/222" },
      ];
      return [];
    },
  };
  const items = mediaFor(art, "111");
  assert.equal(items.length, 2, "混合帖只拿到 " + items.length + " 条");
  assert(items.some((x) => x.kind === "video"));
  assert(items.some((x) => x.url.includes("QUOTE")));
  assert(!items.some((x) => x.url.includes("OTHER")), "串到别的帖子了");
});

// v1.4.1：无 /status/ 链接的视频帖也要认出，并用封面 mediaId 反查 tweetId
check("video-without-status-link", () => {
  const tid = "2118857513164742980";
  ctx.window.__egoSniffer.media = [
    { kind: "video", tweetId: tid, url: "https://video.twimg.com/amplify_video/9/vid/avc1/1280x720/v.mp4" },
  ];
  ctx.window.__egoSniffer.covers = {};
  const video = { poster: "https://pbs.twimg.com/amplify_video_thumb/9/img/cover.jpg" };
  const art = {
    querySelector(sel) {
      if (sel === "video") return video;
      if (sel === '[role="group"]') return {};
      if (sel === 'a[href^="/"]') return { getAttribute: () => "/someone" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "video") return [video];
      if (sel.includes('img[src*="amplify_video_thumb"]')) return [];
      if (sel.includes('img[src*="pbs.twimg.com/media/"]')) return [];
      if (sel.includes("/status/")) return [];
      return [];
    },
  };
  assert.equal(isTweetArticle(art), true, "无 status 视频帖未被识别");
  assert.equal(tweetIdFromArticle(art), tid, "封面 mediaId 未反查到 tweetId");
  const items = mediaFor(art, "");
  assert.equal(items.length, 1, "无 status 视频帖未捕获媒体");
  assert.equal(items[0].kind, "video");
  const m = meta(art);
  assert.equal(m.id, tid);
  assert.equal(m.author, "@someone");
  assert(!m.base.includes("unknown-time"), "未用 snowflake 反推时间");
});

// v1.4.3：仅在帖子详情页排除回复（按 URL 焦点 id），时间线全部保留
check("reply-articles-excluded", () => {
  const mk = (href, wrapped) => ({
    parentElement: wrapped
      ? { tagName: "DIV", getAttribute: (k) => (k === "role" ? "article" : null), parentElement: null }
      : null,
    querySelector(sel) {
      if (sel.includes("/status/")) return { getAttribute: () => href };
      if (sel === '[role="group"]') return {};
      return null;
    },
    querySelectorAll() { return []; },
  });

  // 详情页：主帖 id == URL 焦点 id -> 保留；回复 id != 焦点 id -> 排除
  ctx.location.pathname = "/someone/status/111";
  const main = mk("/someone/status/111", false);
  const reply = mk("/someone/status/222", true);
  assert.equal(isReplyArticle(main), false, "主帖被误判为回复");
  assert.equal(isTweetArticle(main), true, "主帖未被识别");
  assert.equal(isReplyArticle(reply), true, "回复 article 未被排除");
  assert.equal(isTweetArticle(reply), false, "回复 article 仍被当成帖子挂按钮");

  // 详情页里无 status 的推广回复同样包在 wrapper 中，也要排除
  const promoReply = mk("", true);
  assert.equal(isTweetArticle(promoReply), false, "无 status 详情页回复未被排除");
  // 详情页主帖若本身无 status（部分视频帖），不包 wrapper，应保留
  const mainNoStatus = mk("", false);
  assert.equal(isReplyArticle(mainNoStatus), false, "无 status 主帖被误判为回复");

  // 时间线：每条 article 都包在 div[role=article] 里，不能因此误杀
  ctx.location.pathname = "/home";
  assert.equal(isReplyArticle(reply), false, "时间线 article 被误判为回复");
  assert.equal(isTweetArticle(reply), true, "时间线帖子未被识别（v1.4.2 回归）");
  delete ctx.location.pathname;
});

// v1.4.4：视频播放器容器也是 role=group，不能被当成操作栏
check("video-player-group-not-actionbar", () => {
  const mediaGroup = {
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (sel === 'button,[role="button"],a') return [
        { getAttribute: () => "暂停" },
        { getAttribute: () => "查看媒体" },
      ];
      return [];
    },
  };
  const actionGroup = {
    querySelector(sel) { return sel === "[data-engagement-action]" ? {} : null; },
    querySelectorAll() { return []; },
  };
  assert.equal(isEngagementGroup(mediaGroup), false, "视频播放器容器被当成操作栏");
  assert.equal(isEngagementGroup(actionGroup), true, "真实操作栏未被识别");
});

// 扩展产物结构 + 桥 ACK / 后台超时保护
check("extension-structure", () => {
  assert(code.includes("const EXT_MODE = true;"), "EXT_MODE 未切换");
  assert.equal(manifest.version, "1.4.4");
  assert(manifest.permissions.includes("downloads"));
  assert(manifest.permissions.includes("storage"), "缺少 storage 权限（自愈签名去重依赖它）");
  assert(manifest.background && manifest.background.service_worker === "extension-background.js");
  assert.deepEqual(manifest.content_scripts.map((c) => c.world), ["MAIN", "ISOLATED"]);
  assert(bridgeSrc.includes("EGO_DL_ACK") && bridgeSrc.includes("DL_MARKER"), "桥缺少 ACK/marker");
  assert(bgSrc.includes("withTimeout") && bgSrc.includes("startDownload"), "后台缺少超时/兼容层");
});

// 自愈：快照采集字段完整（下次适配所需的一切都在）
check("selfheal-snapshot-fields", () => {
  const { collectSnapshot } = D.debug;
  assert(typeof collectSnapshot === "function", "collectSnapshot 未暴露");
  const snap = collectSnapshot();
  for (const k of ["version", "capturedAt", "url", "articleCount", "recognizedCount",
                   "groupCount", "testidFreqSorted", "articleTestids", "firstArticleHTML",
                   "firstGroupHTML", "ariaLabels", "statusLinks"]) {
    assert(k in snap, "快照缺字段 " + k);
  }
  assert.equal(snap.version, "1.4.4");
  assert(Array.isArray(snap.testidFreqSorted) && Array.isArray(snap.ariaLabels));
});

// 自愈：桥/后台都认得 EGO_SNAPSHOT 消息，且后台有结构签名去重
check("selfheal-pipeline", () => {
  assert(bridgeSrc.includes("EGO_SNAPSHOT") && bridgeSrc.includes("EGO_SNAPSHOT_RESULT"), "桥未转快照/回执");
  assert(bgSrc.includes('msg.type === "EGO_SNAPSHOT"'), "后台未处理快照");
  assert(bgSrc.includes("snapshotSignature") && bgSrc.includes("egoSelfHealSig"), "后台缺签名去重");
  assert(bgSrc.includes("chrome.storage.local"), "后台未用持久存储存签名");
  assert(code.includes("EGO_SNAPSHOT") && code.includes("maybeSelfHeal"), "MAIN 未发快照/未做误报防护");
  assert(code.includes("D.snapFailStreak < 5"), "缺少连续失败确认（防首屏误报）");
});

console.log("SELFTEST_PASS " + cases.length + "/" + cases.length);
for (const c of cases) console.log("  OK " + c);
