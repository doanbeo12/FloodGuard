"use strict";
// FloodGuard sensor-only, experimental DEMO forecast.
// 1 real minute = 1 simulated hour; forecast horizons 1/2/3h => 1/2/3 real minutes.
// No external weather API, tidal data or forecast services.
const SAMPLE_MAX = 540; // 90 min @ 10s
const MAX_AGE_MS = 30000;
const MIN_HISTORY_MS = 120000;
const SIM_HOURS_PER_REAL_MINUTE = 1;
const records = [];

const finite = x => typeof x==="number" && Number.isFinite(x);
const clamp = (x,min,max)=>Math.min(max,Math.max(min,x));
const round = (x,n=1)=>Math.round(x*10**n)/10**n;
function observe(d) {
  const now=Date.now();
  const p={
    at:now, seq:d.seq, temperatureC:finite(d.temperatureC)?d.temperatureC:null,
    humidityPct:finite(d.humidityPct)?d.humidityPct:null,
    pressureHpa:finite(d.pressureHpa)?d.pressureHpa:null,
    windRpm:finite(d.windRpm)?d.windRpm:null,
    dewSpreadC:finite(d.temperatureC)&&finite(d.humidityPct)&&d.humidityPct>0?
      d.temperatureC-dewpointC(d.temperatureC,d.humidityPct):null,
    rainTipsTotal:finite(d.rainTipsTotal)?d.rainTipsTotal:null,
    rainTipsInterval:finite(d.rainTipsInterval)?d.rainTipsInterval:null,
    raining:d.raining===true, rainPlateWet:d.rainPlateWet===true,
    aiLevelCm:d.aiValid===true && finite(d.aiLevelCm)?d.aiLevelCm:null,
    jsnLevelCm:finite(d.jsnLevelCm)?d.jsnLevelCm:null,
  };
  // Replace only actual telemetry; no synthetic timestamps or interpolation.
  records.push(p);
  while(records.length>SAMPLE_MAX || (records.length && now-records[0].at>90*60000))
    records.shift();
}
const mean=a=>a.reduce((sum,x)=>sum+x,0)/a.length;
function trend(key, windowMs=5*60000) {
  if(records.length<2)return null;
  const now=records[records.length-1].at;
  const valid=records.filter(r=>now-r.at<=windowMs && finite(r[key]));
  if(valid.length<2 || valid.at(-1).at-valid[0].at<MIN_HISTORY_MS)return null;
  // Slope per actual minute using two halves; robust against near-duplicate samples.
  const half=Math.floor(valid.length/2);
  const first=valid.slice(0,half), second=valid.slice(half);
  const a=mean(first.map(x=>x[key])), b=mean(second.map(x=>x[key]));
  const ta=mean(first.map(x=>x.at)),tb=mean(second.map(x=>x.at));
  if(tb-ta<30000)return null;
  return {perMinute:(b-a)/((tb-ta)/60000),spanMinutes:round((valid.at(-1).at-valid[0].at)/60000,2),first:a,last:b};
}
function dewpointC(t,rh) {
  if(!finite(t)||!finite(rh)||rh<=0||rh>100)return null;
  const a=17.62,b=243.12,g=Math.log(rh/100)+a*t/(b+t);
  return b*g/(a-g);
}
// Quy tắc chấm điểm 0-100 của đề tài nghiên cứu khoa học; đây KHÔNG phải xác suất mưa.
function scoreHumidity(rh, slope) {
  let s=0;
  if(rh>=90)s+=16; else if(rh>=85)s+=12; else if(rh>=78)s+=8; else if(rh>=70)s+=4;
  if(slope>=0.6)s+=14; else if(slope>=0.3)s+=10; else if(slope>=0.12)s+=6; else if(slope>0)s+=2;
  return clamp(s,0,30);
}
function scorePressure(slope) {
  const fall=-slope;
  return fall>=0.30?30:fall>=0.18?25:fall>=0.10?20:fall>=0.05?12:fall>0?5:0;
}
function scoreDewSpread(spread,slope) {
  let s=spread<=1?16:spread<=2?13:spread<=3?9:spread<=4.5?5:0;
  const closing=-slope;
  if(closing>=0.25)s+=9; else if(closing>=0.12)s+=6; else if(closing>0.03)s+=3;
  return clamp(s,0,25);
}
function scoreWind(rpm,slope,baseline) {
  if(!finite(rpm))return 0;
  // Experimental RPM bands: a sustained nonzero rotation must be reflected
  // in the score even when the rolling baseline adapts and slope becomes zero.
  // RPM is NOT calibrated wind speed (m/s); thresholds are for the demo only.
  let s=rpm>=150?6:rpm>=100?5:rpm>=50?3:rpm>=20?1:0;
  const ratio=finite(baseline)&&baseline>10?rpm/baseline:null;
  if(finite(ratio)){if(ratio>=2)s+=8;else if(ratio>=1.5)s+=6;else if(ratio>=1.2)s+=3;}
  if(finite(slope)){if(slope>=20)s+=7;else if(slope>=10)s+=5;else if(slope>=3)s+=2;}
  return clamp(s,0,15);
}
function riskLabel(score) {
  return score>=76?"VERY_HIGH":score>=56?"HIGH":score>=31?"MEDIUM":"LOW";
}
function onsetFromScore(score) {
  // Chỉ là khoảng cảnh báo theo quy ước demo, chưa kiểm định thời điểm mưa.
  return score>=76?1:score>=56?2:score>=40?3:null;
}
function forecast() {
  const now=Date.now();
  const last=records.at(-1);
  const fresh=!!last && now-last.at<=MAX_AGE_MS;
  const first=records[0];
  const historyMinutes=first?round((last.at-first.at)/60000,2):0;
  const base={experimental:true,source:"node1-sensors",
    timeScale:{realMinutesPerSimHour:1},
    horizons:[1,2,3],
    at:new Date(now).toISOString(),
    lastSensorAt:last?new Date(last.at).toISOString():null,
    historyMinutes, online:fresh,
    limitations:["Chỉ dự báo mô phỏng dựa trên cảm biến, không phải dự báo thời tiết/triều thực tế",
      "Chưa có Node triều; không dự báo biên độ hoặc đỉnh triều"]};
  if(!fresh)return {...base,ready:false,reason:"NODE_OFFLINE",rain:null,water:null,
    method:"SENSOR_TREND_RULE_V1"};
  const p=trend("pressureHpa"),h=trend("humidityPct");
  const waterTrend=trend("aiLevelCm",5*60000);
  const rh=last.humidityPct, temp=last.temperatureC, dp=dewpointC(temp,rh);
  const spread=dp===null?null:temp-dp;
  // Can score from the latest valid sensor readings immediately; trend signals are optional.
  const enough=finite(rh) && finite(temp) && finite(last.pressureHpa);
  // Chỉ dựa trên số đo trước và tại thời điểm hiện tại; không sử dụng dữ liệu tương lai.
  const rainNow=last.raining||last.rainPlateWet||(finite(last.rainTipsInterval)&&last.rainTipsInterval>0);
  const dewTrend=trend("dewSpreadC");
  const windTrend=trend("windRpm");
  const tempTrend=trend("temperatureC");
  const windValues=records.filter(r=>now-r.at<=5*60000&&finite(r.windRpm)).map(r=>r.windRpm);
  const windBaseline=windValues.length?mean(windValues.slice(0,Math.max(1,Math.floor(windValues.length/2)))):null;
  let score=null,components=null,signals=[];
  if(enough&&finite(spread)){
    components={
      humidity:scoreHumidity(rh,h?h.perMinute:0),
      pressure:scorePressure(p?p.perMinute:0),
      dew_spread:scoreDewSpread(spread,dewTrend?dewTrend.perMinute:0),
      wind:scoreWind(last.windRpm,windTrend?windTrend.perMinute:0,windBaseline),
      temperature_support:tempTrend&&tempTrend.perMinute<=-0.15?5:
        tempTrend&&tempTrend.perMinute<=-0.05?2:0
    };
    score=clamp(Object.values(components).reduce((a,b)=>a+b,0),0,100);
    if(rh>=85)signals.push("Độ ẩm cao");
    if(spread<=3)signals.push("Nhiệt độ gần điểm sương");
    if(p&&p.perMinute<=-0.05)signals.push("Áp suất giảm");
    if(h&&h.perMinute>=0.12)signals.push("Độ ẩm tăng");
    if(windTrend&&windTrend.perMinute>=3)signals.push("Gió tăng");
  }
  const onsetHours=score===null?null:onsetFromScore(score);
  const risk=score===null?"INSUFFICIENT_DATA":riskLabel(score);
  const rain={
    status:rainNow?"RAINING":risk,
    rainingNow:rainNow,
    score, scoreMax:100, riskScore:score, riskLabel:risk,
    scoreComponents:components,
    signals:rainNow?["Cảm biến đang ghi nhận mưa",...signals]:signals,
    pressureTrendHpaPerMin:p?round(p.perMinute,3):null,
    humidityTrendPctPerMin:h?round(h.perMinute,3):null,
    dewPointC:dp===null?null:round(dp),
    predictedRainStart:null,
    expectedOnset:rainNow?{minSimHours:0,maxSimHours:0,label:"NOW"}:
      onsetHours===null?null:{minSimHours:onsetHours===1?0:onsetHours-1,
        maxSimHours:onsetHours,label:"WITHIN_"+onsetHours+"H"},
    onsetNote:"Khoảng nguy cơ theo quy tắc cảm biến, không phải thời điểm mưa đã được kiểm định",
    byHorizon:base.horizons.map(hours=>{
      const mayRain=rainNow||(onsetHours!==null&&onsetHours<=hours);
      const valid=rainNow||score!==null;
      return {simHours:hours,realMinutes:hours,
        status:!valid?"INSUFFICIENT_DATA":mayRain?"RAIN":"NO_RAIN",
        risk:valid?mayRain:null,
        outlook:!valid?null:mayRain?"Mưa":"Không mưa"};
    })
  };
  // Short-term AI level tendency only. Long horizon extrapolation is intentionally
  // prohibited: extending 3-minute trends 24–64 simulated hours invents precision.
  const waterValue=last.aiLevelCm;
  const water={
    currentCm:finite(waterValue)?round(waterValue,2):null,
    status:!finite(waterValue)?"AI_UNAVAILABLE":waterTrend?
      waterTrend.perMinute>0.03?"RISING":waterTrend.perMinute< -0.03?"FALLING":"STABLE":"COLLECTING_HISTORY",
    trendCmPerRealMin:waterTrend?round(waterTrend.perMinute,3):null,
    predictions:base.horizons.map(hours=>({simHours:hours,realMinutes:hours,
      estimatedCm:null,status:"NOT_AVAILABLE",
      note:"Chưa có mô hình chu kỳ được kiểm định cho chân trời dài"}))
  };
  const nearTerm={simHours:3,realMinutes:3,rainRisk:rain.status,
    floodRisk:null,waterCm:finite(waterValue)?round(waterValue,2):null,
    waterTrend:water.status};
  return {...base,ready:enough&&score!==null,
    reason:enough&&score!==null?null:"INSUFFICIENT_SENSOR_HISTORY",
    method:"SENSOR_TREND_RULE_V1",rain,water,nearTerm,
    tide:{available:false,reason:"NO_TIDE_SENSOR"}};

}
module.exports={observe,forecast};
