"use strict";

// TN-02: 312 accepted Reed pulses / 156 mechanical tips; 4500 mL / 156 tips.
// Keep the transmitted/raw counters in pulses; expose mechanical tips separately.
const PULSES_PER_TIP = 2;
const ML_PER_TIP = 4500 / 156;
const validCounter = n => Number.isSafeInteger(n) && n >= 0;
const validUptime = n => validCounter(n) && n <= 0xffffffff;

function rainMetrics(current, previous) {
  const total = current.rainTipsTotal;
  const tips = validCounter(total) ? Math.floor(total / PULSES_PER_TIP) : null;
  const result = {
    rainTipsInterval: null, rainMechanicalTipsTotal: tips,
    rainMechanicalTipsInterval: null, rainIntervalSeconds: null,
    rainFlowMlS: null
  };
  // A new boot/collector session, a counter reset or a repeated/out-of-order
  // message cannot establish a measured interval. The next fresh sample can.
  if (!previous || tips === null || !validCounter(previous.rainTipsTotal) ||
      !validCounter(current.seq) || !validCounter(previous.seq) ||
      current.seq <= previous.seq ||
      !validUptime(current.uptimeMs) || !validUptime(previous.uptimeMs) ||
      current.uptimeMs <= previous.uptimeMs ||
      total < previous.rainTipsTotal) return result;
  const seconds = (current.uptimeMs - previous.uptimeMs) / 1000;
  const mechanicalTips = tips - Math.floor(previous.rainTipsTotal / PULSES_PER_TIP);
  return {
    rainTipsInterval: total - previous.rainTipsTotal,
    rainMechanicalTipsTotal: tips,
    rainMechanicalTipsInterval: mechanicalTips,
    rainIntervalSeconds: seconds,
    rainFlowMlS: mechanicalTips * ML_PER_TIP / seconds
  };
}

module.exports = { rainMetrics, PULSES_PER_TIP, ML_PER_TIP };
