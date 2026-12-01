import { invoke } from "@tauri-apps/api/core";

export type McpTrustPolicy = "strict" | "trust_readonly_annotations";
export type McpToolPolicy = "auto_readonly" | "confirm" | "disabled";
type Pairs = Record<string, string>;
export type McpTransport =
  | { type: "stdio"; command: string; args: string[]; cwd: string | null; env: Pairs; secretEnvKeys: string[] }
  | { type: "streamable_http"; url: string; headers: Pairs; secretHeaderKeys: string[] };

export type McpServerConfig = {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
  trustPolicy: McpTrustPolicy;
  toolOverrides: Record<string, McpToolPolicy>;
};

export type McpServerView = {
  config: McpServerConfig;
  connected: boolean;
  lastError: string | null;
  secretKeyNames: string[];
  tools: { name: string; title: string | null; description: string; effectivePolicy: McpToolPolicy }[];
};

export type McpPresetView = {
  config: McpServerConfig;
  summary: string;
  available: boolean;
  hint: string | null;
};

export const asabaMcpApi = {
  list: () => invoke<McpServerView[]>("asaba_mcp_list_servers"),
  presets: () => invoke<McpPresetView[]>("asaba_mcp_builtin_presets"),
  save: (config: McpServerConfig, secrets?: Pairs) => invoke<McpServerView>("asaba_mcp_save_server", { config, secrets }),
  delete: (serverId: string) => invoke<void>("asaba_mcp_delete_server", { serverId }),
  refresh: (serverId: string) => invoke<McpServerView>("asaba_mcp_refresh_server", { serverId }),
  setPolicy: (serverId: string, toolName: string, policy: McpToolPolicy | null) =>
    invoke<McpServerView>("asaba_mcp_set_tool_policy", { serverId, toolName, policy }),
};
