"use strict";
// Chạy bằng: node backend/test-sensor-rules.js
const assert=require("node:assert/strict");
const predictor=require("./node1-forecast");
const realNow=Date.now;
let clock=1700000000000;
Date.now=()=>clock;
let seq=0;
function send({temp=30,rh=40,pressure=1013,wind=0,rain=false,tips=0}={}){
  predictor.observe({seq:++seq,temperatureC:temp,humidityPct:rh,
    pressureHpa:pressure,windRpm:wind,raining:rain,rainPlateWet:rain,
    rainTipsInterval:tips,aiValid:false,jsnLevelCm:0});
}
try{
  send();
  assert.equal(predictor.forecast().ready,true,"Current sensor readings should be sufficient for a baseline binary result");
  assert.equal(predictor.forecast().rain.byHorizon[0].outlook,"Không mưa");
  for(let i=1;i<=20;i++){clock+=10000;send();}
  const dry=predictor.forecast();
  assert.equal(dry.method,"SENSOR_TREND_RULE_V1");
  assert.equal(dry.ready,true);
  assert.equal(dry.rain.riskScore,0);
  assert.equal(dry.rain.byHorizon[2].risk,false);
  assert.equal(dry.model,undefined,"Random Forest output must be removed");
  // Sustained 118 RPM should not fall to zero when the baseline catches up.
  for(let i=0;i<36;i++){clock+=10000;send({wind:118});}
  const steadyWind=predictor.forecast();
  assert.equal(steadyWind.rain.scoreComponents.wind,5,
    "Steady 118 RPM must contribute 5/15 points without a rising trend");
  assert.equal(steadyWind.rain.riskScore,5,
    "Dry conditions with sustained wind must reflect wind contribution");
  clock+=10*60000;
  for(let i=0;i<=20;i++){
    const m=i/6;
    send({temp:26-m*0.6,rh:82+m*3.3,pressure:1012-m*0.45,wind:30+m*35});
    if(i<20)clock+=10000;
  }
  const high=predictor.forecast();
  assert.equal(high.ready,true);
  assert.ok(high.rain.riskScore>=76,"Strong environment trend should raise risk");
  assert.equal(high.rain.byHorizon[0].risk,true);
  assert.equal(high.rain.byHorizon[0].outlook,"Mưa");
  assert.ok(high.rain.riskScore<=100);
  clock+=10000;send({temp:24,rh:94,pressure:1010,wind:130,rain:true,tips:1});
  assert.equal(predictor.forecast().rain.rainingNow,true);
  clock+=31000;
  assert.equal(predictor.forecast().online,false,"Stale sensor must be offline");
  assert.equal(predictor.forecast().rain,null,"Offline must not imply no rain");
  console.log("PASS: initial baseline, dry, steady 118 RPM, high-risk, active rain, offline");
}finally{Date.now=realNow;}
