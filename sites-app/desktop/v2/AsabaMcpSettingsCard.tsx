import { useEffect, useState, type FormEvent } from "react";
import { Button, SelectMenu } from "../DesktopControls";
import { asabaMcpApi, type McpPresetView, type McpServerConfig, type McpServerView, type McpToolPolicy, type McpTransport, type McpTrustPolicy } from "./asabaMcpApi";

const transportLabels = { stdio: "Stdio", streamable_http: "Streamable HTTP" };
const trustLabels = { strict: "严格模式：全部需确认", trust_readonly_annotations: "信任只读注解" };
const policyLabels = { auto_readonly: "只读自动", confirm: "每次确认", disabled: "禁用" };
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const policyOptions = [{ value: "", label: "跟随默认" }, ...options(policyLabels)];

function readPairs(text: string) {
  const entries = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const split = line.indexOf("=");
    const key = split > 0 ? line.slice(0, split).trim() : "";
    if (!key || entries.has(key)) throw new Error("请每行填写一组 名称=值，名称不可重复。");
    entries.set(key, line.slice(split + 1));
  }
  return Object.fromEntries(entries);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function ServerEditor({ server, saved, existingIds, busy, onSave, onCancel }: {
  server?: McpServerConfig;
  saved: boolean;
  existingIds: readonly string[];
  busy: boolean;
  onSave: (config: McpServerConfig, secrets: Record<string, string>) => Promise<void>;
  onCancel: () => void;
}) {
  const original = server?.transport;
  const [type, setType] = useState<McpTransport["type"]>(original?.type ?? "stdio");
  const [id, setId] = useState(server?.id ?? "");
  const [name, setName] = useState(server?.name ?? "");
  const [enabled, setEnabled] = useState(server?.enabled ?? false);
  const [trustPolicy, setTrustPolicy] = useState<McpTrustPolicy>(server?.trustPolicy ?? "strict");
  const [command, setCommand] = useState(original?.type === "stdio" ? original.command : "");
  const [args, setArgs] = useState(original?.type === "stdio" ? original.args.join("\n") : "");
  const [cwd, setCwd] = useState(original?.type === "stdio" ? original.cwd ?? "" : "");
  const [url, setUrl] = useState(original?.type === "streamable_http" ? original.url : "");
  const [variables, setVariables] = useState(Object.entries(
    original?.type === "stdio" ? original.env : original?.headers ?? {},
  ).map(([key, value]) => `${key}=${value}`).join("\n"));
  const [secrets, setSecrets] = useState(() => (
    original?.type === "stdio" ? original.secretEnvKeys : original?.secretHeaderKeys ?? []
  ).map((key) => ({ key, value: "" })));
  const [error, setError] = useState("");
  const stdio = type === "stdio";

  function updateSecret(index: number, change: Partial<{ key: string; value: string }>) {
    setSecrets((rows) => rows.map((row, current) => current === index ? { ...row, ...change } : row));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    try {
      const slug = id.trim();
      if (!saved && existingIds.includes(slug)) throw new Error("此 MCP 编号已存在。");
      const pairs = readPairs(variables);
      const originalKeys = original?.type === "stdio" ? original.secretEnvKeys : original?.secretHeaderKeys ?? [];
      const retained = secrets.filter(({ key, value }) => value !== ""
        || (saved && original?.type === type && originalKeys.includes(key.trim())));
      const keys = retained.map((item) => item.key.trim());
      if (keys.some((key) => !key) || new Set(keys).size !== keys.length) {
        throw new Error("请填写唯一的凭据键名。");
      }
      const values = Object.fromEntries(secrets.filter(({ value }) => value !== "").map(({ key, value }) => [key.trim(), value]));
      const transport: McpTransport = stdio
        ? { type, command: command.trim(), args: args.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
          cwd: cwd.trim() || null, env: pairs, secretEnvKeys: keys }
        : { type, url: url.trim(), headers: pairs, secretHeaderKeys: keys };
      await onSave({ id: slug, name: name.trim(), enabled, transport, trustPolicy, toolOverrides: server?.toolOverrides ?? {} }, values);
    } catch (error) {
      setError(errorMessage(error));
    }
  }

  return <form className="asaba-v2-inline-form" onSubmit={(event) => void submit(event)}>
    <h3 className="asaba-v2-card-title">{saved ? "编辑 MCP" : "添加 MCP"}</h3>
    <label className="asaba-v2-field">编号
      <input required value={id} disabled={busy || Boolean(server)} maxLength={32}
        pattern="[a-z0-9][a-z0-9_\-]{0,31}" onChange={(event) => setId(event.target.value)} />
    </label>
    <label className="asaba-v2-field">显示名
      <input required value={name} disabled={busy} maxLength={48} onChange={(event) => setName(event.target.value)} />
    </label>
    <SelectMenu label="传输方式" value={type} options={options(transportLabels)} disabled={busy}
      onChange={(next) => { setType(next as McpTransport["type"]); setVariables(""); setSecrets([]); }} />
    {stdio ? <>
      <label className="asaba-v2-field">启动命令
        <input required value={command} disabled={busy} onChange={(event) => setCommand(event.target.value)} />
      </label>
      <label className="asaba-v2-field">启动参数（每行一个）
        <textarea rows={2} value={args} disabled={busy} onChange={(event) => setArgs(event.target.value)} />
      </label>
      <label className="asaba-v2-field">工作目录（绝对路径，可选）
        <input value={cwd} disabled={busy} onChange={(event) => setCwd(event.target.value)} />
      </label>
    </> : <label className="asaba-v2-field">MCP 地址
      <input type="url" required value={url} disabled={busy} onChange={(event) => setUrl(event.target.value)} />
    </label>}
    <label className="asaba-v2-field">{stdio ? "普通环境变量" : "普通请求头"}（每行一组 名称=值）
      <textarea rows={2} value={variables} disabled={busy} onChange={(event) => setVariables(event.target.value)} />
    </label>
    {secrets.map((row, index) => <div className="asaba-v2-inline-form" key={index}>
      <label className="asaba-v2-field">敏感凭据键名
        <input value={row.key} disabled={busy} onChange={(event) => updateSecret(index, { key: event.target.value })} />
      </label>
      <label className="asaba-v2-field">凭据值（已有凭据留空保留）
        <input type="password" autoComplete="new-password" value={row.value} disabled={busy}
          onChange={(event) => updateSecret(index, { value: event.target.value })} />
      </label>
      <Button size="small" variant="ghost" disabled={busy}
        onClick={() => setSecrets((rows) => rows.filter((_, current) => current !== index))}>移除凭据</Button>
    </div>)}
    <Button size="small" variant="secondary" disabled={busy}
      onClick={() => setSecrets((rows) => [...rows, { key: "", value: "" }])}>添加系统凭据</Button>
    <SelectMenu label="工具信任策略" value={trustPolicy} options={options(trustLabels)} disabled={busy}
      onChange={(value) => setTrustPolicy(value as McpTrustPolicy)} />
    <label><input type="checkbox" checked={enabled} disabled={busy} onChange={(event) => setEnabled(event.target.checked)} /> 启用并连接</label>
    {error && <p className="asaba-v2-error-line" role="alert">{error}</p>}
    <div className="asaba-v2-card-actions">
      <Button size="small" variant="primary" type="submit" disabled={busy}>{busy ? "正在保存…" : "保存"}</Button>
      <Button size="small" variant="ghost" disabled={busy} onClick={onCancel}>取消</Button>
    </div>
  </form>;
}

