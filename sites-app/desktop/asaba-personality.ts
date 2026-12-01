export type AsabaMomentKind = "cuddle" | "cheer" | "sleepy" | "pat" | "thinking" | "spin" | "curious" | "work" | "result";
export type AsabaMoment = { mood: string; text: string; accent: "warm" | "bright" | "soft"; symbol: string };

const moments: Record<AsabaMomentKind, AsabaMoment[]> = {
  cuddle: [
    { mood: "cuddle", text: "你忙你的，我在旁边安静盯着进度。", accent: "warm", symbol: "♡" },
    { mood: "cuddle", text: "今天效率挺好，继续保持别飘。", accent: "warm", symbol: "♡" },
    { mood: "cuddle", text: "先把眼前这一步走稳，后面慢慢来。", accent: "warm", symbol: "✧" },
  ],
  cheer: [
    { mood: "cheer", text: "难得手顺，别急着切去刷手机。", accent: "bright", symbol: "✦" },
    { mood: "cheer", text: "这一步挺稳，收尾记得留个断点。", accent: "bright", symbol: "✧" },
  ],
  sleepy: [
    { mood: "sleepy", text: "还不歇会？眼睛都快贴屏幕上了。", accent: "soft", symbol: "☾" },
    { mood: "sleepy", text: "熬夜写的灵感，明天记得看还认不认。", accent: "soft", symbol: "☾" },
  ],
  pat: [
    { mood: "cheer", text: "戳我可以，手头那件事可不会自己写完。", accent: "warm", symbol: "♡" },
    { mood: "cheer", text: "好啦，摸完记得继续推进。", accent: "warm", symbol: "♡" },
  ],
  thinking: [{ mood: "thinking", text: "等我捋一捋，先挑最要紧的。", accent: "soft", symbol: "⋯" }],
  spin: [{ mood: "spin", text: "转一圈就收工，免得把你也看晕。", accent: "soft", symbol: "♪" }],
  curious: [{ mood: "thinking", text: "逛了半天，挑出真正有用的那条没？", accent: "soft", symbol: "?" }],
  work: [{ mood: "cuddle", text: "看着挺专注，我先闭嘴不打扰。", accent: "warm", symbol: "✧" }],
  result: [{ mood: "cheer", text: "有份委托结果回来了，等你有空看看。", accent: "bright", symbol: "✦" }],
};

export function asabaMoment(kind: AsabaMomentKind, turn: number): AsabaMoment {
  const choices = moments[kind];
  return choices[Math.abs(Math.trunc(turn)) % choices.length];
}

export function asabaPlayKind(turn: number, hour: number): AsabaMomentKind {
  const choices: AsabaMomentKind[] = hour >= 22 || hour < 6
    ? ["cuddle", "sleepy", "cheer", "thinking", "spin"]
    : ["cuddle", "cheer", "thinking", "spin", "sleepy"];
  return choices[Math.abs(Math.trunc(turn)) % choices.length];
}

export function asabaMaySpeak(options: { automatic: boolean; enabled: boolean; quiet: boolean; visible: boolean; now: number; lastAt: number }) {
  if (!options.visible) return false;
  if (!options.automatic) return true;
  return options.enabled && !options.quiet && options.now - options.lastAt >= 120_000;
}
