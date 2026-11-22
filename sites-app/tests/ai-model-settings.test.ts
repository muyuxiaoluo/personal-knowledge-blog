import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_API_BASE_URL, isDeepSeekOfficial, loadAsabaProviderSettings, normalizeApiBaseUrl,
  saveAsabaProviderSettings, settingsForAsabaProvider } from "../app/asaba-provider-settings";
import {
  cacheDeepSeekModels,
  DEFAULT_DEEPSEEK_MODEL_SETTINGS,
  loadDeepSeekModelSettings,
  loadCachedDeepSeekModels,
  resolveAvailableDeepSeekModel,
  resolveDeepSeekModel,
  saveDeepSeekModelSettings,
} from "../app/ai-model-settings";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return Array.from(this.values.keys())[index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

test("uses the agreed DeepSeek defaults and feature overrides", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  const settings = loadDeepSeekModelSettings();
  assert.deepEqual(settings, DEFAULT_DEEPSEEK_MODEL_SETTINGS);
  assert.equal(resolveDeepSeekModel("projectCreate", settings), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("projectReplan", settings), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("nextAction", settings), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("globalPlanning", settings), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("financeReport", settings), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("healthAdvice", settings), "deepseek-flash");
});

test("prefers an explicit feature model and keeps preferences device-local", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  const saved = saveDeepSeekModelSettings({
    defaultModel: "deepseek-flash",
    overrides: { projectCreate: "", projectReplan: "", nextAction: "deepseek-custom", globalPlanning: "", financeReport: "", healthAdvice: "" },
  });
  assert.equal(resolveDeepSeekModel("nextAction", saved), "deepseek-custom");
  assert.equal(resolveDeepSeekModel("financeReport", saved), "deepseek-flash");
  assert.equal(resolveDeepSeekModel("healthAdvice", saved), "deepseek-flash");
});

test("preserves manually chosen model IDs, including DeepSeek aliases and namespaced IDs", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  const saved = saveDeepSeekModelSettings({
    defaultModel: "deepseek-v4-flash",
    overrides: { projectCreate: "deepseek-v4-pro", projectReplan: "deepseek-v4-flash-vision-exp", nextAction: "vendor/model:free", globalPlanning: "", financeReport: "", healthAdvice: "" },
  });
  assert.equal(saved.defaultModel, "deepseek-v4-flash");
  assert.equal(saved.overrides.projectCreate, "deepseek-v4-pro");
  assert.equal(saved.overrides.projectReplan, "deepseek-v4-flash-vision-exp");
  assert.equal(loadDeepSeekModelSettings().overrides.nextAction, "vendor/model:free");
});

test("normalizes provider URLs and rejects insecure or ambiguous destinations", () => {
  assert.equal(normalizeApiBaseUrl(" https://EXAMPLE.org/custom/v1/// "), "https://example.org/custom/v1");
  assert.equal(normalizeApiBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(normalizeApiBaseUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(isDeepSeekOfficial(normalizeApiBaseUrl("https://api.deepseek.com/v1/")), true);
  assert.equal(isDeepSeekOfficial(normalizeApiBaseUrl("https://api.deepseek.com.example")), false);
  for (const base of ["http://example.org", "http://localhost.example", "https://@example.org", "https://token@example.org",
    "https://example.org?key=x", "https://example.org/#", "https:example.org", "https:///example.org", "file:///models", ""]) {
    assert.throws(() => normalizeApiBaseUrl(base), /API Base URL/);
  }
});

test("keeps model preferences and cached API lists scoped to each service", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  assert.deepEqual(loadAsabaProviderSettings(), { apiBaseUrl: DEFAULT_API_BASE_URL, model: "deepseek-flash" });
  const local = "http://localhost:11434/v1";
  saveAsabaProviderSettings({ apiBaseUrl: local + "/", model: "vendor/model:free" });
  assert.deepEqual(loadAsabaProviderSettings(), { apiBaseUrl: local, model: "vendor/model:free" });
  assert.equal(loadDeepSeekModelSettings().defaultModel, "deepseek-flash");
  assert.equal(settingsForAsabaProvider(local).model, "vendor/model:free");
  assert.equal(settingsForAsabaProvider("https://another.example/v1").model, "");
  assert.throws(() => saveAsabaProviderSettings({ apiBaseUrl: local, model: "invalid model" }), /模型 ID/);
  cacheDeepSeekModels([{ id: "deepseek-pro", object: "model", ownedBy: "deepseek" }], DEFAULT_API_BASE_URL);
  cacheDeepSeekModels([{ id: "vendor/model:free", object: "model", ownedBy: "local" }], local);
  assert.equal(loadCachedDeepSeekModels()?.models[0].id, "deepseek-pro");
  assert.equal(loadCachedDeepSeekModels(local)?.models[0].id, "vendor/model:free");
  assert.equal(loadCachedDeepSeekModels("https://another.example/v1"), null);
});

test("resolves an available model through one shared cache path", async () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  let fetches = 0;
  const fetchModels = async () => {
    fetches += 1;
    return [{ id: "deepseek-flash", object: "model", ownedBy: "deepseek" }];
  };

  assert.equal(await resolveAvailableDeepSeekModel("financeReport", fetchModels), "deepseek-flash");
  assert.equal(await resolveAvailableDeepSeekModel("healthAdvice", fetchModels), "deepseek-flash");
  assert.equal(fetches, 1);

  cacheDeepSeekModels([{ id: "another-model", object: "model", ownedBy: "deepseek" }]);
  await assert.rejects(
    () => resolveAvailableDeepSeekModel("nextAction", fetchModels),
    /当前不可用/,
  );
});
