import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { cacheDeepSeekModels, loadCachedDeepSeekModels, normalizedModel } from "../../app/ai-model-settings";
import { normalizeApiBaseUrl, settingsForAsabaProvider } from "../../app/asaba-provider-settings";
import { Button, SelectMenu } from "../DesktopControls";
import { desktopApi } from "../integrationApi";
import { formatBalanceAmount, type useAsabaProvider } from "./useAsabaProvider";

type Props = { provider: ReturnType<typeof useAsabaProvider>; onNotice: (message: string) => void };

export default function AsabaModelCard({ provider, onNotice }: Props) {
  const { settings, official, hasKey, balance, balanceLoading, refreshBalance } = provider;
  const [baseDraft, setBaseDraft] = useState(settings.apiBaseUrl);
  const [modelDraft, setModelDraft] = useState(settings.model);
  const [keyDraft, setKeyDraft] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [models, setModels] = useState(() => loadCachedDeepSeekModels(settings.apiBaseUrl)?.models ?? []);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState("");
  const request = useRef(0);

  const refreshModels = useCallback(async () => {
    const id = ++request.current;
    setLoadingModels(true);
    setModelError("");
    try {
      const result = await desktopApi.deepseek.apiModels(settings.apiBaseUrl);
      if (id !== request.current) return;
      cacheDeepSeekModels(result, settings.apiBaseUrl);
      setModels(result);
    } catch (error) {
      if (id === request.current) {
        const reason = typeof error === "string" ? error : "无法读取模型列表。";
        setModelError(reason);
      }
    } finally {
      if (id === request.current) setLoadingModels(false);
    }
  }, [settings.apiBaseUrl]);

  useEffect(() => {
    if (!official || hasKey === true) void refreshModels();
    return () => { request.current += 1; };
  }, [hasKey, official, refreshModels]);

  function saveBase(event: FormEvent) {
    event.preventDefault();
    try {
      const base = normalizeApiBaseUrl(baseDraft);
      provider.save(settingsForAsabaProvider(base));
      setBaseDraft(base);
      onNotice("服务商地址已保存。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "无法保存服务商地址。");
    }
  }

  function saveModel(value: string) {
    const model = normalizedModel(value);
    if (!model) {
      onNotice("请输入有效的模型 ID，最多 200 个字符。");
      return;
    }
    try {
      provider.save({ ...settings, model });
      setModelDraft(model);
      onNotice(`默认模型已设为 ${model}。`);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "无法保存模型。");
    }
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault();
    if (savingKey || !keyDraft.trim()) return;
    setSavingKey(true);
    try {
      await provider.saveKey(keyDraft);
      setKeyDraft("");
      if (hasKey === true) void refreshModels();
      onNotice("API Key 已保存到系统凭据管理器。");
    } catch (error) {
      onNotice(typeof error === "string" ? error : "无法保存 API Key。");
    } finally {
      setSavingKey(false);
    }
  }

  const options = [{ value: "", label: "选择可用模型", disabled: true }, ...models.map(({ id }) => ({ value: id, label: id, disabled: false }))];
  if (settings.model && !models.some(({ id }) => id === settings.model)) options.push({ value: settings.model, label: settings.model + "（当前）", disabled: false });

  return (
    <article className="asaba-v2-card asaba-v2-sensor-card">
      <h2 className="asaba-v2-card-title">AI 服务商与模型</h2>
      <form className="asaba-v2-field" onSubmit={saveBase}>
        <label htmlFor="asaba-api-base">API Base URL</label>
        <div className="asaba-v2-quick-add">
          <input id="asaba-api-base" value={baseDraft} onChange={(event) => setBaseDraft(event.target.value)} />
          <Button size="small" type="submit" disabled={savingKey || !baseDraft.trim() || baseDraft === settings.apiBaseUrl}>保存地址</Button>
        </div>
      </form>
      <form className="asaba-v2-field" onSubmit={(event) => void saveKey(event)}>
        <label htmlFor="asaba-provider-key">{hasKey ? "更新 API Key" : official ? "API Key" : "API Key（按服务商要求填写）"}</label>
        <div className="asaba-v2-quick-add">
          <input id="asaba-provider-key" type="password" autoComplete="off" value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} />
          <Button size="small" type="submit" disabled={savingKey || !keyDraft.trim()}>保存 Key</Button>
        </div>
      </form>
      <div className="asaba-v2-field">
        <span>默认模型</span>
        <div className="asaba-v2-quick-add">
          <SelectMenu label="默认模型" value={settings.model} options={options} onChange={saveModel} />
          <Button size="small" variant="ghost" disabled={loadingModels || (official && hasKey !== true)} onClick={() => void refreshModels()}>
            {loadingModels ? "读取中…" : "刷新模型"}
          </Button>
        </div>
        {modelError && <small role="status">{modelError}</small>}
      </div>
      <form className="asaba-v2-field" onSubmit={(event) => { event.preventDefault(); saveModel(modelDraft); }}>
        <label htmlFor="asaba-custom-model">自定义模型 ID</label>
        <div className="asaba-v2-quick-add">
          <input id="asaba-custom-model" value={modelDraft} maxLength={200} onChange={(event) => setModelDraft(event.target.value)} />
          <Button size="small" type="submit" disabled={!modelDraft.trim() || modelDraft.trim() === settings.model}>保存模型</Button>
        </div>
      </form>
      {official ? (
        <div className="asaba-v2-ambient-row">
          <span>DeepSeek 余额</span>
          <strong title={balance?.available ? `充值 ${balance.cashAmount} · 赠金 ${balance.grantedAmount}` : undefined}>
            {hasKey === false ? "尚未配置 Key" : formatBalanceAmount(balance)}
          </strong>
          <Button size="small" variant="ghost" disabled={balanceLoading || hasKey !== true} onClick={() => void refreshBalance()}>
            {balanceLoading ? "刷新中…" : "刷新余额"}
          </Button>
        </div>
      ) : <small>仅 DeepSeek 官方支持余额查询</small>}
    </article>
  );
}
