import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

export type ImageSearchProvider = "auto" | "bocha" | "serper" | "tavily";
export type ImageSearchStatus = { provider: ImageSearchProvider; hasKey: boolean };

export const asabaImageSearchApi = {
  status: () => invoke<ImageSearchStatus>("asaba_image_search_status"),
  configure: (provider: ImageSearchProvider, apiKey?: string, clear = false) =>
    invoke<ImageSearchStatus>("asaba_image_search_configure", { provider, apiKey, clear }),
};

export function webSource(url: string) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function openVisualSource(url: string) {
  const parsed = webSource(url);
  if (!parsed) return;
  void openUrl(parsed.href).catch(() => { window.open(parsed.href, "_blank", "noopener,noreferrer"); });
}

export function imageSearchLink(query: string) {
  const url = new URL("https://www.bing.com/images/search");
  url.searchParams.set("q", query);
  url.searchParams.set("adlt", "strict");
  return url.href;
}
