(() => {
  "use strict";
  const base=String(window.FLOODGUARD_API_BASE_URL||location.origin).replace(/\/$/,"");
  const set=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value;};
  let busy=false,timer=null,stopped=false;
  function schedule(ms=3000){if(timer!==null)clearTimeout(timer);if(!stopped)timer=setTimeout(refresh,ms);}
  function rainDecision(d,hours){
    if(d.rain?.rainingNow===true)return "Đang mưa";
    if(d.ready!==true || d.method!=="SENSOR_TREND_RULE_V1")return null;
    const item=d.rain?.byHorizon?.find(x=>x.simHours===hours);
    if(!item || typeof item.risk!=="boolean")return null;
    return item.risk?"Có nguy cơ mưa":"Ít dấu hiệu mưa";
  }
  async function refresh(){
    if(busy||stopped)return;
    if(document.hidden){schedule();return;}
    busy=true;
    const controller=new AbortController();
    const watchdog=setTimeout(()=>controller.abort(),6500);
    try{
      const res=await fetch(base+"/api/node1/forecast?t="+Date.now(),{signal:controller.signal,cache:"no-store"});
      if(!res.ok)throw Error("HTTP "+res.status);
      const d=await res.json();
      const live=d.online===true;
      const ready=d.ready===true&&d.method==="SENSOR_TREND_RULE_V1";
      const waiting=live&&!ready&&d.rain?.rainingNow!==true;
      const rain3=live?rainDecision(d,3):null;
      set("forecastState",!live?"Ngoại tuyến":waiting?"Chưa đủ dữ liệu":"Quy tắc cảm biến");
      set("forecastRain3h",rain3===null?(waiting?"Đang thu thập dữ liệu":"--"):rain3);
      for(const hours of [1,2,3]){
        const result=live?rainDecision(d,hours):null;
        set("forecast"+hours,result===null?(waiting?"Chờ dữ liệu":"--"):result);
        set("forecastIcon"+hours,result===null?"☁️":result==="Đang mưa"?"🌧️":result==="Có nguy cơ mưa"?"🌦️":"☀️");
      }
    }catch(err){
      set("forecastState","Lỗi kết nối");
      for(const id of ["forecastRain3h","forecast1","forecast2","forecast3"])set(id,"--");
      console.warn("[FloodGuard forecast]",err.message||err);
    }finally{clearTimeout(watchdog);busy=false;schedule();}
  }
  const resume=()=>{stopped=false;if(!busy)schedule(0);};
  window.addEventListener("pageshow",resume);
  window.addEventListener("focus",()=>{if(!document.hidden)resume();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)resume();});
  window.addEventListener("pagehide",()=>{stopped=true;if(timer!==null)clearTimeout(timer);timer=null;});
  refresh();
})();