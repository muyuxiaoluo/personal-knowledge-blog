import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { isDeepSeekOfficial, loadAsabaProviderSettings, saveAsabaProviderSettings, type AsabaProviderSettings } from "../../app/asaba-provider-settings";
import type { ModelBalance } from "../../app/integration-types";
import { desktopApi } from "../integrationApi";

export function formatBalanceAmount(balance: ModelBalance | null) {
  if (!balance) return "未读取";
  if (!balance.available) return balance.message || "暂不可用";
  const prefix = balance.currency === "CNY" ? "¥" : balance.currency === "USD" ? "$" : `${balance.currency} `;
  return prefix + balance.amount;
}

export function useAsabaProvider(onNotice: (message: string) => void) {
  const [settings, setSettings] = useState(loadAsabaProviderSettings);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [balance, setBalance] = useState<ModelBalance | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const balanceRequest = useRef(0);
  const official = isDeepSeekOfficial(settings.apiBaseUrl);

  useEffect(() => {
    void invoke("asaba_heartbeat_sync_provider", {
      apiBaseUrl: settings.apiBaseUrl,
      model: settings.model || null,
    }).catch(() => {});
  }, [settings.apiBaseUrl, settings.model]);

  const refreshBalance = useCallback(async (silent = false) => {
    if (!official) return;
    const request = ++balanceRequest.current;
    setBalanceLoading(true);
    try {
      const value = await desktopApi.balances.deepseek();
      if (request === balanceRequest.current) setBalance(value);
    } catch (error) {
      if (!silent && request === balanceRequest.current) {
        onNotice(typeof error === "string" ? error : "无法读取 DeepSeek 余额。");
      }
    } finally {
      if (request === balanceRequest.current) setBalanceLoading(false);
    }
  }, [official, onNotice]);

  useEffect(() => {
    let active = true;
    void invoke<boolean>("asaba_provider_key_status", { apiBaseUrl: settings.apiBaseUrl }).then((configured) => {
      if (!active) return;
      setHasKey(configured);
      if (configured) void refreshBalance(true);
    }).catch(() => { if (active) setHasKey(null); });
    return () => { active = false; };
  }, [settings.apiBaseUrl, refreshBalance]);

  function save(next: AsabaProviderSettings) {
    const saved = saveAsabaProviderSettings(next);
    if (saved.apiBaseUrl !== settings.apiBaseUrl) {
      balanceRequest.current += 1;
      setBalance(null);
      setBalanceLoading(false);
      setHasKey(null);
    }
    setSettings(saved);
  }

  async function saveKey(value: string) {
    await invoke("asaba_provider_set_key", { apiBaseUrl: settings.apiBaseUrl, value });
    setHasKey(true);
    void refreshBalance(true);
  }

  return { settings, hasKey, balance, balanceLoading, official, refreshBalance, save, saveKey };
}
