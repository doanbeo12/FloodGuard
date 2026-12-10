"use strict";
// FloodGuard independent HTTP camera transport, fallback for unstable WebSockets.
// Each process retains only the latest JPEG and AI metadata. Never store disks/DB.
const crypto = require("crypto");
const express = require("express");
const MAX_FRAME_BYTES = 180 * 1024;
const STALE_MS = 15000;
let jpeg = null;
let jpegAt = 0;
let ai = null;
let aiAt = 0;
let accepted = 0;
let calibration = null, calibrationVersion = 0;
const calibrationKey = process.env.CAMERA_CALIBRATION_KEY || "";

// The flood warning uses only observed AI water levels and their recent rise rate.
// Keep samples in memory; never turn a measured level into a future forecast.
const AI_RATE_WINDOW_MS = 60000;
const AI_RATE_MIN_SPAN_MS = 20000;
const AI_RATE_MAX_POINTS = 150;
let aiLevelHistory = [];

function median(values) {
  const sorted = values.slice().sort((a,b)=>a-b);
  const n = sorted.length;
  return n % 2 ? sorted[(n-1)/2] : (sorted[n/2-1]+sorted[n/2])/2;
}

function currentRiseRate(now) {
  const points = aiLevelHistory.filter(p=>now-p.at<=AI_RATE_WINDOW_MS);
  if (points.length<4 || points[points.length-1].at-points[0].at<AI_RATE_MIN_SPAN_MS) return null;
  const first=points.slice(0,Math.min(3,Math.floor(points.length/2)));
  const last=points.slice(-Math.min(3,Math.floor(points.length/2)));
  const t0=median(first.map(p=>p.at)), t1=median(last.map(p=>p.at));
  if (t1-t0<10000) return null;
  const delta=median(last.map(p=>p.levelCm))-median(first.map(p=>p.levelCm));
  const rate=delta/((t1-t0)/60000);
  if (!Number.isFinite(rate)) return null;
  return Math.abs(rate)<0.2 ? 0 : Math.round(rate*100)/100;
}

function rememberLevel(levelCm,method,now) {
  const last=aiLevelHistory[aiLevelHistory.length-1];
  if (last && (now-last.at>20000 || last.method!==method)) aiLevelHistory=[];
  aiLevelHistory.push({levelCm,method,at:now});
  aiLevelHistory=aiLevelHistory.filter(p=>now-p.at<=AI_RATE_WINDOW_MS).slice(-AI_RATE_MAX_POINTS);
}
function keyMatches(expected, supplied) {
  const a=Buffer.from(expected),b=Buffer.from(supplied || "");
  return !!expected && a.length===b.length && crypto.timingSafeEqual(a,b);
}
function validCalibration(value) {
  if (!value || !value.roi || !Array.isArray(value.anchors) || value.anchors.length !== 3) return false;
  const r=value.roi, numbers=[r.x1,r.x2,r.y1,r.y2];
  if (!numbers.every(n=>typeof n==="number"&&Number.isFinite(n))) return false;
  if (!(0<=r.x1&&r.x1<r.x2&&r.x2<=1&&0<=r.y1&&r.y1<r.y2&&r.y2<=1)) return false;
  if (r.x2-r.x1<0.02||r.y2-r.y1<0.05) return false;
  if (value.anchors.map(a=>a.cm).join(",")!=="0,5,10")return false;
  const ys=value.anchors.map(a=>a.y);
  if (ys.some(y=>y!==null && (typeof y!=="number"||!Number.isFinite(y)||y<0||y>1)))return false;
  return ys.every(y=>y===null)||(ys.every(y=>y!==null)&&ys[2]<ys[1]&&ys[1]<ys[0]);
}


function hasCalibratedMarkers(geometry) {
  return validCalibration(geometry) &&
    geometry.anchors.every(a => typeof a.y === "number" && Number.isFinite(a.y));
}

function authorized(req) {
  const expectedKey = process.env.CAMERA_STREAM_KEY || "";
  const supplied = req.get("x-camera-key") || "";
  const a = Buffer.from(expectedKey);
  const b = Buffer.from(supplied);
  return !!expectedKey && a.length === b.length && crypto.timingSafeEqual(a,b);
}

