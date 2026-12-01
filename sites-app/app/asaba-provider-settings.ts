import { loadDeepSeekModelSettings, normalizedModel, saveDeepSeekModelSettings } from "./ai-model-settings";

export const DEFAULT_API_BASE_URL = "https://api.deepseek.com";
const PROVIDER_KEY = "mind-garden:asaba-provider:v1";
const PROVIDER_MODEL_KEY = "mind-garden:asaba-provider-model:v1:";

export type AsabaProviderSettings = { apiBaseUrl: string; model: string };

export function normalizeApiBaseUrl(input: string) {
  const raw = input.trim();
  const authority = /^[a-z]+:\/\/([^/]+)/i.exec(raw)?.[1];
  if (!authority || authority.includes("@") || /[\\?#\s]/.test(raw)) throw invalidBaseUrl();
  let url: URL;
  try { url = new URL(raw); } catch { throw invalidBaseUrl(); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw invalidBaseUrl();
  }
  return url.href.replace(/\/+$/, "");
}

function invalidBaseUrl() {
  return new Error("API Base URL 须使用 HTTPS，或本机 localhost / 127.0.0.1 的 HTTP 地址。");
}

export function isDeepSeekOfficial(apiBaseUrl: string) {
  return apiBaseUrl === DEFAULT_API_BASE_URL || apiBaseUrl === DEFAULT_API_BASE_URL + "/v1";
}

export function supportsAsabaDeepThinking({ apiBaseUrl, model }: AsabaProviderSettings) {
  return isDeepSeekOfficial(apiBaseUrl) && (model === "deepseek-flash" || model === "deepseek-v4-pro");
}

export function settingsForAsabaProvider(apiBaseUrl: string): AsabaProviderSettings {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  let model = "";
  if (isDeepSeekOfficial(base)) model = loadDeepSeekModelSettings().defaultModel;
  else {
    try { model = normalizedModel(localStorage.getItem(PROVIDER_MODEL_KEY + base)); } catch { /* No local preferences. */ }
  }
  return { apiBaseUrl: base, model };
}

export function loadAsabaProviderSettings(): AsabaProviderSettings {
  try {
    return settingsForAsabaProvider(localStorage.getItem(PROVIDER_KEY) ?? DEFAULT_API_BASE_URL);
  } catch {
    return settingsForAsabaProvider(DEFAULT_API_BASE_URL);
  }
}

export function saveAsabaProviderSettings(settings: AsabaProviderSettings): AsabaProviderSettings {
  const apiBaseUrl = normalizeApiBaseUrl(settings.apiBaseUrl);
  const model = normalizedModel(settings.model);
  if (settings.model.trim() && !model) throw new Error("请输入有效的模型 ID，最多 200 个字符。");
  if (isDeepSeekOfficial(apiBaseUrl)) {
    const previous = loadDeepSeekModelSettings();
    saveDeepSeekModelSettings({ ...previous, defaultModel: model || previous.defaultModel });
  } else {
    localStorage.setItem(PROVIDER_MODEL_KEY + apiBaseUrl, model);
  }
  localStorage.setItem(PROVIDER_KEY, apiBaseUrl);
  return settingsForAsabaProvider(apiBaseUrl);
}