export default function AsabaMcpSettingsCard({ onNotice }: { onNotice: (message: string) => void }) {
  const [servers, setServers] = useState<McpServerView[] | null>(null);
  const [presets, setPresets] = useState<McpPresetView[]>([]);
  const [loadError, setLoadError] = useState("");
  const [editor, setEditor] = useState<{ config?: McpServerConfig; saved: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const existingIds = servers?.map(({ config }) => config.id) ?? [];
  const recommendations = servers ? presets.filter(({ config }) => !existingIds.includes(config.id)) : [];

  async function refreshList() {
    try {
      setServers(await asabaMcpApi.list());
      setLoadError("");
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  useEffect(() => { void refreshList(); }, []);
  useEffect(() => {
    let active = true;
    void asabaMcpApi.presets().then((result) => {
      if (active) setPresets(result);
    }).catch((error: unknown) => {
      if (active) onNotice(errorMessage(error));
    });
    return () => { active = false; };
  }, [onNotice]);

  function replace(next: McpServerView) {
    setServers((current) => [...(current ?? []).filter((item) => item.config.id !== next.config.id), next]
      .sort((a, b) => a.config.id.localeCompare(b.config.id)));
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onNotice(errorMessage(error));
      await refreshList();
    } finally {
      setBusy(false);
    }
  }

  async function save(config: McpServerConfig, secrets: Record<string, string> = {}) {
    setBusy(true);
    try {
      replace(await asabaMcpApi.save(config, secrets));
      setEditor(null);
      onNotice("MCP 设置已保存。");
    } finally {
      setBusy(false);
    }
  }

  return <article className="asaba-v2-card asaba-v2-sensor-card">
    <header className="asaba-v2-card-head">
      <h2 className="asaba-v2-card-title">外部工具（MCP）</h2>
      <Button size="small" variant="primary" disabled={busy || !servers || editor !== null} onClick={() => setEditor({ saved: false })}>添加 MCP</Button>
    </header>
    {loadError ? <div className="asaba-v2-card-actions">
      <span role="alert">{loadError}</span>
      <Button size="small" variant="ghost" onClick={() => void refreshList()}>重试</Button>
    </div> : servers === null && <p role="status">正在读取 MCP 配置…</p>}
    {recommendations.length > 0 && <section className="asaba-v2-soft-box" aria-label="推荐个人 MCP">
      <strong>推荐个人 MCP</strong>
      <div className="asaba-v2-card-actions">
        {recommendations.map(({ config, summary, available, hint }) => (
          <Button key={config.id} size="small" variant="secondary" title={hint ?? summary}
            disabled={!available || busy || editor !== null} onClick={() => {
              if (config.id === "bilibili-fav") setEditor({ config, saved: false });
              else void run(() => save(config));
            }}>{config.name}</Button>
        ))}
      </div>
      {recommendations.map(({ config, hint }) => hint && <p className="asaba-v2-card-meta" key={config.id}>{config.name} · {hint}</p>)}
    </section>}
    {editor && <ServerEditor key={editor.config?.id ?? ""}
      server={editor.config} saved={editor.saved} existingIds={existingIds}
      busy={busy} onSave={save} onCancel={() => setEditor(null)} />}
    {servers?.map(({ config, connected, lastError, tools }) => (
      <section className="asaba-v2-soft-box" key={config.id}>
        <header className="asaba-v2-card-head">
          <strong>{config.name}</strong>
          <span className="asaba-v2-pill">{transportLabels[config.transport.type]}</span>
        </header>
        <p className="asaba-v2-card-meta">
          {config.enabled ? connected ? "已连接" : "未连接" : "已停用"} · {tools.length} 个工具
        </p>
        {lastError && <p className="asaba-v2-error-line asaba-v2-prewrap">{lastError}</p>}
        <div className="asaba-v2-card-actions">
          <Button size="small" variant="secondary" disabled={busy || editor !== null}
            onClick={() => void run(async () => replace(await asabaMcpApi.save({ ...config, enabled: !config.enabled })))}>
            {config.enabled ? "停用" : "启用"}
          </Button>
          <Button size="small" variant="ghost" disabled={busy || editor !== null}
            onClick={() => void run(async () => replace(await asabaMcpApi.refresh(config.id)))}>刷新</Button>
          <Button size="small" variant="ghost" disabled={busy || editor !== null} onClick={() => setEditor({ config, saved: true })}>编辑</Button>
          <Button size="small" variant="ghost" disabled={busy || editor !== null} onClick={() => {
            if (!window.confirm(`删除「${config.name}」及其系统凭据？`)) return;
            void run(async () => {
              await asabaMcpApi.delete(config.id);
              setServers((current) => current?.filter((item) => item.config.id !== config.id) ?? []);
            });
          }}>删除</Button>
        </div>
        {tools.length > 0 && <details>
          <summary>查看工具与策略</summary>
          {tools.map((tool) => <div className="asaba-v2-inline-form" key={tool.name}>
            <span>{tool.title || tool.name} · {policyLabels[tool.effectivePolicy]}</span>
            {tool.description && <small>{tool.description}</small>}
            <SelectMenu label={`${tool.name} 的执行策略`} options={policyOptions}
              value={Object.hasOwn(config.toolOverrides, tool.name) ? config.toolOverrides[tool.name] : ""}
              disabled={busy || editor !== null}
              onChange={(value) => void run(async () => replace(await asabaMcpApi.setPolicy(config.id, tool.name, (value || null) as McpToolPolicy | null)))} />
          </div>)}
        </details>}
      </section>
    ))}
  </article>;
}
