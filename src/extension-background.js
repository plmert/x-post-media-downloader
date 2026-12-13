// MV3 service worker：用 chrome.downloads 逐个下载
// 网页里连续触发多个 <a download> 会被 Chrome 静默拦截，扩展 API 不受此限制

// 兼容 callback 与 Promise 两种 API 形态，并保证单个失败不拖死整批
const startDownload = (opts) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const fail = (e) => {
      if (!settled) { settled = true; reject(e instanceof Error ? e : new Error(String(e))); }
    };
    try {
      const p = chrome.downloads.download(opts, (id) => {
        const err = chrome.runtime && chrome.runtime.lastError;
        if (err) fail(new Error(err.message));
        else done(id);
      });
      if (p && typeof p.then === "function") p.then(done, fail);
    } catch (e) {
      fail(e);
    }
  });

const withTimeout = (p, ms) =>
  Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error("timeout " + ms + "ms")), ms)),
  ]);

// 结构签名：只对「认路相关的结构特征」做哈希，正文/时间等易变内容不参与，
// 这样同一种 X 改版只留一份快照，不会每次刷新都下载（避免刷屏）。
const snapshotSignature = (s) => {
  const core = JSON.stringify({
    v: s && s.version,
    a: s && s.articleTestids,
    t: s && s.testidFreqSorted,
    g: s && s.groupCount,
    n: s && s.articleCount,
  });
  let h = 5381;
  for (let i = 0; i < core.length; i++) h = ((h << 5) + h + core.charCodeAt(i)) >>> 0;
  return "h" + h.toString(16);
};

const storeGet = (key) =>
  new Promise((resolve) => {
    try {
      const p = chrome.storage.local.get(key, (r) => resolve(r || {}));
      if (p && typeof p.then === "function") p.then((r) => resolve(r || {}), () => resolve({}));
    } catch (e) { resolve({}); }
  });
const storeSet = (obj) =>
  new Promise((resolve) => {
    try {
      const p = chrome.storage.local.set(obj, () => resolve());
      if (p && typeof p.then === "function") p.then(resolve, resolve);
    } catch (e) { resolve(); }
  });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  // 自愈快照落盘：结构签名去重 → data: URL 交给 chrome.downloads 存成 JSON
  if (msg.type === "EGO_SNAPSHOT" && msg.snapshot && typeof msg.snapshot === "object") {
    (async () => {
      try {
        const snap = msg.snapshot;
        const sig = snapshotSignature(snap);
        const prev = await storeGet("egoSelfHealSig");
        if (prev.egoSelfHealSig === sig) {
          sendResponse({ saved: false, reason: "duplicate:" + sig });
          return;
        }
        const json = JSON.stringify(snap, null, 2);
        const dataUrl = "data:application/json;charset=utf-8," + encodeURIComponent(json);
        const stamp = String(snap.capturedAt || Date.now()).replace(/[:.]/g, "-");
        await withTimeout(
          startDownload({
            url: dataUrl,
            filename: "X媒体/诊断/selfheal-" + stamp + ".json",
            conflictAction: "uniquify",
            saveAs: false,
          }),
          20000,
        );
        await storeSet({ egoSelfHealSig: sig, egoSelfHealAt: snap.capturedAt });
        sendResponse({ saved: true, reason: sig });
      } catch (e) {
        sendResponse({ saved: false, reason: String(e && e.message ? e.message : e) });
      }
    })();
    return true;
  }

  if (msg.type !== "EGO_DL" || !Array.isArray(msg.items)) return;

  (async () => {
    let ok = 0;
    const errors = [];
    for (let i = 0; i < msg.items.length; i++) {
      const it = msg.items[i];
      if (!it || !it.url || !it.filename) {
        errors.push("#" + (i + 1) + " 缺 url/filename");
        continue;
      }
      try {
        await withTimeout(
          startDownload({
            url: it.url,
            filename: "X媒体/" + it.filename,
            conflictAction: "uniquify",
            saveAs: false,
          }),
          20000,
        );
        ok++;
      } catch (e) {
        errors.push("#" + (i + 1) + " " + (e && e.message ? e.message : String(e)));
      }
    }
    sendResponse({ ok, total: msg.items.length, error: errors.length ? errors.join("; ") : null });
  })();

  return true; // 保持消息通道，异步 sendResponse
});
