export function cleanCheckpointText(text: string): string {
  return text.replace(/^\s*(?:(?:当前断点|最近巡检结论)\s*[：:]\s*)+/, "").trim();
}
