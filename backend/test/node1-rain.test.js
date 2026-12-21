"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { rainMetrics, ML_PER_TIP } = require("../node1-rain");
const sample = (seq, uptimeMs, rainTipsTotal, rainTipsInterval = 1) =>
  ({ seq, uptimeMs, rainTipsTotal, rainTipsInterval });

test("continuous Reed pulses are counted over the full interval, not last second", () => {
  const before = sample(1, 10000, 2);
  const after = sample(2, 20000, 14);
  const r = rainMetrics(after, before);
  assert.equal(r.rainTipsInterval, 12);
  assert.equal(r.rainMechanicalTipsInterval, 6);
  assert.equal(r.rainMechanicalTipsTotal, 7);
  assert.equal(r.rainIntervalSeconds, 10);
  assert.equal(r.rainFlowMlS, 6 * ML_PER_TIP / 10);
});
test("an odd pulse is carried across packet boundaries, never rounded twice", () => {
  const first = sample(1, 10000, 0);
  const second = sample(2, 20000, 1);
  const third = sample(3, 30000, 2);
  assert.equal(rainMetrics(second, first).rainMechanicalTipsInterval, 0);
  assert.equal(rainMetrics(third, second).rainMechanicalTipsInterval, 1);
});
test("missed packets still count all received cumulative pulses, and use actual duration", () => {
  const r = rainMetrics(sample(4, 45000, 31), sample(1, 10000, 1));
  assert.equal(r.rainTipsInterval, 30);
  assert.equal(r.rainMechanicalTipsInterval, 15);
  assert.equal(r.rainIntervalSeconds, 35);
  assert.equal(r.rainFlowMlS, 15 * ML_PER_TIP / 35);
});
test("no pulses gives zero, not unknown", () => {
  const r = rainMetrics(sample(2, 20000, 8), sample(1, 10000, 8));
  assert.equal(r.rainMechanicalTipsInterval, 0);
  assert.equal(r.rainMechanicalTipsTotal, 4);
  assert.equal(r.rainFlowMlS, 0);
});
test("first packet, reboot, duplicate and decreasing counters do not invent intervals", () => {
  const baseline = sample(4, 40000, 14);
  for (const [current,previous] of [
    [baseline,null],
    [sample(1,1000,2),baseline],
    [baseline,baseline],
    [sample(5,50000,2),baseline],
    [sample(5,50000,null),baseline]
  ]) {
    const r = rainMetrics(current, previous);
    assert.equal(r.rainTipsInterval,null);
    assert.equal(r.rainMechanicalTipsInterval,null);
    assert.equal(r.rainFlowMlS,null);
  }
});

test("the actual Node 1 API ignores the legacy one-second count and preserves a good sample on retransmission", () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const crypto = require("node:crypto");
  const routes = new Map();
  const noop = () => {};
  const exports = {};
  const mockModule = { exports };
  const apiPath = require.resolve("../node1-api");
  vm.runInNewContext(fs.readFileSync(apiPath, "utf8"), {
    module: mockModule,
    require: name => ({
      express: { json: () => noop },
      crypto,
      "./db": { pool: {} },
      mqtt: {},
      "./node1-forecast": { observe: noop },
      "./node1-rain": require("../node1-rain")
    }[name]),
    process: {env: { NODE1_UPLOAD_KEY: "test-only" }},
    Buffer, console: { log: noop }, Date
  }, { filename: apiPath });
  mockModule.exports.attachNode1Api({
    post: (path, ...handlers) => routes.set(path, handlers.at(-1)),
    get: (path, handler) => routes.set(path, handler)
  });
  function call(path, body) {
    let output;
    const response = { set: () => response, json: value => { output = value; } };
    routes.get(path)({ body, get: () => "test-only" }, response);
    return output;
  }
  call("/api/node1/telemetry", {nodeId:1,...sample(1,10000,2)});
  assert.equal(call("/api/node1/status").node.rainMechanicalTipsInterval,null);
  const next = {nodeId:1,...sample(2,20000,14)};
  call("/api/node1/telemetry", next);
  const result = call("/api/node1/status").node;
  assert.equal(result.rainTipsInterval,12);
  assert.equal(result.rainMechanicalTipsInterval,6);
  assert.equal(result.rainMechanicalTipsTotal,7);
  call("/api/node1/telemetry", next);
  assert.equal(call("/api/node1/status").node.rainMechanicalTipsInterval,6);
});
