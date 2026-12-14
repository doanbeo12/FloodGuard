(() => {
  "use strict";
  const el = id => document.getElementById(id);
  if (!el("rainRiseConclusion")) return;

  const base = String(window.FLOODGUARD_API_BASE_URL || location.origin).replace(new RegExp("/$"), "");
  // TN-02 (report): 4500 mL / 156 mechanical tips = 28.846... mL/tip.
  // The test counted 312 accepted Reed edges for 156 mechanical tips.
  const ML_PER_TIP = 4500 / 156;
  const PULSES_PER_TIP = 2;
  const SAMPLE_SECONDS = 10; // Node 1 publishes one sample about every 10 seconds.
  const STALE_CAMERA_MS = 15000;
  const POLL_MS = 2500;
  let busy = false, timer = null, stopped = false;

  const write = (id, value) => {
    const target = el(id);
    if (target) target.textContent = value;
  };
  const setConclusion = value => write("rainRiseConclusion", value);
  const finite = value => typeof value === "number" && Number.isFinite(value);
  function schedule(delay = POLL_MS) {
    if (timer !== null) clearTimeout(timer);
    if (!stopped) timer = setTimeout(refresh, delay);
  }
  async function fetchJSON(path, signal) {
    const response = await fetch(base + path, { cache: "no-store", signal });
    if (!response.ok) throw Error("HTTP " + response.status);
    return response.json();
  }
  function render(nodeData, cameraData) {
    const node = nodeData?.online === true ? nodeData.node : null;
    const edges = node && finite(node.rainTipsInterval) && node.rainTipsInterval >= 0
      ? node.rainTipsInterval : null;
    // This is volume passing through the bucket, NOT drain flow or rainfall mm/h.
    const flowMlS = edges === null ? null : edges / PULSES_PER_TIP * ML_PER_TIP / SAMPLE_SECONDS;
    const ai = cameraData?.ai;
    const cameraFresh = cameraData?.online === true &&
      ai?.status === "ok" && ai?.obstacle !== "suspected" &&
      finite(ai?.at) && Math.abs(Date.now() - ai.at) <= STALE_CAMERA_MS &&
      finite(ai?.levelCm) && ai.levelCm >= 0;
    const rise = cameraFresh && finite(ai.rateCmMin) ? ai.rateCmMin : null;

    write("rainRiseFlow", flowMlS === null ? "--" : flowMlS.toFixed(2) + " mL/s");
    write("rainRiseRate", rise === null ? "--" :
      (rise > 0 ? "+" : "") + rise.toFixed(2) + " cm/phút");

    if (flowMlS === null || rise === null) {
      setConclusion("Chưa đủ dữ liệu");
      return;
    }
    const rainNow = flowMlS > 0;
    const recentlyRaining = node?.raining === true;
    if (rainNow && rise >= 1) setConclusion("Có mưa, nước dâng nhanh");
    else if (rainNow && rise > 0) setConclusion("Có mưa, nước dâng chậm");
    else if (rainNow) setConclusion("Có mưa, nước chưa dâng");
    else if (recentlyRaining && rise > 0) setConclusion("Vừa có mưa, nước vẫn dâng");
    else if (rise >= 1) setConclusion("Không ghi nhận mưa, nước dâng nhanh");
    else if (rise > 0) setConclusion("Không ghi nhận mưa, nước vẫn dâng");
    else setConclusion("Chưa ghi nhận nước dâng");
  }
  async function refresh() {
    if (busy || stopped) return;
    if (document.hidden) { schedule(); return; }
    busy = true;
    const controller = new AbortController();
    const watchdog = setTimeout(() => controller.abort(), 6000);
    try {
      const [node, camera] = await Promise.all([
        fetchJSON("/api/node1/status", controller.signal),
        fetchJSON("/camera/status", controller.signal)
      ]);
      render(node, camera);
    } catch (_) {
      write("rainRiseFlow", "--");
      write("rainRiseRate", "--");
      setConclusion("Chưa đủ dữ liệu");
    } finally {
      clearTimeout(watchdog);
      busy = false;
      schedule();
    }
  }
  window.addEventListener("pageshow", () => { stopped = false; if (!busy) schedule(0); });
  window.addEventListener("focus", () => { if (!document.hidden && !busy) schedule(0); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !busy) schedule(0);
  });
  window.addEventListener("pagehide", () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  });
  refresh();
})();
