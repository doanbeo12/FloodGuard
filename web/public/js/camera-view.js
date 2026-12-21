(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const image = el("cameraLiveImage"), placeholder = el("cameraOfflineText");
  const badge = el("cameraLiveBadge"), updated = el("cameraLastFrame");
  const aiLevel = el("cameraAiLevel"), aiStatus = el("cameraAiStatus");
  const aiUpdated = el("cameraAiUpdated");
  const obstacleStatus = el("cameraObstacleStatus");
  if (!image || !placeholder || !badge || !updated) return;

  const base = String(window.FLOODGUARD_API_BASE_URL || location.origin).replace(/\/$/, "");
  const POLL_MS = 1000;
  const STALE_MS = 15000; // Mirrors backend/camera-http.js
  const labels = {
    ok: "Đã cập nhật",
    uncalibrated: "Chưa hiệu chuẩn",
    not_detected: "Không thấy ranh giới nước",
    out_of_range: "Ngoài phạm vi 0–10 cm",
    low_confidence: "Chưa xác định được mực nước",
    offline: "Camera ngoại tuyến",
    error: "Lỗi đo mực nước"
  };
  let currentURL = null, lastFrameKey = null, lastFrameAt = 0;
  let working = false, timer = null, stopped = false, forceRefresh = true;
  let rainFlowMlS = null, rainIntensity = null, latestCameraLevel = null, latestCameraRate = null;
  let rainTimer = null, rainWorking = false;
  const RAIN_POLL_MS = 2500;
  const numberOk = n => typeof n === "number" && Number.isFinite(n);


  // Drag the existing AI ROI, or resize vertically with affine marker scaling.
  const overlay=el("rulerOverlay"), marks=el("rulerMarks"), frame=el("cameraLiveImage")?.parentElement;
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
    if(overlay.hidden){if(marks)marks.hidden=true;return;}
    const r=geometry.roi;
    Object.assign(overlay.style,{
      left:(b.left+r.x1*b.width)+"px",
      top:(b.top+r.y1*b.height)+"px",
      width:((r.x2-r.x1)*b.width)+"px",
      height:((r.y2-r.y1)*b.height)+"px"
    });
    if(marks){
      marks.hidden=false;
      marks.replaceChildren();
      for(const anchor of geometry.anchors){
        if(typeof anchor.y!=="number")continue;
        const line=document.createElement("div");
        line.className="ruler-marker";
        line.style.left=(b.left+r.x1*b.width)+"px";
        line.style.top=(b.top+anchor.y*b.height)+"px";
        line.style.width=((r.x2-r.x1)*b.width)+"px";
        line.textContent=anchor.cm+" cm";
        marks.append(line);
      }
    }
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
      message.textContent="Kéo giữa để di chuyển; kéo mép trên/dưới để chỉnh chiều cao";
      drawRuler();
    });
    cancel.addEventListener("click",()=>{
      geometry=original;editing=false;edit.hidden=false;save.hidden=true;cancel.hidden=true;
      message.textContent="";drawRuler();
    });
    function transformVertical(source, y1, y2){
      const old=source.rect, ratio=(y2-y1)/(old.y2-old.y1);
      return {
        roi:{x1:old.x1,x2:old.x2,y1,y2},
        anchors:source.anchors.map(a=>({...a,y:a.y===null?null:y1+(a.y-old.y1)*ratio}))
      };
    }
    function validGeometry(g){
      const r=g.roi, ys=g.anchors.map(a=>a.y).filter(y=>typeof y==="number");
      return r.y1>=0&&r.y2<=1&&r.y2-r.y1>=0.05 &&
        ys.every(y=>y>=0&&y<=1) &&
        (ys.length!==3 || (g.anchors[2].y<g.anchors[1].y&&g.anchors[1].y<g.anchors[0].y));
    }
    function clampResize(source, proposedY1, proposedY2){
      // Restrict motion to the nearest valid point, including anchors outside ROI.
      const r=source.rect;
      let lo=0,hi=1, result=transformVertical(source,r.y1,r.y2);
      for(let i=0;i<24;i++){
        const t=(lo+hi)/2;
        const candidate=transformVertical(source,r.y1+(proposedY1-r.y1)*t,
          r.y2+(proposedY2-r.y2)*t);
        if(validGeometry(candidate)){result=candidate;lo=t;}else hi=t;
      }
      return result;
    }
    overlay.addEventListener("pointerdown",e=>{
      if(!editing||!geometry)return;
      const box=imageBox();if(!box)return;
      e.preventDefault();overlay.setPointerCapture(e.pointerId);
      const handle=e.target.closest("[data-resize]");
      dragging={mode:handle?.dataset.resize||"move",
        x:e.clientX,y:e.clientY,rect:clone(geometry.roi),
        anchors:clone(geometry.anchors),box};
    });
    overlay.addEventListener("pointermove",e=>{
      if(!dragging)return;
      const source=dragging,{rect:r,box:b,anchors}=source;
      const dx=(e.clientX-source.x)/b.width,dy=(e.clientY-source.y)/b.height;
      if(source.mode!=="move"){
        const proposedY1=source.mode==="top"?Math.min(r.y2-0.05,r.y1+dy):r.y1;
        const proposedY2=source.mode==="bottom"?Math.max(r.y1+0.05,r.y2+dy):r.y2;
        const transformed=clampResize(source,proposedY1,proposedY2);
        geometry.roi=transformed.roi;
        geometry.anchors=transformed.anchors;
      }else{
        const values=anchors.map(a=>a.y).filter(y=>typeof y==="number");
        const lower=Math.min(r.y1,...values),upper=Math.max(r.y2,...values);
        const tx=Math.max(-r.x1,Math.min(1-r.x2,dx));
        const ty=Math.max(-lower,Math.min(1-upper,dy));
        geometry.roi={x1:r.x1+tx,x2:r.x2+tx,y1:r.y1+ty,y2:r.y2+ty};
        geometry.anchors=anchors.map(a=>({...a,y:a.y===null?null:a.y+ty}));
      }
      drawRuler();
    });
    const release=()=>{dragging=null;};
    overlay.addEventListener("pointerup",release);
    overlay.addEventListener("pointercancel",release);
    save.addEventListener("click",async()=>{
      if(!geometry)return;
      const key=window.prompt("Nhập khóa hiệu chuẩn camera:");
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

  // Single flood warning combining tipping-bucket rain flow with measured camera rise.
  // The bucket measures volume through the gauge, not drain flow or rainfall mm/h.
  // ETA is linear to the next report threshold (3/5/7 cm) if rise >= 1 cm/min.
  function showFloodAlert(level, rateCmMin) {
    latestCameraLevel=level;
    latestCameraRate=rateCmMin;
    const card=el("floodAlertCard"), text=el("floodAlertText");
    if (!card || !text) return;
    const levelOut=el("floodAlertLevel"), rateOut=el("floodAlertRate");
    const flowOut=el("floodAlertRainFlow");
    const valid=numberOk(level) && level>=0;
    const rateValid=numberOk(rateCmMin);
    if(levelOut)levelOut.textContent=valid?level.toFixed(1)+" cm":"--";
    if(rateOut)rateOut.textContent=valid&&rateValid
      ?(rateCmMin>0?"+":"")+rateCmMin.toFixed(2)+" cm/phút"
      :"Đang tính...";
    if(flowOut)flowOut.textContent=rainFlowMlS===null
      ?"--":rainFlowMlS.toFixed(2)+" mL/s";

    const nextThreshold=valid && level<3 ? {cm:3,label:"ngập"}
      :valid && level<=5 ? {cm:5,label:"ngập cao"}
      :valid && level<=7 ? {cm:7,label:"ngập nghiêm trọng"}
      :null;
    const risingFast=rateValid && rateCmMin>=1;
    const risingVeryFast=rateValid && rateCmMin>=5;
    const etaText=nextThreshold && risingFast
      ? (() => {
          const seconds=Math.max(1,Math.ceil((nextThreshold.cm-level)/rateCmMin*60));
          if(seconds<60)return seconds+" giây";
          const minutes=Math.floor(seconds/60),remainder=seconds%60;
          return minutes+" phút"+(remainder?" "+remainder+" giây":"");
        })()
      : null;
    // Demo early warning: >10 mL/s through the gauge is a risk signal,
    // not proof of actual inundation. Keep measured flood severity and ETA.
    const highRainFlow=numberOk(rainFlowMlS) && rainFlowMlS>10;
    const raining=rainIntensity!==null;
    const prefix=highRainFlow?"Mưa to, ":raining?rainIntensity+", ":"";
    const status=valid && level>7 ? ["Ngập nghiêm trọng","critical"]
      :valid && risingVeryFast && etaText
        ? [prefix+"nước dâng rất nhanh - "+nextThreshold.label+" sau "+etaText,"critical"]
      :valid && risingFast && etaText
        ? [prefix+"nước dâng nhanh - "+nextThreshold.label+" sau "+etaText,"high"]
      :valid && level>5 ? ["Ngập cao","high"]
      :valid && level>=3 ? ["Đang ngập","flooding"]
      :highRainFlow ? ["Mưa to, cảnh báo ngập lụt","high"]
      :!valid ? [raining?rainIntensity+", đang cập nhật":"Đang cập nhật","unknown"]
      :!rateValid ? [raining?rainIntensity+", chưa ngập":"Không ngập","safe"]
      :raining && rateCmMin>0 ? [rainIntensity+", nước dâng chậm","safe"]
      :raining ? [rainIntensity+", nước chưa dâng","safe"]
      :rateCmMin>0 ? ["Nước dâng chậm","safe"]
      :["Không ngập","safe"];
    text.textContent=status[0].replace(/^nước/,"Nước");
    card.className="card flood-alert flood-alert--"+status[1];
  }

  async function refreshRainFlow() {
    if(rainWorking || stopped)return;
    if(document.hidden) {
      rainTimer=setTimeout(refreshRainFlow,RAIN_POLL_MS);
      return;
    }
    rainWorking=true;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),6000);
    try {
      const response=await fetch(base+"/api/node1/status?t="+Date.now(),
        {cache:"no-store",signal:controller.signal});
      if(!response.ok)throw Error("Node 1 HTTP "+response.status);
      const data=await response.json();
      const node=data.online===true ? data.node : null;
      const pulses=node?.rainTipsInterval, seconds=node?.rainIntervalSeconds;
      rainFlowMlS=numberOk(node?.rainFlowMlS) && node.rainFlowMlS>=0
        ? node.rainFlowMlS : null;
      // Keep the demo bands in equivalent raw pulses per 10 seconds,
      // normalized to the actual interval even after delayed MQTT packets.
      const pulsesPer10s=numberOk(pulses) && pulses>=0 &&
        numberOk(seconds) && seconds>0 ? pulses*10/seconds : null;
      rainIntensity=rainFlowMlS===null || pulsesPer10s===null || pulsesPer10s===0 ? null
        :pulsesPer10s<=2 ? "Mưa nhỏ"
        :pulsesPer10s<=5 ? "Mưa vừa"
        :"Mưa to";
    } catch (_) {
      rainFlowMlS=null;
      rainIntensity=null;
    } finally {
      clearTimeout(timeout);
      rainWorking=false;
      showFloodAlert(latestCameraLevel,latestCameraRate);
      if(!stopped)rainTimer=setTimeout(refreshRainFlow,RAIN_POLL_MS);
    }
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
    // A suspected obstruction is not reliable evidence of flooding.
    showFloodAlert(valid && ai.obstacle!=="suspected" ? ai.levelCm : null,
      valid && ai.obstacle!=="suspected" && typeof ai.rateCmMin==="number" ? ai.rateCmMin : null);
    aiStatus.textContent = fresh ? (labels[ai.status] || "Chưa có dữ liệu") : labels.offline;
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
    if (!rainWorking) { if(rainTimer!==null)clearTimeout(rainTimer); refreshRainFlow(); }
  }

  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resume();
  });
  window.addEventListener("focus", () => { if (!document.hidden) resume(); });
  window.addEventListener("pagehide", () => {
    stopped = true;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (rainTimer !== null) { clearTimeout(rainTimer); rainTimer = null; }
    // Keep current image and blob URL for BFCache restores.
  });
  cameraState("offline");
  showAI(null);
  refreshRainFlow();
  update();
})();