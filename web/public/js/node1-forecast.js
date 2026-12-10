(() => {
  "use strict";
  const base=String(window.FLOODGUARD_API_BASE_URL||location.origin).replace(/\/$/,"");
  const set=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value;};
  let busy=false,timer=null,stopped=false;
  function schedule(ms=3000){if(timer!==null)clearTimeout(timer);if(!stopped)timer=setTimeout(refresh,ms);}
  function rainDecision(d,hours){
    if(d.online!==true)return null;
    if(d.rain?.rainingNow===true)return "Mưa";
    if(d.ready!==true)return null;
    const item=d.rain?.byHorizon?.find(x=>x.simHours===hours);
    return typeof item?.risk==="boolean"?(item.risk?"Mưa":"Không mưa"):null;
  }
  const scoreFields=[
    ["rainScoreHumidity","humidity",30],
    ["rainScorePressure","pressure",30],
    ["rainScoreDew","dew_spread",25],
    ["rainScoreWind","wind",15],
    ["rainScoreTemp","temperature_support",5]
  ];
  function showScore(d,reason){
    const valid=d?.online===true&&d?.ready===true&&
      Number.isFinite(d.rain?.score)&&d.rain?.scoreComponents;
    const score=valid?Math.max(0,Math.min(100,d.rain.score)):null;
    const names={LOW:"Thấp",MEDIUM:"Trung bình",HIGH:"Cao",VERY_HIGH:"Rất cao"};
    set("rainScoreValue",score===null?"--":String(Math.round(score)));
    set("rainScoreStatus",reason||(score===null?"Không khả dụng":
      d.rain.rainingNow===true?"Đang mưa":names[d.rain.riskLabel]||"Đã đánh giá"));
    const bar=document.getElementById("rainScoreBar");
    if(bar)bar.style.width=(score===null?0:score)+"%";
    for(const [id,key,max] of scoreFields){
      const v=valid?d.rain.scoreComponents[key]:null;
      set(id,Number.isFinite(v)?Math.round(v)+" / "+max:"--");
    }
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
      set("forecastState",live?"Quy tắc cảm biến":"Ngoại tuyến");
      showScore(d,live?null:"Ngoại tuyến");
      for(const hours of [1,2,3]){
        const result=rainDecision(d,hours);
        set("forecast"+hours,result??"--");
        set("forecastIcon"+hours,result===null?"☁️":result==="Mưa"?"🌧️":"☀️");
      }
    }catch(err){
      set("forecastState","Lỗi kết nối");
      showScore(null,"Lỗi kết nối");
      for(const id of ["forecast1","forecast2","forecast3"])set(id,"--");
      for(const hours of [1,2,3])set("forecastIcon"+hours,"☁️");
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