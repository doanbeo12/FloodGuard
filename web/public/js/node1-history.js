(() => {
  "use strict";
  let base=String(window.FLOODGUARD_API_BASE_URL||location.origin);
  if(base.endsWith("/"))base=base.slice(0,-1);
  const rows=document.getElementById("nodeHistoryRows");
  const status=document.getElementById("nodeHistoryStatus");
  const button=document.getElementById("nodeHistoryRefresh");
  if(!rows||!status)return;
  let busy=false,stopped=false,loaded=false;
  const format=(value,decimals=1,unit="")=>
    typeof value==="number"&&Number.isFinite(value)?
      value.toLocaleString("vi-VN",{minimumFractionDigits:decimals,maximumFractionDigits:decimals})+unit:"--";
  const dateText=value=>{
    const d=new Date(value);
    return Number.isFinite(d.getTime())?
      d.toLocaleString("vi-VN",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}):"--";
  };
  function placeholder(message){
    const tr=document.createElement("tr"),td=document.createElement("td");
    td.colSpan=9;td.className="node-history-empty";td.textContent=message;
    tr.appendChild(td);rows.replaceChildren(tr);
  }
  function render(items){
    if(!items.length){placeholder("Chưa có bản ghi được lưu");return;}
    const fragment=document.createDocumentFragment();
    for(const item of items){
      const tr=document.createElement("tr");
      const values=[
        dateText(item.at),
        item.raining===true?"Mưa":"Không mưa",
        format(item.rainMechanicalTipsInterval,0),
        format(item.temperatureC,1," °C"),
        format(item.humidityPct,1," %"),
        format(item.pressureHpa,1," hPa"),
        format(item.windRpm,0," RPM"),
        format(item.jsnLevelCm,1," cm"),
        format(item.cameraLevelCm,1," cm")
      ];
      for(const value of values){const td=document.createElement("td");td.textContent=value;tr.appendChild(td);}
      fragment.appendChild(tr);
    }
    rows.replaceChildren(fragment);
  }
  async function refresh(){
    if(busy||stopped||document.hidden)return;
    busy=true;
    if(button)button.disabled=true;
    const controller=new AbortController(),watch=setTimeout(()=>controller.abort(),8000);
    try{
      const res=await fetch(base+"/api/node1/history?limit=20&t="+Date.now(),{
        cache:"no-store",signal:controller.signal
      });
      if(!res.ok)throw Error("HTTP "+res.status);
      const data=await res.json();
      if(data.available===false){
        placeholder("Chưa bật lưu dữ liệu lịch sử trên máy chủ");
        status.textContent="Chưa có dữ liệu lưu";
      }else{
        const items=Array.isArray(data.items)?data.items:[];
        render(items);
        status.textContent=items.length+" bản ghi gần nhất";
      }
      loaded=true;
    }catch(err){
      status.textContent="Không tải được lịch sử";
      if(!loaded)placeholder("Không tải được dữ liệu, hãy thử làm mới");
      console.warn("[FloodGuard history]",err.message||err);
    }finally{clearTimeout(watch);busy=false;if(button)button.disabled=false;}
  }
  if(button)button.addEventListener("click",refresh);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
  window.addEventListener("pageshow",()=>{stopped=false;refresh();});
  window.addEventListener("pagehide",()=>{stopped=true;});
  refresh();
  setInterval(refresh,15000);
})();