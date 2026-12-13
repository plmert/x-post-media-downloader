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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "EGO_DL" || !Array.isArray(msg.items)) return;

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
