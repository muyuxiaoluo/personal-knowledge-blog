import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../DesktopControls";
import { asabaMobileBridgeApi, type MobileBridgeStatus, type MobileToken, MOBILE_INBOX_CHANGE } from "./asabaMobileBridgeApi";

const time = (raw: string | null) => raw ? new Date(raw).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "尚未执行";

function macroTemplate(server: string) {
  return `POST ${server}/v4/inbox/items\nContent-Type: application/json\nX-Inbox-Token: <投递口令>\n\n`
    + JSON.stringify({ clientId: "md-{notification_time}", kind: "expense", source: "macrodroid",
      text: "{not_title} {not_text}", meta: { app: "{not_app_name}" } }, null, 2);
}

export default function AsabaMobileBridgeCard({ onNotice }: { onNotice: (message: string) => void }) {
  const [status, setStatus] = useState<MobileBridgeStatus | null>(null);
  const [serverUrl, setServer] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [tokens, setTokens] = useState<MobileToken[]>([]);
  const [label, setLabel] = useState("");
  const [newToken, setNewToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const syncStatus = () => void asabaMobileBridgeApi.status().then((next) => { if (active) setStatus(next); }).catch(() => {});
    void asabaMobileBridgeApi.status().then((next) => {
      if (!active) return;
      setStatus(next);
      setServer(next.serverUrl);
      setUsername(next.username);
      setEnabled(next.enabled);
      if (next.enabled && next.hasCredentials) {
        void asabaMobileBridgeApi.listTokens().then(({ tokens }) => { if (active) setTokens(tokens); }).catch(() => {});
      }
    }).catch((error: unknown) => { if (active) onNotice(String(error)); });
    window.addEventListener(MOBILE_INBOX_CHANGE, syncStatus);
    return () => { active = false; window.removeEventListener(MOBILE_INBOX_CHANGE, syncStatus); };
  }, [onNotice]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); } catch (error) { onNotice(String(error)); }
    finally { setBusy(false); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const next = await asabaMobileBridgeApi.configure({ serverUrl, username, enabled }, password || undefined);
      setStatus(next);
      setServer(next.serverUrl);
      setUsername(next.username);
      setPassword("");
      setNewToken(null);
      setTokens([]);
      if (next.enabled && next.hasCredentials) setTokens((await asabaMobileBridgeApi.listTokens()).tokens);
      onNotice(next.hasCredentials ? "手机协同设置已保存。" : "设置已保存，请输入密码完成登录。");
    });
  }

  const ready = Boolean(status?.enabled && status.hasCredentials);
  const mobileUrl = status?.serverUrl ? status.serverUrl + "/mobile/" : "";
  const copy = (value: string, message: string) => void run(async () => {
    await navigator.clipboard.writeText(value);
    onNotice(message);
  });
  return <article className="asaba-v2-card asaba-v2-sensor-card">
    <header className="asaba-v2-card-head">
      <h2 className="asaba-v2-card-title">手机轻协同</h2>
      <span className="asaba-v2-card-meta">{ready ? "已登录" : "待配置"}</span>
    </header>
    <form className="asaba-v2-inline-form" onSubmit={save}>
      <label className="asaba-v2-field">服务器地址
        <input required type="url" value={serverUrl} placeholder="https://同步服务器" disabled={busy} onChange={(e) => setServer(e.target.value)} />
      </label>
      <label className="asaba-v2-field">用户名
        <input required value={username} autoComplete="username" disabled={busy} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="asaba-v2-field">密码（已登录时留空）
        <input type="password" value={password} autoComplete="current-password" disabled={busy} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <label><input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)} /> 启用手机轻协同</label>
      <Button size="small" type="submit" variant="primary" disabled={busy}>保存设置</Button>
    </form>
    {status && <div className="asaba-v2-card-meta">
      <p>上次拉取 {time(status.lastPulledAt)}</p>
      <p>上次推送 {time(status.lastSnapshotAt)}</p>
    </div>}
    <div className="asaba-v2-card-actions">
      <Button size="small" variant="secondary" disabled={!ready || busy} onClick={() => void run(async () => {
        const items = await asabaMobileBridgeApi.pull();
        setStatus(await asabaMobileBridgeApi.status());
        onNotice(items.length ? `拉取到 ${items.length} 条待整理收件。` : "手机收件箱暂无待整理记录。");
      })}>立即拉取收件箱</Button>
      <Button size="small" variant="secondary" disabled={!ready || busy} onClick={() => void run(async () => {
        setStatus(await asabaMobileBridgeApi.push());
        onNotice("随身快照已推送。");
      })}>推送随身快照</Button>
      <Button size="small" variant="ghost" disabled={!mobileUrl || busy} onClick={() => copy(mobileUrl, "手机访问地址已复制。")}>复制手机地址</Button>
    </div>
    {ready && <section className="asaba-v2-soft-box">
      <h3 className="asaba-v2-card-title">MacroDroid 与快捷指令口令</h3>
      <form className="asaba-v2-card-actions" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const { token, ...entry } = await asabaMobileBridgeApi.createToken(label.trim());
          setTokens((current) => [entry, ...current]);
          setNewToken(token);
          setLabel("");
        });
      }}>
        <label className="asaba-v2-field">口令名称<input required value={label} maxLength={48} disabled={busy} onChange={(e) => setLabel(e.target.value)} /></label>
        <Button size="small" variant="secondary" type="submit" disabled={busy}>生成口令</Button>
      </form>
      {newToken && <div className="asaba-v2-soft-box">
        <p className="asaba-v2-card-meta">新口令只显示这一次。</p>
        <code style={{ overflowWrap: "anywhere" }}>{newToken}</code>
        <div className="asaba-v2-card-actions">
          <Button size="small" variant="secondary" disabled={busy} onClick={() => copy(newToken, "投递口令已复制。")}>复制口令</Button>
          <Button size="small" variant="ghost" onClick={() => setNewToken(null)}>隐藏口令</Button>
        </div>
      </div>}
      {tokens.map((token) => <div className="asaba-v2-ambient-row" key={token.id}>
        <span>{token.label} · {token.revokedAt ? "已吊销" : `上次使用 ${time(token.lastUsedAt)}`}</span>
        {!token.revokedAt && <Button size="small" variant="ghost" disabled={busy} onClick={() => {
          if (!window.confirm(`吊销「${token.label}」？`)) return;
          void run(async () => {
            await asabaMobileBridgeApi.revokeToken(token.id);
            setNewToken(null);
            setTokens((await asabaMobileBridgeApi.listTokens()).tokens);
          });
        }}>吊销</Button>}
      </div>)}
      <details>
        <summary>MacroDroid 自动记账模板</summary>
        <p>微信或支付宝通知包含「支付成功」「已付款」或「消费」时，发起下面的 HTTP 请求。</p>
        <pre className="asaba-v2-prewrap" style={{ overflowWrap: "anywhere" }}>{macroTemplate(status?.serverUrl ?? "")}</pre>
        <Button size="small" variant="secondary" disabled={busy} onClick={() => copy(macroTemplate(status?.serverUrl ?? ""), "请求模板已复制。")}>复制请求模板</Button>
      </details>
    </section>}
  </article>;
}
