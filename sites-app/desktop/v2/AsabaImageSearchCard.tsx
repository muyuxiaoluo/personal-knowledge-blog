import { useEffect, useState, type FormEvent } from "react";
import { Button, SelectMenu } from "../DesktopControls";
import { asabaImageSearchApi, type ImageSearchProvider, type ImageSearchStatus } from "./asabaImageSearchApi";

const options = [
  { value: "auto", label: "自动零配置（免费，默认）" },
  { value: "bocha", label: "博查 AI 搜索（国内直连）" },
  { value: "serper", label: "Serper（Google 图搜）" },
  { value: "tavily", label: "Tavily" },
];
const instructions: Record<Exclude<ImageSearchProvider, "auto">, string> = {
  bocha: "从博查 AI 开放平台获取 API Key。",
  serper: "从 Serper 控制台获取 API Key。",
  tavily: "从 Tavily 控制台获取 API Key。",
};

export default function AsabaImageSearchCard({ onNotice }: { onNotice: (message: string) => void }) {
  const [saved, setSaved] = useState<ImageSearchStatus>();
  const [provider, setProvider] = useState<ImageSearchProvider>("auto");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void asabaImageSearchApi.status().then((status) => {
      if (!active) return;
      setSaved(status);
      setProvider(status.provider);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  async function save(clear = false) {
    if (busy) return;
    setBusy(true);
    try {
      const status = await asabaImageSearchApi.configure(provider, key.trim() || undefined, clear);
      setSaved(status);
      setProvider(status.provider);
      setKey("");
      setFailed(false);
      onNotice(clear ? "已清除 API Key，恢复自动检索。" : "参考图检索设置已保存。");
    } catch (error) {
      onNotice(typeof error === "string" ? error : "无法保存参考图检索设置。");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  return <article className="asaba-v2-card asaba-v2-sensor-card">
    <h2 className="asaba-v2-card-title">参考图检索（可选增强）</h2>
    <form className="asaba-v2-inline-form" onSubmit={submit}>
      <SelectMenu label="参考图检索模式" options={options} value={provider} disabled={busy || (!saved && !failed)}
        onChange={(mode) => { setProvider(mode as ImageSearchProvider); setKey(""); }} />
      {provider !== "auto" && <>
        <label className="asaba-v2-field">
          <span>API Key{saved?.provider === provider && saved.hasKey ? "（已配置）" : ""}</span>
          <input type="password" autoComplete="off" maxLength={1024} value={key} disabled={busy} onChange={(event) => setKey(event.target.value)} />
        </label>
        <small className="asaba-v2-card-meta">{instructions[provider]} Key 不可用时自动使用默认源。</small>
      </>}
      {failed && <p role="status">暂时无法读取设置，可重新保存。</p>}
      <div className="asaba-v2-card-actions">
        <Button size="small" type="submit" disabled={busy || (!saved && !failed) || (saved?.provider === provider && !key.trim())}>保存模式</Button>
        {provider !== "auto" && <Button size="small" variant="ghost" disabled={busy} onClick={() => void save(true)}>清除 Key 并恢复默认</Button>}
      </div>
    </form>
  </article>;
}
