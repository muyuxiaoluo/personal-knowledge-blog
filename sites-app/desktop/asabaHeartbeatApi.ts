import { invoke } from "@tauri-apps/api/core";

export type AsabaHeartbeatItem = {
  id: string;
  kind: "morning" | "system_nudge" | "memory_updated" | "draft_suggestion" | "brief_pick";
  title: string;
  bubbleText: string;
  detailText: string;
  prompt: string | null;
  projectId: string | null;
  createdAt: string;
  dismissed: boolean;
};

export type AsabaHeartbeatOpen = Pick<AsabaHeartbeatItem, "prompt" | "projectId"> & { itemId: string };

export type AsabaHeartbeatStatus = {
  enabled: boolean;
  inbox: AsabaHeartbeatItem[];
  bubbleCountToday: number;
  idleCountToday: number;
  uptimeHours: number;
  memoryUsedPercent: number;
  systemDiskFreeGb: number;
};

export const asabaHeartbeatApi = {
  status: () => invoke<AsabaHeartbeatStatus>("asaba_heartbeat_status"),
  setEnabled: (enabled: boolean) => invoke<AsabaHeartbeatStatus>("asaba_heartbeat_set_enabled", { enabled }),
  dismiss: (itemId: string) => invoke<void>("asaba_heartbeat_dismiss", { itemId }),
};
