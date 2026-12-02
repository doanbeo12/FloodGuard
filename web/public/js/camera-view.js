(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const image = el("cameraLiveImage"), placeholder = el("cameraOfflineText");
  const badge = el("cameraLiveBadge"), updated = el("cameraLastFrame");
  const aiLevel = el("cameraAiLevel"), aiStatus = el("cameraAiStatus");
  const aiConfidence = el("cameraAiConfidence"), aiUpdated = el("cameraAiUpdated");
  const obstacleStatus = el("cameraObstacleStatus");
  if (!image || !placeholder || !badge || !updated) return;

  const base = String(window.FLOODGUARD_API_BASE_URL || location.origin).replace(/\/$/, "");
  const POLL_MS = 1000;
  const STALE_MS = 15000; // Mirrors backend/camera-http.js
  const labels = {
    ok: "Đã nhận diện (thử nghiệm)",
    uncalibrated: "Chưa hiệu chuẩn",
    not_detected: "Không thấy ranh giới nước",
    out_of_range: "Ngoài phạm vi 0–10 cm",
    low_confidence: "Độ tin cậy thấp",
    offline: "AI ngoại tuyến",
    error: "Lỗi đo mực nước"
  };
  let currentURL = null, lastFrameKey = null, lastFrameAt = 0;
  let working = false, timer = null, stopped = false, forceRefresh = true;


  // Move the existing AI ROI with all three calibration marks, never resize it.
  const overlay=el("rulerOverlay"), frame=el("cameraLiveImage")?.parentElement;
  const edit=el("rulerEdit"), save=el("rulerSave"), cancel=el("rulerCancel"), message=el("rulerMessage");
  let geometry=null, original=null, editing=false, dragging=null;
  function clone(v){return JSON.parse(JSON.stringify(v));}
  function imageBox(){
    if(!frame||!image.naturalWidth||!image.naturalHeight)return null;
    const r=frame.getBoundingClientRect();
    const scale=Math.min(r.width/image.naturalWidth,r.height/image.naturalHeight);
    const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
    return {left:(r.width-w)/2,top:(r.height-h)/2,width:w,height:h};
  }
  function drawRuler(){
    if(!overlay)return;
    const b=imageBox();
    overlay.hidden=!(editing&&geometry&&b);
    if(overlay.hidden)return;
    const r=geometry.roi;
    Object.assign(overlay.style,{
      left:(b.left+r.x1*b.width)+"px",
      top:(b.top+r.y1*b.height)+"px",
      width:((r.x2-r.x1)*b.width)+"px",
      height:((r.y2-r.y1)*b.height)+"px"
    });
  }
  async function loadRuler(){
    if(editing)return;
    try{
      const res=await fetch(base+"/camera/calibration",{cache:"no-store"});
      if(!res.ok)return;
      const state=await res.json();
      if(state.available&&state.geometry){geometry=clone(state.geometry);drawRuler();}
    }catch(_){}
  }
  if(edit&&save&&cancel&&overlay){
    edit.addEventListener("click",async()=>{
      await loadRuler();
      if(!geometry){message.textContent="Camera Relay chưa cung cấp vùng đo";return;}
      original=clone(geometry);editing=true;
      edit.hidden=true;save.hidden=false;cancel.hidden=false;
      message.textContent="Kéo toàn bộ vùng đo đến vị trí cần thiết";
      drawRuler();
    });
    cancel.addEventListener("click",()=>{
      geometry=original;editing=false;edit.hidden=false;save.hidden=true;cancel.hidden=true;
      message.textContent="";drawRuler();
    });
    overlay.addEventListener("pointerdown",e=>{
      if(!editing||!geometry)return;
      const b=imageBox();if(!b)return;
      e.preventDefault();overlay.setPointerCapture(e.pointerId);
      dragging={x:e.clientX,y:e.clientY,rect:clone(geometry.roi),anchors:clone(geometry.anchors),box:b};
    });
    overlay.addEventListener("pointermove",e=>{
      if(!dragging)return;
      const {rect:r,box:b,anchors}=dragging;
      const dx=(e.clientX-dragging.x)/b.width,dy=(e.clientY-dragging.y)/b.height;
      const marginTop=anchors.every(a=>typeof a.y==="number")?Math.min(...anchors.map(a=>a.y)):r.y1;
      const marginBottom=anchors.every(a=>typeof a.y==="number")?Math.max(...anchors.map(a=>a.y)):r.y2;
      const minDy=-Math.min(r.y1,marginTop), maxDy=1-Math.max(r.y2,marginBottom);
      const clampedX=Math.max(-r.x1,Math.min(1-r.x2,dx));
      const clampedY=Math.max(minDy,Math.min(maxDy,dy));
      geometry.roi={x1:r.x1+clampedX,x2:r.x2+clampedX,y1:r.y1+clampedY,y2:r.y2+clampedY};
      geometry.anchors=anchors.map(a=>({...a,y:a.y===null?null:a.y+clampedY}));
      drawRuler();
    });
    const release=()=>{dragging=null;};
    overlay.addEventListener("pointerup",release);
    overlay.addEventListener("pointercancel",release);
    save.addEventListener("click",async()=>{
      if(!geometry)return;
      const key=window.prompt("Nhập khóa hiệu chuẩn Camera AI:");
      if(!key)return;
      save.disabled=true;message.textContent="Đang lưu...";
      try{
        const response=await fetch(base+"/camera/calibration",{
          method:"POST",headers:{"Content-Type":"application/json","x-calibration-key":key},
          body:JSON.stringify(geometry),cache:"no-store"
        });
        if(!response.ok)throw Error(response.status===401?"Khóa không đúng hoặc chưa cài trên Render":"Lưu thất bại (HTTP "+response.status+")");
        editing=false;edit.hidden=false;save.hidden=true;cancel.hidden=true;
        message.textContent="Đã lưu. Camera Relay sẽ áp dụng vị trí mới.";
        drawRuler();
      }catch(err){message.textContent=err.message;}
      finally{save.disabled=false;}
    });
    window.addEventListener("resize",drawRuler);
    loadRuler();
    setInterval(()=>{if(!editing)loadRuler();},10000);
  }

  function cameraState(state) {
    badge.textContent = state === "live" ? "TRỰC TIẾP" :
      state === "retry" ? "Mất kết nối • Đang thử lại" : "Camera ngoại tuyến";
    badge.className = "status-pill " + (state === "live" ? "good" : "muted");
    image.style.display = currentURL ? "block" : "none";
    placeholder.style.display = currentURL ? "none" : "block";
    if (state !== "live" && lastFrameAt) {
      updated.textContent = "Ảnh cuối: " +
        new Date(lastFrameAt).toLocaleTimeString("vi-VN", {hour12:false}) +
        " (không trực tiếp)";
    }
  }

  function showFloodAlert(level) {
    const card=el("floodAlertCard"), text=el("floodAlertText");
    if (!card || !text) return;
    const valid=typeof level==="number" && Number.isFinite(level) && level>=0;
    const status=!valid ? ["--","unknown"]
      :level>7 ? ["Ngập nghiêm trọng","critical"]
      :level>5 ? ["Ngập cao","high"]
      :level>=3 ? ["Đang ngập","flooding"]
      :["Không ngập","safe"];
    text.textContent=status[0];
    card.className="card flood-alert flood-alert--"+status[1];
  }

  function showAI(ai) {
    if (!aiLevel) return;
    const fresh = ai && Number.isFinite(Number(ai.at)) &&
      Math.abs(Date.now() - Number(ai.at)) <= STALE_MS;
    const valid = fresh && ai.status === "ok" &&
      typeof ai.levelCm === "number" && Number.isFinite(ai.levelCm) &&
      ai.levelCm >= 0 && ai.levelCm <= 10;
    if (obstacleStatus) {
      const obstacle = fresh && ai.method === "yolo" ? ai.obstacle : "unknown";
      obstacleStatus.textContent = obstacle === "suspected" ? "Có vật cản" : "";
      obstacleStatus.style.color = obstacle === "suspected" ? "#d97706" : "";
      obstacleStatus.style.display = obstacle === "suspected" ? "" : "none";
    }
    aiLevel.textContent = valid ? ai.levelCm.toFixed(1) : "--";
    showFloodAlert(valid ? ai.levelCm : null);
    const method = ai && ai.method === "yolo" ? "YOLO Segmentation" : "OpenCV";
    aiStatus.textContent = fresh ? (method + " • " + (labels[ai.status] || "Chưa có dữ liệu AI")) : labels.offline;
    aiConfidence.textContent = valid && Number.isFinite(ai.confidence) ?
      Math.round(ai.confidence * 100) + "% (ước lượng)" : "--";
    aiUpdated.textContent = valid ? new Date(ai.at).toLocaleTimeString("vi-VN", {hour12:false}) : "--";
  }

  async function fetchTimed(url, timeout) {
    const controller = new AbortController();
    const watchdog = setTimeout(() => controller.abort(), timeout);
    try {
      return await fetch(url, {signal:controller.signal, cache:"no-store",
        headers:{"Cache-Control":"no-cache"}});
    } finally { clearTimeout(watchdog); }
  }

  function schedule(ms=POLL_MS) {
    if (timer !== null) clearTimeout(timer);
    if (!stopped) timer = setTimeout(update, ms);
  }

  async function showFrame(frameKey, frameAt) {
    const response = await fetchTimed(base + "/camera/latest.jpg?t=" + encodeURIComponent(frameKey), 7000);
    if (!response.ok) throw Error("JPEG HTTP " + response.status);
    const blob = await response.blob();
    if (!blob.size || !blob.type.toLowerCase().includes("jpeg")) throw Error("Invalid JPEG");
    const url = URL.createObjectURL(blob);
    try {
      const decoded = new Image();
      decoded.src = url;
      await decoded.decode();
      image.src = url;
      drawRuler();
      const previous = currentURL;
      currentURL = url;
      lastFrameKey = frameKey;
      lastFrameAt = frameAt;
      if (previous) URL.revokeObjectURL(previous);
      updated.textContent = "Cập nhật: " +
        new Date(frameAt).toLocaleTimeString("vi-VN", {hour12:false});
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  async function update() {
    if (working || stopped) return;
    if (document.hidden) { schedule(1500); return; }
    working = true;
    try {
      const res = await fetchTimed(base + "/camera/status?t=" + Date.now(), 5000);
      if (!res.ok) throw Error("Camera status HTTP " + res.status);
      const data = await res.json();
      const online = data.online === true && Number.isFinite(Number(data.lastFrameAt)) &&
        Date.now() - Number(data.lastFrameAt) < STALE_MS;
      const key = data.seq != null ? String(data.seq) + "-" + String(data.lastFrameAt) :
        String(data.lastFrameAt);
      if (online && (forceRefresh || key !== lastFrameKey || !currentURL)) {
        await showFrame(key, Number(data.lastFrameAt));
        forceRefresh = false;
      }
      cameraState(online && currentURL ? "live" : "offline");
      if (!online && !currentURL) placeholder.textContent = "Camera chưa truyền ảnh lên Backend";
      showAI(data.ai);
    } catch (err) {
      cameraState("retry");
      showAI({status:"offline"});
      if (!currentURL) placeholder.textContent = "Chưa nhận ảnh từ Backend, đang thử lại";
      console.warn("[FloodGuard camera] reconnect:", err);
    } finally {
      working = false;
      schedule();
    }
  }

  function resume() {
    // Browser BFCache restores the page without running scripts again.
    stopped = false;
    forceRefresh = true;
    if (!working) schedule(0);
  }

  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resume();
  });
  window.addEventListener("focus", () => { if (!document.hidden) resume(); });
  window.addEventListener("pagehide", () => {
    stopped = true;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    // Keep current image and blob URL for BFCache restores.
  });
  cameraState("offline");
  showAI(null);
  update();
})();