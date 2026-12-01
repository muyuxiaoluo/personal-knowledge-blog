import { invoke } from "@tauri-apps/api/core";

export type MobileBridgeStatus = {
  enabled: boolean;
  serverUrl: string;
  username: string;
  lastPulledAt: string | null;
  lastSnapshotAt: string | null;
  hasCredentials: boolean;
};

export type MobileInboxItem = {
  id: string;
  kind: "meal" | "expense" | "note" | "link";
  text: string;
  blobSha256: string | null;
  imageMimeType: string | null;
  source: "pwa" | "macrodroid" | "shortcut";
  createdAt: string;
};

export type MobileInboxChange = { items: MobileInboxItem[] } | { removed: string } | { config: MobileBridgeStatus };
type MobileImage = { kind: "image"; dataUrl: string; path: string; bytes: number };
export type MobileToken = { id: string; label: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };
export const MOBILE_INBOX_CHANGE = "asaba-mobile-inbox-change";
let configurationVersion = 0;

function publish(detail: MobileInboxChange) {
  window.dispatchEvent(new CustomEvent(MOBILE_INBOX_CHANGE, { detail }));
}

export const asabaMobileBridgeApi = {
  status: () => invoke<MobileBridgeStatus>("asaba_mobile_bridge_status"),
  async configure(config: Pick<MobileBridgeStatus, "enabled" | "serverUrl" | "username">, password?: string) {
    const result = await invoke<MobileBridgeStatus>("asaba_mobile_bridge_configure", { ...config, password });
    configurationVersion += 1;
    publish({ config: result });
    return result;
  },
  async pull() {
    const version = configurationVersion;
    const { items } = await invoke<{ kind: "list"; items: MobileInboxItem[] }>("asaba_mobile_inbox_pull", { mode: { kind: "list" } });
    if (version === configurationVersion) publish({ items });
    return items;
  },
  image: (id: string) => invoke<MobileImage>("asaba_mobile_inbox_pull", { mode: { kind: "image", id } }),
  bundle: (ids: string[], compactImages: Record<string, string>) =>
    invoke<{ kind: "bundle"; paths: string[] }>("asaba_mobile_inbox_pull", { mode: { kind: "bundle", ids, compactImages } }),
  async acknowledge(id: string, status: "ingested" | "archived", desktopRef?: string) {
    await invoke("asaba_mobile_inbox_ack", { id, status, desktopRef });
    publish({ removed: id });
  },
  push: () => invoke<MobileBridgeStatus>("asaba_mobile_snapshot_push"),
  listTokens: () => invoke<{ tokens: MobileToken[] }>("asaba_mobile_token_manage", { action: "list" }),
  createToken: (label: string) => invoke<MobileToken & { token: string }>("asaba_mobile_token_manage", { action: "create", label }),
  revokeToken: (id: string) => invoke<{ revoked: boolean }>("asaba_mobile_token_manage", { action: "revoke", id }),
};
