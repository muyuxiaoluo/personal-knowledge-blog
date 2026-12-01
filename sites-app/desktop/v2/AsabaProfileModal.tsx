import { useEffect, useState } from "react";
import { asabaAgentApi, type AsabaMemorySnapshot } from "../asabaAgentApi";
import { Button } from "../DesktopControls";

type ProfileTab = "profile" | "memory";

type Props = {
  open: boolean;
  initialTab?: ProfileTab;
  onClose: () => void;
  onNotice: (msg: string) => void;
  onGuidedFill?: () => void;
};

const TABS = [
  { id: "profile", label: "个人档案 · profile.md" },
  { id: "memory", label: "浅羽手账 · memory.md" },
] as const;

const memoryDate = new Intl.DateTimeFormat("sv-SE", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function AsabaProfileModal({ open, initialTab = "profile", onClose, onNotice, onGuidedFill }: Props) {
  return open ? <ProfileEditor initialTab={initialTab} onClose={onClose} onNotice={onNotice} onGuidedFill={onGuidedFill} /> : null;
}

function ProfileEditor({ initialTab, onClose, onNotice, onGuidedFill }: Omit<Props, "open" | "initialTab"> & { initialTab: ProfileTab }) {
  const [tab, setTab] = useState(initialTab);
  const [profileText, setProfileText] = useState<string | null>(null);
  const [memory, setMemory] = useState<AsabaMemorySnapshot | null>(null);
  const [readErrors, setReadErrors] = useState<Partial<Record<ProfileTab, string>>>({});
  const [pending, setPending] = useState<"save" | "clear" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    let mounted = true;
    void asabaAgentApi.readProfile().then((markdown) => {
      if (mounted) setProfileText(markdown);
    }).catch((error: unknown) => {
      if (mounted) setReadErrors((current) => ({ ...current, profile: String(error) }));
    });
    void asabaAgentApi.readMemory().then((snapshot) => {
      if (mounted) setMemory(snapshot);
    }).catch((error: unknown) => {
      if (mounted) setReadErrors((current) => ({ ...current, memory: String(error) }));
    });
    return () => { mounted = false; };
  }, []);

  const isMemory = tab === "memory";
  const markdown = isMemory ? memory?.markdown ?? null : profileText;
  const label = isMemory ? "浅羽手账" : "个人档案";

  async function save() {
    if (markdown === null || pending) return;
    setPending("save");
    setConfirmClear(false);
    setFeedback("");
    try {
      if (isMemory) setMemory(await asabaAgentApi.writeMemory(markdown));
      else await asabaAgentApi.writeProfile(markdown);
      const message = `${label}已保存，浅羽下次对话会参考。`;
      setFeedback(message);
      onNotice(message);
    } catch (error) {
      setFeedback(String(error));
    } finally {
      setPending(null);
    }
  }

  async function clearMemory() {
    if (!memory || pending) return;
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setPending("clear");
    setConfirmClear(false);
    setFeedback("");
    try {
      setMemory(await asabaAgentApi.clearMemory());
      setFeedback("浅羽手账已清空。");
      onNotice("浅羽手账已清空。");
    } catch (error) {
      setFeedback(String(error));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="asaba-v2-modal-backdrop" role="presentation" onClick={() => { if (!pending) onClose(); }}>
      <section className="asaba-v2-card asaba-v2-modal" role="dialog" aria-modal="true"
        aria-label="档案与手账" onClick={(event) => event.stopPropagation()}>
        <header className="asaba-v2-card-head">
          <div className="asaba-v2-card-actions" role="group" aria-label="选择要编辑的记录" style={{ marginTop: 0 }}>
            {TABS.map(({ id, label }) => (
              <Button key={id} size="small" variant={tab === id ? "secondary" : "ghost"}
                aria-pressed={tab === id} style={{ borderRadius: 999 }} disabled={pending !== null}
                onClick={() => { setTab(id); setConfirmClear(false); setFeedback(""); }}>
                {label}
              </Button>
            ))}
          </div>
          <Button size="small" variant="ghost" iconOnly aria-label="关闭档案与手账"
            disabled={pending !== null} onClick={onClose}>×</Button>
        </header>
        <div className="asaba-v2-card-meta">
          {isMemory ? (
            <>
              <div>浅羽会在你离开电脑后的空闲时间自动整理近期状态、习惯与立过的 flag；你随时可以直接修改或删掉任何一行。</div>
              {memory && <div>{memory.updatedAt ? `上次更新：${memoryDate.format(new Date(memory.updatedAt))}` : "尚未记录"}</div>}
            </>
          ) : "不用频繁改动。填好学历、技术栈、求职方向和生活偏好，浅羽会在对话中参考。"}
        </div>
        <textarea
          aria-label={label}
          className="asaba-v2-profile-editor"
          rows={13}
          value={markdown ?? ""}
          disabled={markdown === null || pending !== null}
          placeholder={markdown === null ? readErrors[tab] ?? `正在读取${label}…` : undefined}
          onChange={(event) => {
            if (isMemory && memory) setMemory({ ...memory, markdown: event.target.value });
            else setProfileText(event.target.value);
            setFeedback("");
          }}
        />
        {feedback && <div className="asaba-v2-card-meta" role="status">{feedback}</div>}
        <footer className="asaba-v2-card-actions" style={{ justifyContent: "flex-end" }}>
          {!isMemory && onGuidedFill && (
            <Button size="small" variant="secondary" style={{ marginRight: "auto" }} disabled={pending !== null}
              onClick={onGuidedFill}>让浅羽边聊边帮我填</Button>
          )}
          {isMemory && (
            <div className="asaba-v2-card-actions" style={{ margin: "0 auto 0 0" }}>
              <Button size="small" variant="ghost" disabled={!memory || pending !== null}
                onClick={() => void clearMemory()}>
                {pending === "clear" ? "清空中…" : confirmClear ? "确认清空" : "清空手账"}
              </Button>
              {confirmClear && (
                <Button size="small" variant="ghost" onClick={() => setConfirmClear(false)}>取消清空</Button>
              )}
            </div>
          )}
          <Button size="small" variant="ghost" disabled={pending !== null} onClick={onClose}>取消</Button>
          <Button size="small" variant="primary" disabled={markdown === null || pending !== null} onClick={() => void save()}>
            {pending === "save" ? "保存中…" : isMemory ? "保存手账" : "保存个人档案"}
          </Button>
        </footer>
      </section>
    </div>
  );
}