function attachCameraHttp(app) {
  app.get("/camera/calibration",(req,res)=>{
    res.set("Cache-Control","no-store").json({available:!!calibration,version:calibrationVersion,geometry:calibration});
  });
  app.post("/camera/calibration",express.json({limit:"4kb"}),(req,res)=>{
    if (!keyMatches(calibrationKey,req.get("x-calibration-key")))return res.sendStatus(401);
    if (!calibration)return res.status(409).json({error:"relay_not_registered"});
    const candidate=req.body;
    if (!validCalibration(candidate))return res.status(400).json({error:"invalid_geometry"});
    const old=calibration.roi,next=candidate.roi;
    const previousAnchors=calibration.anchors;
    const eps=0.0002;
    // Allow horizontal translation and vertical affine scale+translation.
    // The three measured 0/5/10 cm markers must retain their relative spacing.
    if (Math.abs((next.x2-next.x1)-(old.x2-old.x1))>eps ||
        Math.abs((next.x1-old.x1)-(next.x2-old.x2))>eps)
      return res.status(400).json({error:"width_must_remain_fixed"});
    const oldHeight=old.y2-old.y1, newHeight=next.y2-next.y1;
    const scale=newHeight/oldHeight;
    if (!(scale>0) || !Number.isFinite(scale))
      return res.status(400).json({error:"invalid_scale"});
    if (candidate.anchors.some((a,i)=>{
      const before=previousAnchors[i];
      if (a.cm!==before.cm)return true;
      if (before.y===null)return a.y!==null;
      if (a.y===null)return true;
      const transformed=next.y1+(before.y-old.y1)*scale;
      return Math.abs(a.y-transformed)>eps;
    }))return res.status(400).json({error:"markers_must_follow_ruler"});
    calibration={roi:next,anchors:candidate.anchors};
    aiLevelHistory=[]; // ROI changes can otherwise look like a sudden water rise.
    calibrationVersion++;
    res.set("Cache-Control","no-store").json({ok:true,version:calibrationVersion});
  });
  app.get("/camera/calibration/relay",(req,res)=>{
    if (!authorized(req))return res.sendStatus(401);
    res.set("Cache-Control","no-store").json({version:calibrationVersion,geometry:calibration});
  });
  app.post("/camera/calibration/relay",express.json({limit:"4kb"}),(req,res)=>{
    if (!authorized(req))return res.sendStatus(401);
    if (!validCalibration(req.body))return res.status(400).json({error:"invalid_geometry"});
    // A previously registered, uncalibrated default must never replace
    // the real 0/5/10 cm calibration on the local camera computer.
    // Promote the local calibrated geometry only while the server is uncalibrated.
    if (!calibration || (!hasCalibratedMarkers(calibration) && hasCalibratedMarkers(req.body))) {
      calibration={roi:req.body.roi,anchors:req.body.anchors};
      aiLevelHistory=[];
      calibrationVersion++;
    }
    res.set("Cache-Control","no-store").json({ok:true,version:calibrationVersion,geometry:calibration});
  });

  app.post("/camera/frame", express.raw({type:["image/jpeg", "application/octet-stream"],limit:"180kb"}), (req,res) => {
    if (!authorized(req)) return res.sendStatus(401);
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length < 4 || data.length > MAX_FRAME_BYTES ||
        data[0] !== 255 || data[1] !== 216 ||
        data[data.length-2] !== 255 || data[data.length-1] !== 217) {
      return res.status(400).json({ok:false,error:"invalid_jpeg"});
    }
    jpeg = Buffer.from(data);
    jpegAt = Date.now();
    accepted++;
    res.set("Cache-Control","no-store").json({ok:true,seq:accepted});
  });
  app.post("/camera/ai", express.json({limit:"2kb"}), (req,res) => {
    if (!authorized(req)) return res.sendStatus(401);
    const v = req.body || {};
    const allowed = new Set(["ok","uncalibrated","not_detected","out_of_range","low_confidence","error"]);
    if (!allowed.has(v.status)) return res.sendStatus(400);
    const valid = v.status === "ok" && Number.isFinite(v.levelCm) &&
       v.levelCm >= 0 && v.levelCm <= 10 && Number.isFinite(v.confidence) &&
       v.confidence >= 0 && v.confidence <= 1;
    ai = {type:"ai",status:valid?"ok":v.status==="ok"?"error":v.status,
          method:v.method==="yolo"?"yolo":"opencv",
          obstacle:v.method==="yolo"&&["clear","suspected","calibrating","unknown"].includes(v.obstacle)?v.obstacle:"unknown",
          levelCm:valid?Math.round(v.levelCm*100)/100:null,
          confidence:valid?Math.round(v.confidence*100)/100:null,
          at:Date.now()};
    aiAt=ai.at;
    if (valid && ai.obstacle!=="suspected") rememberLevel(ai.levelCm,ai.method,ai.at);
    res.set("Cache-Control","no-store").json({ok:true});
  });
  app.get("/camera/latest.jpg",(req,res)=>{
    res.set({"Cache-Control":"no-store, no-cache, must-revalidate",
             "Pragma":"no-cache","Access-Control-Allow-Origin":"*"});
    if (!jpeg || Date.now()-jpegAt>STALE_MS) return res.sendStatus(503);
    res.type("jpeg").send(jpeg);
  });
  app.get("/camera/status",(req,res)=>{
    const now=Date.now(),online=!!jpeg&&now-jpegAt<=STALE_MS;
    res.set({"Cache-Control":"no-store","Access-Control-Allow-Origin":"*"})
       .json({online,lastFrameAt:jpegAt||null,ageMs:jpegAt?now-jpegAt:null,
         transport:"http",seq:accepted,
         ai:ai&&now-aiAt<=STALE_MS
           ? {...ai,rateCmMin:ai.status==="ok"&&ai.obstacle!=="suspected"?currentRiseRate(now):null,
              rateWindowSeconds:AI_RATE_WINDOW_MS/1000}
           : {type:"ai",status:"offline",levelCm:null,rateCmMin:null}});
  });
}
module.exports={attachCameraHttp};
