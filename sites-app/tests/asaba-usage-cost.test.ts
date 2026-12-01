import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { AsabaUsageFooter } from "../desktop/v2/AsabaUsageFooter";
import { asabaUsageCostEstimator, formatAsabaUsageCost } from "../desktop/v2/asabaUsageCost";

const usage = { promptTokens: 2000, cacheHitTokens: 1500, completionTokens: 500, totalTokens: 2500 };
const cost = (model: string, time: string) => asabaUsageCostEstimator(model, time)?.estimate(usage);
const mondayPeak = "2026-11-30T01:00:00Z";
const sundayIdle = "2026-11-29T01:00:00Z";

test("calculates DeepSeek peak and idle rates for both models and their aliases", () => {
  for (const model of ["deepseek-flash", "deepseek-v4-flash"]) {
    assert.equal(cost(model, sundayIdle), 0.00253);
    assert.equal(cost(model, mondayPeak), 0.00506);
  }
  for (const model of ["deepseek-v4-pro", "deepseek-pro"]) {
    assert.equal(cost(model, sundayIdle), 0.009225);
    assert.equal(cost(model, mondayPeak), 0.01845);
  }
});

test("uses Beijing weekdays, time-zone offsets and both peak period boundaries", () => {
  for (const time of ["08:59:59", "12:00:00", "13:59:59", "18:00:00"]) {
    assert.equal(cost("deepseek-flash", `2026-11-30T${time}+08:00`), 0.00253);
  }
  for (const time of ["09:00:00", "11:59:59", "14:00:00", "17:59:59"]) {
    assert.equal(cost("deepseek-flash", `2026-11-30T${time}+08:00`), 0.00506);
  }
  assert.equal(cost("deepseek-flash", "2026-11-27T09:00:00-08:00"), 0.00253);
});

test("handles missing cache counts and hides estimates with unknown models, providers or timestamps", () => {
  const estimator = asabaUsageCostEstimator("deepseek-flash", sundayIdle)!;
  assert.equal(estimator.estimate({ ...usage, cacheHitTokens: undefined }), 0.004);
  assert.equal(estimator.estimate({ ...usage, cacheHitTokens: 3000 }), 0.00204);
  assert.equal(asabaUsageCostEstimator("unknown", sundayIdle), null);
  assert.equal(asabaUsageCostEstimator("deepseek-flash", sundayIdle, false), null);
  assert.equal(asabaUsageCostEstimator("deepseek-flash", "invalid"), null);
  assert.equal(asabaUsageCostEstimator("deepseek-flash"), null);
});

test("formats the small cost and precision thresholds", () => {
  assert.equal(formatAsabaUsageCost(0.000999), "约 <¥0.001");
  assert.equal(formatAsabaUsageCost(0.001), "约 ¥0.001");
  assert.equal(formatAsabaUsageCost(0.00506), "约 ¥0.005");
  assert.equal(formatAsabaUsageCost(0.099), "约 ¥0.099");
  assert.equal(formatAsabaUsageCost(0.1), "约 ¥0.10");
  assert.equal(formatAsabaUsageCost(0.124), "约 ¥0.12");
});

test("shows total and per-call cost using the run provider even if settings changed", () => {
  const render = (officialProvider: boolean) => renderToStaticMarkup(createElement(AsabaUsageFooter, {
    createdAt: mondayPeak,
    officialProvider: !officialProvider,
    usage: {
      promptTokens: 4000, completionTokens: 1000, totalTokens: 5000, model: "deepseek-flash",
      apiCalls: 2, deepThinking: true, officialProvider,
      calls: [{ round: 1, ...usage, tools: ["web_search"] }, { round: 2, ...usage, cacheHitTokens: undefined }],
    },
  }));
  const official = render(true);
  assert.match(official, /<summary[^>]*>[^<]+<span[^>]*>约 ¥0\.013/);
  assert.match(official, /<li>[^<]*web_search.+约 ¥0\.005/);
  assert.match(official, /#2 .+约 ¥0\.008/);
  assert.match(official, /高峰.*不含联网工具费用/);
  assert.doesNotMatch(render(false), /¥/);
});
