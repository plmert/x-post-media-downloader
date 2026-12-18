/* X Media Button - auto-built from installer.mjs.
   MAIN world / document_start: GraphQL interception + action-bar button.
   EXT_MODE=true -> hands downloads to extension-background.js via window.postMessage.
   No remote code, no telemetry. */
// X 帖子操作栏「一键下载」注入器 —— 页面主世界执行，纯自包含
// 位置：analytics 之后、bookmark 之前；命名：{作者}_{时间}[_{帖子标题}]
// 构建扩展时 build-extension.mjs 会把 EXT_MODE 换成 true（下载交给 chrome.downloads）
(() => {
  const EXT_MODE = true;
  if (window.__egoDl && window.__egoDl.on) return;
  const D = (window.__egoDl = {
    on: true, clicks: 0, lastError: null, buttons: 0,
    pending: null, bridgeAck: false, lastCaptured: 0,
    // 自愈：认路失败连续计数 + 本页只请求一次 + 最近一次快照摘要
    snapFailStreak: 0, snapRequested: false, lastSnapshot: null,
    snapResult: null,
  });
  const DL_MARKER = "EGO_DL_V2";

  // 旧版 sniffer 没有 covers 字段，补齐以便封面去重逻辑生效
  if (window.__egoSniffer && window.__egoSniffer.on && !window.__egoSniffer.covers) {
    window.__egoSniffer.covers = {};
  }

  // ---------- 媒体归一化键 ----------
  // 同一张图在 GraphQL 里是 /media/ABC.jpg，在 DOM 里是 /media/ABC?format=...
  // 按完整 URL 去重会误判成两张，必须按「媒体 ID」归一。
  const mediaKey = (url, kind) => {
    const u = String(url || "").split("?")[0].split("#")[0];
    const img = /\/media\/([A-Za-z0-9_-]+)/.exec(u);
    if (img) return "img:" + img[1];
    const vid = /(?:amplify_video|ext_tw_video|video)\/(\d+)\/vid\/[^/]+\/[^/]+\/([A-Za-z0-9_-]+)/.exec(u);
    if (vid) return "vid:" + vid[1] + ":" + vid[2];
    return String(kind || "?") + ":" + u;
  };

  // X 的部分视频帖（尤其推广视频）没有 /status/<id> 链接，但视频封面仍带
  // amplify_video_thumb/<mediaId>。用它和 GraphQL 捕获记录反查，可补回 tweetId。
  const amplifyIdFromUrl = (u) => {
    const m = /\/(?:amplify_video_thumb|amplify_video|ext_tw_video)\/(\d+)/.exec(String(u || ""));
    return m ? m[1] : null;
  };
  const articleAmplifyIds = (article) => {
    const ids = new Set();
    for (const v of article.querySelectorAll("video")) {
      const id = amplifyIdFromUrl(v.poster || "");
      if (id) ids.add(id);
    }
    for (const img of article.querySelectorAll('img[src*="amplify_video_thumb"]')) {
      const id = amplifyIdFromUrl(img.src || "");
      if (id) ids.add(id);
    }
    return [...ids];
  };
  const tweetIdFromArticle = (article) => {
    const link = article.querySelector('a[href*="/status/"]');
    if (link) {
      const m = /\/([^/]+)\/status\/(\d+)/.exec(link.getAttribute("href") || "");
      if (m) return m[2];
    }
    const S = window.__egoSniffer;
    if (S && Array.isArray(S.media)) {
      for (const aid of articleAmplifyIds(article)) {
        const hit = S.media.find((m) => {
          const u = String((m && m.url) || "");
          return u.includes("/amplify_video/" + aid + "/") || u.includes("/ext_tw_video/" + aid + "/");
        });
        if (hit && hit.tweetId) return hit.tweetId;
      }
    }
    return "";
  };

  // 最高清图片：保留原始 format + name=orig，不把 PNG/WebP 硬转 JPG
  const photoUrl = (raw) => {
    const u = String(raw || "");
    const qs = u.includes("?") ? u.slice(u.indexOf("?") + 1) : "";
    const q = new URLSearchParams(qs);
    let fmt = (q.get("format") || "").toLowerCase();
    if (!fmt) {
      const m = /\.(jpg|jpeg|png|webp)(?:$|\?)/i.exec(u);
      fmt = m ? m[1].toLowerCase() : "jpg";
    }
    if (fmt === "jpeg") fmt = "jpg";
    if (!/^(jpg|png|webp)$/.test(fmt)) fmt = "jpg";
    return u.split("?")[0] + "?format=" + fmt + "&name=orig";
  };

  const extFor = (kind, url) => {
    if (kind === "video") return "mp4";
    const u = String(url || "");
    const q = new URLSearchParams(u.includes("?") ? u.slice(u.indexOf("?") + 1) : "");
    const f = (q.get("format") || "").toLowerCase();
    return f === "png" ? "png" : f === "webp" ? "webp" : "jpg";
  };

  // 最高清视频：bitrate 优先；缺失时从 URL 的 /WxH/ 解析分辨率兜底
  const variantScore = (v) => {
    const b = Number(v && v.bitrate) || 0;
    if (b > 0) return b;
    const m = /\/(\d{2,5})x(\d{2,5})\//.exec(String((v && v.url) || ""));
    return m ? Number(m[1]) * Number(m[2]) : 0;
  };

  // ---------- 1. GraphQL 拦截（刷新后仍需可用） ----------
  // 单个 media 节点的采集放在顶层，便于 Node 侧自检
  const collectNode = (v, tid, addFn, covers) => {
    const hasVideo = !!(v.video_info && Array.isArray(v.video_info.variants));
    if (hasVideo) {
      const mp4 = v.video_info.variants
        .filter((x) => x && x.url && /^video\/mp4/i.test(x.content_type || ""))
        .sort((a, b) => variantScore(b) - variantScore(a));
      const hls = v.video_info.variants.find((x) => x && /mpegURL/i.test(x.content_type || ""));
      if (mp4.length) {
        addFn({
          kind: "video", tweetId: tid, url: mp4[0].url,
          bitrate: Number(mp4[0].bitrate) || 0, quality: variantScore(mp4[0]), hlsOnly: false,
        });
      } else if (hls) {
        addFn({ kind: "hls", tweetId: tid, url: hls.url, hlsOnly: true });
      }
    }
    // 视频/GIF 对象的 media_url_https 是封面图，不是独立照片：
    // 只登记到 covers 供 DOM 兜底排除，绝不 add 成 photo。
    if (typeof v.media_url_https === "string" && v.media_url_https.includes("twimg.com")) {
      const full = photoUrl(v.media_url_https);
      if (hasVideo) covers[mediaKey(full, "photo")] = 1;
      else addFn({ kind: "photo", tweetId: tid, url: full });
    }
  };

  if (!(window.__egoSniffer && window.__egoSniffer.on)) {
    const S = (window.__egoSniffer = { on: true, seen: 0, media: [], keys: {}, covers: {} });
    const add = (it) => {
      if (!it.url) return;
      const k = mediaKey(it.url, it.kind);
      if (S.keys[k]) return;
      S.keys[k] = 1;
      S.media.push(it);
    };
    const walk = (v, ctx, d) => {
      if (v === null || v === undefined || d > 24) return;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) walk(v[i], ctx, d + 1);
        return;
      }
      if (typeof v !== "object") return;
      let tid = ctx.tweetId;
      if (typeof v.rest_id === "string" && /^\d{10,25}$/.test(v.rest_id)) tid = v.rest_id;
      else if (!tid && typeof v.id_str === "string" && /^\d{10,25}$/.test(v.id_str)) tid = v.id_str;
      const child = tid === ctx.tweetId ? ctx : { tweetId: tid };
      collectNode(v, tid, add, S.covers);
      for (const k in v) {
        if (k === "variants" || k === "video_info") continue;
        walk(v[k], child, d + 1);
      }
    };
    const handle = (t) => {
      S.seen++;
      let j;
      try { j = JSON.parse(t); } catch (e) { return; }
      walk(j, { tweetId: null }, 0);
    };
    const isApi = (u) => /\/i\/api\//.test(u) || /graphql/i.test(u);
    const of = window.fetch;
    window.fetch = function (...a) {
      const u = typeof a[0] === "string" ? a[0] : (a[0] && a[0].url) || "";
      const p = of.apply(this, a);
      if (isApi(u)) {
        p.then((r) => {
          try { r.clone().text().then((t) => handle(t)).catch(() => {}); } catch (e) {}
        }).catch(() => {});
      }
      return p;
    };
    const oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u, ...rest) {
      this.__egoUrl = String(u || "");
      return oo.call(this, m, u, ...rest);
    };
    const os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...a) {
      this.addEventListener("load", () => {
        if (isApi(this.__egoUrl || "")) {
          try { handle(this.responseText); } catch (e) {}
        }
      });
      return os.apply(this, a);
    };
  }

  // ---------- 2. 图标与状态 ----------
  const DL_PATH =
    "M12 2a1 1 0 0 1 1 1v10.586l3.293-3.293a1 1 0 1 1 1.414 1.414l-5 5a1 1 0 0 1-1.414 0l-5-5a1 1 0 1 1 1.414-1.414L11 13.586V3a1 1 0 0 1 1-1zM4 18a1 1 0 0 1 1 1v1h14v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1z";
  const GREY = "rgb(83, 100, 113)";
  const PURPLE = "rgb(120, 86, 255)";
  const GREEN = "rgb(0, 186, 124)";
  const RED = "rgb(244, 33, 46)";

  const tint = (btn, color) => {
    const holder = btn.querySelector("[data-ego-holder]") || btn.querySelector("[dir=ltr]");
    if (holder) holder.style.color = color;
    const svg = btn.querySelector("svg");
    if (svg) svg.style.color = color;
  };

  // 图标容器改为纯内联样式，不依赖 X 的混淆 class：
  // X 2026-12 起把 css-xxx/r-xxx 换成 Tailwind 语义类，旧 class 会渲染异常。
  const ICON_WRAP =
    '<div data-ego-holder dir="ltr" style="display:flex;align-items:center;justify-content:center;width:34.75px;min-height:34.75px;border-radius:9999px;color:' +
    GREY +
    '"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="' +
    DL_PATH +
    '"></path></svg></div>';

  // ---------- 3. 文件名：{作者}_{时间}[_{帖子标题}] ----------
  const clean = (s, max) =>
    String(s || "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .replace(/[. ]+$/g, "")
      .trim()
      .slice(0, max || 30);
  const p2 = (n) => String(n).padStart(2, "0");

  // 推文 ID 是 snowflake：时间戳 = (id >> 22) + 1288834974657(ms)。
  // 新版 X 撤掉 <time>，用这个反推，精确到分钟、且不受「22小时」之类相对文案影响。
  const snowflakeStamp = (id) => {
    const n = Number(id);
    if (!Number.isFinite(n) || n < 1e12) return null;
    const ms = Math.floor(n / 4194304) + 1288834974657;
    const dt = new Date(ms);
    if (isNaN(dt.getTime())) return null;
    return dt.getFullYear() + p2(dt.getMonth() + 1) + p2(dt.getDate()) + "-" + p2(dt.getHours()) + p2(dt.getMinutes());
  };

  const meta = (article) => {
    let handle = "", id = "";
    const link = article.querySelector('a[href*="/status/"]');
    if (link) {
      const m = /\/([^/]+)\/status\/(\d+)/.exec(link.getAttribute("href") || "");
      if (m) { handle = m[1]; id = m[2]; }
    }
    // 无 status 链接的视频帖：用封面 mediaId 反查 tweetId；作者链接也做兜底
    if (!id) id = tweetIdFromArticle(article);
    if (!handle) {
      const a = article.querySelector('a[href^="/"]');
      const hm = a ? /^\/([A-Za-z0-9_]{1,15})\/?$/.exec(a.getAttribute("href") || "") : null;
      if (hm && !["home", "explore", "notifications", "messages", "i", "search"].includes(hm[1])) handle = hm[1];
    }
    // 作者：旧版 User-Name；新版用 dir=auto + font-semibold 的显示名容器
    const un = article.querySelector('[data-testid="User-Name"]') ||
               article.querySelector('[dir="auto"].font-semibold');
    const lines = un ? (un.innerText || "").split("\n").map((x) => x.trim()).filter(Boolean) : [];
    const display = lines.find((x) => x && !x.startsWith("@") && !/^\d/.test(x)) || "";
    // 作者用带 @ 的账号名（@handle），唯一且排序稳定
    const safeHandle = String(handle || "").replace(/[^A-Za-z0-9_]/g, "");
    const author = safeHandle ? "@" + safeHandle : (clean(display, 20) || "unknown");

    // 时间：旧版 <time datetime>；新版 snowflake 反推
    const t = article.querySelector("time");
    let stamp = "unknown-time";
    if (t && t.getAttribute("datetime")) {
      const dt = new Date(t.getAttribute("datetime"));
      if (!isNaN(dt.getTime())) {
        stamp = dt.getFullYear() + p2(dt.getMonth() + 1) + p2(dt.getDate()) + "-" + p2(dt.getHours()) + p2(dt.getMinutes());
      }
    } else if (t) stamp = clean((t.innerText || "").trim(), 12) || "unknown-time";
    if (stamp === "unknown-time" && id) stamp = snowflakeStamp(id) || stamp;

    // 正文：旧版 tweetText；新版用 [lang] 或 whitespace-pre-wrap 的 dir=auto 容器
    const txt = article.querySelector('[data-testid="tweetText"]') ||
                article.querySelector('[dir="auto"][lang]') ||
                article.querySelector('[dir="auto"].whitespace-pre-wrap');
    // 纯媒体帖没有正文：省略标题段，不留「无标题」占位
    const title = clean(txt ? (txt.innerText || "").split("\n")[0] : "", 30);
    const base = [author, stamp, title].filter(Boolean).join("_");
    return { handle, id, author, stamp, title, base };
  };

  // ---------- 4. 该帖媒体：按媒体 ID 去重 + 封面排除 ----------
  const mediaFor = (article, id) => {
    const S = window.__egoSniffer;
    const covers = (S && S.covers) || {};
    const out = [], keys = {};
    const push = (m) => {
      if (!m.url || m.kind === "hls") return;
      const k = mediaKey(m.url, m.kind);
      if (keys[k]) return;
      keys[k] = 1;
      out.push(m);
    };

    if (S) {
      // 混合帖 / 引用帖里会出现多个 /status/<id> 链接：主帖视频和引用帖图片
      // 的 tweetId 并不相同。只按主帖 id 过滤就会漏掉其余媒体 —— 这是
      // 「混合帖只下第一个」的数据层根因。改为收集 article 内所有 status id。
      const ids = new Set();
      if (id) ids.add(id);
      for (const a of article.querySelectorAll('a[href*="/status/"]')) {
        const m = /\/status\/(\d+)/.exec(a.getAttribute("href") || "");
        if (m) ids.add(m[1]);
      }
      const amplifyIds = articleAmplifyIds(article);
      const matched = S.media.filter((m) => {
        if (m.tweetId && ids.has(m.tweetId)) return true;
        const u = String((m && m.url) || "");
        return amplifyIds.some((aid) =>
          u.includes("/amplify_video/" + aid + "/") || u.includes("/ext_tw_video/" + aid + "/"));
      });
      if (matched.length) matched.forEach(push);
      else if (id) S.media.filter((m) => !m.tweetId).forEach(push);
    }

    // DOM 图片兜底：跳过已登记为「视频封面」的那张，避免下两次
    for (const img of article.querySelectorAll('img[src*="pbs.twimg.com/media/"]')) {
      const u = photoUrl(img.src);
      if (covers[mediaKey(u, "photo")]) continue;
      push({ kind: "photo", url: u });
    }
    return out;
  };

  // ---------- 5. 下载 ----------
  const fileNames = (info, items) =>
    items.map((it, i) => ({
      url: it.url,
      filename: info.base + (items.length > 1 ? "_" + (i + 1) : "") + "." + extFor(it.kind, it.url),
    }));

  const saveBlob = async (url, filename) => {
    const r = await fetch(url, { credentials: "omit" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
    return blob.size;
  };

  // 网页降级路径：没有扩展桥时用，Chrome 通常只放行一次手势里的第 1 个下载
  const downloadInPage = async (info, items, btn) => {
    let ok = 0;
    const files = fileNames(info, items);
    for (let i = 0; i < items.length; i++) {
      try { await saveBlob(items[i].url, files[i].filename); ok++; D.clicks++; }
      catch (e) { D.lastError = String(e && e.message ? e.message : e); }
      if (i < items.length - 1) await new Promise((r) => setTimeout(r, 900));
    }
    tint(btn, ok ? GREEN : RED);
    btn.title = "网页模式 触发 " + ok + "/" + items.length + " 个（只保证第 1 个，请装扩展）";
    btn.dataset.busy = "0";
    setTimeout(() => { tint(btn, GREY); btn.title = "一键下载该帖图片/视频"; }, 4500);
  };

  // 扩展模式：MAIN world 收 ACK / RESULT，按钮 title 全程显示三段计数便于定位
  if (EXT_MODE) {
    window.addEventListener("message", (ev) => {
      const d = ev.data;
      if (!d || d.marker !== DL_MARKER) return; // 不用 ev.source 判断，跨 JS 世界易误判
      if (d.type === "EGO_DL_ACK") {
        D.bridgeAck = true;
        if (D.pending) D.pending.title = "捕获 " + D.lastCaptured + " → 提交 " + (Number(d.total) || 0) + " → 扩展下载中";
        return;
      }
      if (d.type === "EGO_DL_RESULT" && D.pending) {
        const btn = D.pending;
        D.pending = null;
        const good = Number(d.ok) || 0;
        const total = Number(d.total) || 0;
        tint(btn, good === total && good > 0 ? GREEN : RED);
        // chrome.downloads.download 的回调在下载「开始」时返回 id，不是完成；
        // service worker 不宜长挂等待完成，所以这里如实写「已发起」。
        btn.title = "捕获 " + D.lastCaptured + " → 提交 " + total + " → 已发起 " + good + (d.error ? " | " + d.error : "");
        setTimeout(() => { tint(btn, GREY); btn.title = "一键下载该帖图片/视频"; }, 6000);
      }
    });
  }

  const onClick = async (btn, ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (btn.dataset.busy === "1") return;
    btn.dataset.busy = "1";
    const article = btn.closest('article[data-testid="tweet"]') || btn.closest("article");
    if (!article) { btn.dataset.busy = "0"; return; }

    const info = meta(article);
    const items = mediaFor(article, info.id);
    tint(btn, PURPLE);

    if (!items.length) {
      D.lastError = "no-media:" + info.id;
      btn.title = "未捕获到媒体，滚动一下或刷新页面再试";
      tint(btn, RED);
      btn.dataset.busy = "0";
      setTimeout(() => { tint(btn, GREY); btn.title = "一键下载该帖图片/视频"; }, 2600);
      return;
    }

    if (EXT_MODE) {
      D.pending = btn;
      D.bridgeAck = false;
      D.lastCaptured = items.length;
      const files = fileNames(info, items);
      const nPhoto = items.filter((x) => x.kind === "photo").length;
      const nVideo = items.length - nPhoto;
      btn.title = "捕获 " + items.length + "（图" + nPhoto + "/视频" + nVideo + "）→ 提交 " + files.length;
      window.postMessage(
        { type: "EGO_DL_REQUEST", marker: DL_MARKER, payload: { items: files, id: info.id } },
        location.origin,
      );
      btn.dataset.busy = "0";
      // 桥 3 秒没 ACK：明确转网页模式，不静默卡住、也不重复下载
      setTimeout(() => {
        if (!D.bridgeAck && D.pending === btn) {
          D.pending = null;
          btn.title = "扩展桥未响应 → 转网页模式（请确认扩展已加载并刷新）";
          downloadInPage(info, items, btn);
        }
      }, 3000);
      return;
    }

    await downloadInPage(info, items, btn);
  };

  // ---------- 6. 造按钮：clone X 自己的 action 容器，插到红框位置 ----------
  // 视频帖的 article 里，视频播放器容器本身也是 role=group（含 暂停/播放/查看媒体 按钮），
  // 不能当操作栏。用互动语义（回复/转帖/点赞/书签/分享/analytics）精准识别操作栏。
  const ENGAGE_RE = /回复|转帖|点赞|书签|分享|reply|repost|like|bookmark|share/i;
  const isVisibleUi = (el) => {
    try {
      if (!el) return false;
      const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
      if (el.getBoundingClientRect) {
        const r = el.getBoundingClientRect();
        if (r && (r.width > 0 || r.height > 0)) return true;
      }
      return !cs || (cs.display !== "none" && cs.visibility !== "hidden");
    } catch (e) { return true; }
  };
  const isEngagementGroup = (g) => {
    if (!g) return false;
    if (g.querySelector("[data-engagement-action]")) return true;
    if (g.querySelector('a[href*="/analytics"]')) return true;
    if (g.querySelector('[data-testid="bookmark"]')) return true;
    for (const b of g.querySelectorAll('button,[role="button"],a')) {
      const a = (b.getAttribute && b.getAttribute("aria-label")) || "";
      if (ENGAGE_RE.test(a)) return true;
    }
    return false;
  };
  const makeButton = (article) => {
    const allGroups = [...article.querySelectorAll('[role="group"]')];
    let groups = allGroups.filter(isEngagementGroup);
    if (!groups.length) groups = allGroups.filter((g) => !g.querySelector("video"));
    const withAnalytics = groups.filter((g) => g.querySelector('a[href*="/analytics"]'));
    if (withAnalytics.length) groups = withAnalytics;
    let group = null;
    for (const g of groups) {
      if (!g.querySelector('[data-testid="ego-download"]') && g.children.length) { group = g; break; }
    }
    if (!group || group.querySelector('[data-testid="ego-download"]')) return false;
    const kids = [...group.children];
    // 模板：优先选当前可见的 button/role=button/a 所在子容器（避免克隆 lg:hidden 移动端按钮）
    let template = null;
    for (const k of kids) {
      const cand = k.querySelector ? k.querySelector("button,[role=button],a") : null;
      if (cand && isVisibleUi(cand)) { template = k; break; }
    }
    if (!template) template = kids.find((k) => k.querySelector("button,[role=button],a")) || kids[0];
    if (!template) return false;

    const wrap = template.cloneNode(true);
    let btn = wrap.querySelector("button") || wrap.querySelector("[role=button]") || wrap.querySelector("a");
    // 克隆来的容器里若没有可点击元素（结构异常），直接用容器本身当按钮
    if (!btn) btn = wrap.matches("button,[role=button],a") ? wrap : null;
    if (!btn) return false;

    btn.innerHTML = ICON_WRAP;
    btn.setAttribute("data-testid", "ego-download");
    btn.setAttribute("aria-label", "下载该帖媒体");
    btn.setAttribute("title", "一键下载该帖图片/视频");
    btn.setAttribute("type", "button");
    if (btn.tagName === "A") btn.removeAttribute("href");
    btn.removeAttribute("aria-expanded");
    btn.removeAttribute("aria-haspopup");

    const info = meta(article);
    btn.dataset.egoBase = info.base;
    btn.dataset.egoTweetId = info.id;
    btn.dataset.egoAuthor = info.author;
    btn.dataset.egoStamp = info.stamp;
    btn.dataset.egoTitle = info.title;
    btn.dataset.busy = "0";

    btn.addEventListener("click", (e) => onClick(btn, e));
    btn.addEventListener("mouseenter", () => { if (btn.dataset.busy !== "1") tint(btn, PURPLE); });
    btn.addEventListener("mouseleave", () => { if (btn.dataset.busy !== "1") tint(btn, GREY); });

    // 锚点：优先 analytics 之后；找不到就插到「书签」之前（新版靠 aria-label）。
    const hasAnalytics = (k) =>
      k.querySelector('a[href*="/analytics"]') ||
      k.querySelector('[aria-label*="查看帖子分析"]') ||
      k.querySelector('[aria-label*="views"]') ||
      k.querySelector('[aria-label*="Views"]');
    const anchor = kids.findIndex(hasAnalytics);
    if (anchor >= 0 && kids[anchor + 1]) group.insertBefore(wrap, kids[anchor + 1]);
    else {
      const isBookmark = (k) =>
        k.querySelector('[data-testid="bookmark"]') ||
        k.querySelector('[aria-label*="书签"]') ||
        k.querySelector('[aria-label*="Bookmark"]') ||
        k.querySelector('[aria-label*="bookmark"]');
      const bm = kids.findIndex(isBookmark);
      if (bm >= 0) group.insertBefore(wrap, kids[bm]);
      else group.appendChild(wrap);
    }
    // 兜底：若克隆到的按钮因响应式 class 被隐藏，摘掉 hidden 类强制显示
    if (!isVisibleUi(btn)) {
      try {
        btn.classList.remove("hidden", "lg:hidden", "max-lg:hidden");
        btn.style.display = "flex";
      } catch (e) {}
    }
    return true;
  };

  // ---------- 6b. 找推文：新旧 DOM 双兼容 ----------
  // 新版 X（2026-12 起）撤掉了所有 data-testid，包括 article[data-testid=tweet]。
  // 旧版靠 data-testid 认路全部失效。改为语义锚点并集：
  //   - 旧版：article[data-testid="tweet"]
  //   - 新版：article（role=none / class 含 flex flex-col）—— 用「含 status 链接 + 含 role=group」判定是推文
  // 新版 article 可能嵌套（转帖外壳套内层），用 Set 去重并优先保留内层。
  // v1.4.3：详情页只保留「URL 焦点帖子」本身，排除回复——
  // 时间线每条 article 也都包在 div[role=article] 里，不能按 wrapper 排除；
  // 详情页 /user/status/<id> 中主帖的 status id 必等于 URL 焦点 id，回复 id 都不同。
  const statusIdOf = (a) => {
    const link = a.querySelector('a[href*="/status/"]');
    const m = link ? /\/status\/(\d+)/.exec(link.getAttribute("href") || "") : null;
    return m ? m[1] : "";
  };
  const focalIdOfPage = () => {
    const m = /\/status\/(\d+)/.exec(String((location && location.pathname) || ""));
    return m ? m[1] : "";
  };
  const isReplyArticle = (a) => {
    const focal = focalIdOfPage();
    if (!focal) return false; // 时间线/个人页/搜索页：不做详情页回复排除
    // 详情页里回复（含无 status 链接的推广回复）都包在 div[role=article] 中
    let p = a.parentElement;
    let depth = 0;
    while (p && depth < 6) {
      if (p.tagName === "DIV" && p.getAttribute("role") === "article") return true;
      p = p.parentElement;
      depth++;
    }
    const own = statusIdOf(a);
    if (!own) return false; // 详情页主帖若本身无 status 链接（如部分视频帖）也要保留
    return own !== focal;
  };
  const isTweetArticle = (a) => {
    if (isReplyArticle(a)) return false;
    const hasStatus = !!a.querySelector('a[href*="/status/"]');
    const hasGroup = !!a.querySelector('[role="group"]');
    const hasMedia = !!a.querySelector("video") ||
      !!a.querySelector('img[src*="pbs.twimg.com/media/"]') ||
      !!a.querySelector('img[src*="amplify_video_thumb"]');
    return hasGroup && (hasStatus || hasMedia);
  };
  const findArticles = () => {
    const out = [];
    const legacy = [...document.querySelectorAll('article[data-testid="tweet"]')];
    if (legacy.length) return legacy;
    for (const a of document.querySelectorAll("article")) {
      if (isTweetArticle(a)) out.push(a);
    }
    return out;
  };

  // ---------- 7. 自愈：认路失败时留一张 DOM 快照 ----------
  // 判据：页面上明明有推文流特征（/status/ 链接 + role=group），但 findArticles()
  // 一条都认不出来 —— 说明 X 又换了认路方式。连续 5 次（约 4.5s）都如此才
  // 触发，避免首屏渲染中的误报。快照交给 bridge → background 落盘，结构签名
  // 去重保证「同一种改版」只留一份，不刷屏。
  const looksLikeTimeline = () =>
    document.querySelectorAll('a[href*="/status/"]').length >= 1 &&
    document.querySelectorAll('[role="group"]').length >= 1;

  const collectSnapshot = () => {
    const articles = [...document.querySelectorAll("article")];
    const testidFreq = {};
    for (const el of document.querySelectorAll("[data-testid]")) {
      const t = el.getAttribute("data-testid") || "";
      testidFreq[t] = (testidFreq[t] || 0) + 1;
    }
    const groups = [...document.querySelectorAll('[role="group"]')];
    const labels = [...document.querySelectorAll("[aria-label]")]
      .slice(0, 80)
      .map((e) => e.getAttribute("aria-label"));
    const statusLinks = [...document.querySelectorAll('a[href*="/status/"]')]
      .slice(0, 12)
      .map((a) => a.getAttribute("href"));
    const first = articles[0];
    return {
      version: "1.4.4",
      capturedAt: new Date().toISOString(),
      url: location.href,
      articleCount: articles.length,
      recognizedCount: findArticles().length,
      groupCount: groups.length,
      testidFreqSorted: Object.entries(testidFreq).sort((a, b) => b[1] - a[1]).slice(0, 60),
      articleTestids: articles.slice(0, 8).map((a) => a.getAttribute("data-testid")),
      firstArticleHTML: first ? first.outerHTML.slice(0, 26000) : "",
      firstGroupHTML: groups[0] ? groups[0].outerHTML.slice(0, 8000) : "",
      ariaLabels: labels,
      statusLinks,
    };
  };

  const maybeSelfHeal = () => {
    if (!EXT_MODE || D.snapRequested) return;
    if (findArticles().length > 0) { D.snapFailStreak = 0; return; }
    if (!looksLikeTimeline()) { D.snapFailStreak = 0; return; }
    D.snapFailStreak++;
    if (D.snapFailStreak < 5) return;
    D.snapRequested = true;
    try {
      const snap = collectSnapshot();
      D.lastSnapshot = {
        at: snap.capturedAt, articleCount: snap.articleCount,
        groupCount: snap.groupCount, url: snap.url,
      };
      window.postMessage(
        { type: "EGO_SNAPSHOT", marker: DL_MARKER, payload: snap },
        location.origin,
      );
    } catch (e) {
      D.lastError = "snapshot:" + String(e && e.message ? e.message : e);
    }
  };

  // 收到 bridge 回执：把落盘结果记进状态便于诊断
  if (EXT_MODE) {
    window.addEventListener("message", (ev) => {
      const d = ev.data;
      if (!d || d.marker !== DL_MARKER || d.type !== "EGO_SNAPSHOT_RESULT") return;
      D.snapResult = { saved: !!d.saved, reason: d.reason || null };
    });
  }

  const scan = () => {
    let n = 0;
    for (const a of findArticles()) {
      if (a.querySelector('[data-testid="ego-download"]')) { n++; continue; }
      try { if (makeButton(a)) n++; } catch (e) { D.lastError = String(e && e.message ? e.message : e); }
    }
    D.buttons = n;
    maybeSelfHeal();
  };

  // 自检接口：Node 侧可用 vm 加载后直接验证去重 / 封面排除 / 快照采集
  D.debug = { mediaKey, mediaFor, meta, fileNames, photoUrl, extFor, variantScore, collectNode, collectSnapshot, looksLikeTimeline, isTweetArticle, isReplyArticle, isEngagementGroup, isVisibleUi, tweetIdFromArticle, articleAmplifyIds };

  scan();
  setInterval(scan, 900);
})();
