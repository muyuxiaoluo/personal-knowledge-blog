type Usage = {
  promptTokens: number;
  completionTokens: number;
  cacheHitTokens?: number;
};

export function asabaUsageCostEstimator(model: string, createdAt?: string, officialProvider = true) {
  if (!officialProvider || !createdAt) return null;
  const beijing = new Date(Date.parse(createdAt) + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(beijing.getTime())) return null;
  const day = beijing.getUTCDay();
  const hour = beijing.getUTCHours();
  const peak = day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
  const rates = model === "deepseek-flash" || model === "deepseek-v4-flash" ? [0.02, 1, 4]
    : model === "deepseek-v4-pro" || model === "deepseek-pro" ? [0.15, 4.5, 13.5]
    : null;
  if (!rates) return null;
  const [hitRate, missRate, outputRate] = rates;
  return {
    estimate({ promptTokens, cacheHitTokens = 0, completionTokens }: Usage) {
      const hit = Math.min(promptTokens, Math.max(0, cacheHitTokens));
      const miss = Math.max(0, promptTokens - hit);
      return (hit * hitRate + miss * missRate + completionTokens * outputRate) * (peak ? 2 : 1) / 1_000_000;
    },
    title: `按 DeepSeek 官方峰谷参考价估算（${peak ? "高峰" : "空闲"}），不含联网工具费用。工作日遇法定节假日仍按平日估算。`,
  };
}

export function formatAsabaUsageCost(cost: number) {
  return cost < 0.001 ? "约 <¥0.001" : `约 ¥${cost.toFixed(cost < 0.1 ? 3 : 2)}`;
}
