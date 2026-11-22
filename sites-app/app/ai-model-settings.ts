import type { DeepSeekApiFeature, DeepSeekModel, DeepSeekModelSettings } from "./ai-api-types";

const SETTINGS_KEY = "mind-garden:deepseek-api-model-settings:v1";
const MODELS_KEY = "mind-garden:deepseek-api-models:v1";
const MODEL_CACHE_TTL = 24 * 60 * 60 * 1000;

export const DEFAULT_DEEPSEEK_MODEL_SETTINGS: DeepSeekModelSettings = {
  defaultModel: "deepseek-flash",
  overrides: {
    projectCreate: "",
    research: "",
    projectReplan: "",
    nextAction: "",
    globalPlanning: "",
    financeReport: "",
    healthAdvice: "",
  },
};

export function loadDeepSeekModelSettings(): DeepSeekModelSettings {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") as Partial<DeepSeekModelSettings>;
    const overrides: Partial<DeepSeekModelSettings["overrides"]> = parsed.overrides ?? {};
    return {
      defaultModel: normalizedModel(parsed.defaultModel) || DEFAULT_DEEPSEEK_MODEL_SETTINGS.defaultModel,
      overrides: {
        projectCreate: normalizedModel(overrides.projectCreate),
        research: normalizedModel(overrides.research),
        projectReplan: normalizedModel(overrides.projectReplan),
        nextAction: normalizedModel(overrides.nextAction),
        globalPlanning: normalizedModel(overrides.globalPlanning),
        financeReport: normalizedModel(overrides.financeReport),
        healthAdvice: normalizedModel(overrides.healthAdvice),
      },
    };
  } catch {
    return structuredClone(DEFAULT_DEEPSEEK_MODEL_SETTINGS);
  }
}

export function saveDeepSeekModelSettings(settings: DeepSeekModelSettings) {
  const normalized: DeepSeekModelSettings = {
    defaultModel: normalizedModel(settings.defaultModel) || DEFAULT_DEEPSEEK_MODEL_SETTINGS.defaultModel,
    overrides: {
      projectCreate: normalizedModel(settings.overrides.projectCreate),
      research: normalizedModel(settings.overrides.research),
      projectReplan: normalizedModel(settings.overrides.projectReplan),
      nextAction: normalizedModel(settings.overrides.nextAction),
      globalPlanning: normalizedModel(settings.overrides.globalPlanning),
      financeReport: normalizedModel(settings.overrides.financeReport),
      healthAdvice: normalizedModel(settings.overrides.healthAdvice),
    },
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

export function resolveDeepSeekModel(feature: DeepSeekApiFeature, settings = loadDeepSeekModelSettings()) {
  return settings.overrides[feature] || settings.defaultModel;
}

export async function resolveAvailableDeepSeekModel(
  feature: DeepSeekApiFeature,
  fetchModels: () => Promise<DeepSeekModel[]>,
  onRefresh?: () => void,
) {
  const selected = resolveDeepSeekModel(feature);
  let cached = loadCachedDeepSeekModels();
  if (!cached?.fresh) {
    onRefresh?.();
    const models = await fetchModels();
    cacheDeepSeekModels(models);
    cached = { models, fresh: true };
  }
  if (!cached.models.some((model) => model.id === selected)) {
    throw new Error(`模型 ${selected} 当前不可用，请前往“设置 → AI 与模型”重新选择。`);
  }
  return selected;
}

export function loadCachedDeepSeekModels(apiBaseUrl?: string): { models: DeepSeekModel[]; fresh: boolean } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(modelCacheKey(apiBaseUrl)) || "null") as { models?: DeepSeekModel[]; fetchedAt?: string } | null;
    if (!parsed?.models?.length || !parsed.fetchedAt) return null;
    return { models: parsed.models, fresh: Date.now() - new Date(parsed.fetchedAt).getTime() < MODEL_CACHE_TTL };
  } catch {
    return null;
  }
}

export function cacheDeepSeekModels(models: DeepSeekModel[], apiBaseUrl?: string) {
  localStorage.setItem(modelCacheKey(apiBaseUrl), JSON.stringify({ models, fetchedAt: new Date().toISOString() }));
}

function modelCacheKey(apiBaseUrl?: string) {
  return !apiBaseUrl || apiBaseUrl === "https://api.deepseek.com" ? MODELS_KEY : MODELS_KEY + ":" + apiBaseUrl;
}

export function normalizedModel(value: unknown) {
  if (typeof value !== "string") return "";
  const model = value.trim();
  return /^[a-zA-Z0-9._:/-]{1,200}$/.test(model) ? model : "";
}
