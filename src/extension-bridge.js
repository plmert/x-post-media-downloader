// ISOLATED world 桥：把 MAIN world 的下载请求转交 service worker
// MAIN / ISOLATED 两个 JS 世界不共享变量，但共享 DOM 与 window.postMessage
const DL_MARKER = "EGO_DL_V2";

window.addEventListener("message", (ev) => {
  const d = ev.data;
  // 不检查 ev.source：跨 JS 世界的 window proxy 比较可能误判，改用 marker 防伪造
  if (!d || d.marker !== DL_MARKER) return;

  // 自愈快照：MAIN world 认路失败时发来 DOM 快照，转交后台落盘并回执结果
  if (d.type === "EGO_SNAPSHOT") {
    if (!d.payload || typeof d.payload !== "object") return;
    chrome.runtime.sendMessage(
      { type: "EGO_SNAPSHOT", snapshot: d.payload },
      (resp) => {
        const r = resp || {};
        window.postMessage(
          {
            type: "EGO_SNAPSHOT_RESULT",
            marker: DL_MARKER,
            saved: !!r.saved,
            reason: r.reason || null,
          },
          location.origin,
        );
      },
    );
    return;
  }

  if (d.type !== "EGO_DL_REQUEST") return;
  const payload = d.payload;
  if (!payload || !Array.isArray(payload.items) || !payload.items.length) return;

  // 先 ACK：让 MAIN world 立刻知道桥是通的，不受 service worker 冷启动耗时影响
  window.postMessage(
    { type: "EGO_DL_ACK", marker: DL_MARKER, total: payload.items.length },
    location.origin,
  );

  chrome.runtime.sendMessage(
    { type: "EGO_DL", items: payload.items, id: payload.id },
    (resp) => {
      const r = resp || {};
      window.postMessage(
        {
          type: "EGO_DL_RESULT",
          marker: DL_MARKER,
          ok: Number(r.ok) || 0,
          total: Number(r.total) || payload.items.length,
          error: r.error || null,
        },
        location.origin,
      );
    },
  );
});
