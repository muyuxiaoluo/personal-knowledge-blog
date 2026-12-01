import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { rainVerdict } from "../../app/dashboard-helpers";
import type { AiBriefSnapshot, DashboardCache, DashboardFetchResult, DashboardLocation, WeatherSnapshot } from "../../app/dashboard-types";
import type { DashboardRepository } from "../../app/data/dashboard-repository";
import type { HealthRepository } from "../../app/data/health-repository";
import { localDate } from "../../app/date-helpers";
import { desktopApi } from "../integrationApi";

const AI_KEY = "aihot:brief";

function isStale(cache: DashboardCache<unknown> | null, minutes: number, now: number) {
  return !cache || !(Date.parse(cache.expiresAt) > now && Date.parse(cache.fetchedAt) + minutes * 60_000 > now);
}

async function saveResult<T>(
  repository: DashboardRepository, key: string, cache: DashboardCache<T> | null, result: DashboardFetchResult<T>,
) {
  if (result.notModified && cache) {
    await repository.touchCache(key, result.fetchedAt, result.maxAgeSeconds);
  } else if (result.value) {
    await repository.saveCache(key, result.value, result.etag, result.fetchedAt, result.maxAgeSeconds);
  }
}

function weatherSummary(location: DashboardLocation | null, weather?: WeatherSnapshot) {
  if (!location) return "未配置城市或待刷新";
  if (!weather) return `${location.name} · 待刷新`;
  const rain = weather.daily?.find((day) => day.date === localDate())?.precipitationProbabilityMax ?? 0;
  const temp = weather.current?.temperature;
  const verdict = rainVerdict(weather);
  return [
    temp !== undefined ? `${Math.round(temp)}°C` : "",
    verdict.tone !== "unlikely" ? verdict.label : "",
    rain >= 40 ? `降水 ${rain}%` : "",
  ].filter(Boolean).join(" · ") || "已缓存";
}

export function useAsabaAmbientRefresh(
  repository: DashboardRepository, health: HealthRepository, active: boolean, revision: number, onNotice: (message: string) => void,
) {
  const [online, setOnline] = useState({
    weatherLine: "未缓存天气", aiBriefLead: "", aiBriefItems: [] as AiBriefSnapshot["items"], updatedAt: undefined as string | undefined,
  });
  const [sleepLine, setSleepLine] = useState("暂无近期睡眠");
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<{ done: Promise<void>; manual: boolean; checkRemote: boolean } | null>(null);

  const loadAmbient = useCallback(function load(manual = false, checkRemote = false): Promise<void> {
    const current = request.current;
    if (current) {
      if (manual ? !current.manual : checkRemote && !current.checkRemote && !current.manual) {
        return current.done.then(() => load(manual, checkRemote));
      }
      return current.done;
    }
    const operation = async () => {
      const healthRead = health.listDaily("", 7).then((logs) => {
        const sleep = logs.find((log) => (log.sleepMinutes ?? 0) > 0)?.sleepMinutes;
        const steps = logs.find((log) => (log.steps ?? 0) > 0)?.steps;
        setSleepLine(sleep ? `最近睡眠 ${(sleep / 60).toFixed(1)}h` : steps ? `最近步数 ${steps}` : "暂无近期睡眠");
      }).catch(() => {});
      try {
        const prefs = await repository.getPreferences();
        const location = prefs.modules.weather ? prefs.location : null;
        const weatherKey = location && `weather:${location.latitude.toFixed(4)}:${location.longitude.toFixed(4)}`;
        const readCaches = async () => {
          const [weather, ai] = await Promise.all([
            weatherKey ? repository.getCache<WeatherSnapshot>(weatherKey) : null,
            prefs.modules.aiHot ? repository.getCache<AiBriefSnapshot>(AI_KEY) : null,
          ]);
          const updatedAt = [weather?.fetchedAt, ai?.fetchedAt].filter((stamp): stamp is string =>
            Boolean(stamp && Number.isFinite(Date.parse(stamp)))).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
          setOnline({
            weatherLine: weatherSummary(location, weather?.value),
            aiBriefLead: ai?.value.daily?.lead || "",
            aiBriefItems: (ai?.value.items ?? []).slice(0, 3),
            updatedAt,
          });
          return { weather, ai };
        };
        const { weather, ai } = await readCaches();
        if ((!checkRemote && !manual) || !isTauri()) return;
        const now = Date.now();
        const refreshAiFully = Boolean(ai?.value.warnings?.length) || ai?.value.attribution?.url !== "https://aihot.news";
        const updates: Promise<string | undefined>[] = [];
        if (location && weatherKey && (manual || isStale(weather, 45, now))) {
          updates.push(desktopApi.dashboard.weather(location, weather?.etag ?? "")
            .then((result) => saveResult(repository, weatherKey, weather, result)).then(() => undefined));
        }
        if (prefs.modules.aiHot && (manual || refreshAiFully || isStale(ai, 30, now))) {
          updates.push(desktopApi.dashboard.aiBrief(manual || refreshAiFully ? "" : ai?.etag ?? "").then(async (result) => {
            await saveResult(repository, AI_KEY, ai, result);
            return result.value?.warnings?.join("；");
          }));
        }
        if (!updates.length) return;
        setRefreshing(true);
        const results = await Promise.allSettled(updates);
        await readCaches();
        if (manual) {
          const issues = results.flatMap((result) => result.status === "rejected"
            ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
            : result.value ? [result.value] : []);
          if (issues.length) onNotice(`速览部分内容暂无法刷新：${issues.join("；")}`);
        }
      } catch (error) {
        if (manual) onNotice(error instanceof Error ? error.message : String(error));
      } finally {
        setRefreshing(false);
        await healthRead;
      }
    };
    const done = operation().finally(() => { request.current = null; });
    request.current = { done, manual, checkRemote };
    return done;
  }, [repository, health, onNotice]);

  useEffect(() => {
    if (active) void loadAmbient(false, true);
  }, [active, revision, loadAmbient]);

  return { ambient: { ...online, sleepLine, refreshing }, loadAmbient };
}
