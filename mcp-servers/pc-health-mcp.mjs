import { execFile } from "node:child_process";
import { lstat, opendir, realpath, stat, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { boundedInteger, choice, clip, serveStdio, tool } from "./_mcp-stdio.mjs";

const execFileAsync = promisify(execFile);
const SCAN_MS = 8000;
const MAX_ENTRIES = 5000;
const CONTROL = { readOnlyHint: false, destructiveHint: true };
const PROTECTED = new Set([
  "system", "registry", "smss", "csrss", "wininit", "services", "lsass", "winlogon",
  "svchost", "dwm", "explorer", "fontdrvhost", "audiodg", "life-strategy-library",
]);
const EXECUTABLE = /\.(exe|com|msi|bat|cmd|ps1|vbs|js|scr|lnk)[ .]*$/i;

function requireWindows() {
  if (process.platform !== "win32") throw new Error("电脑体检工具目前仅支持 Windows。");
}

async function run(file, args, variables = {}) {
  try {
    const { stdout } = await execFileAsync(file, args, {
      shell: false, windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, ...variables },
    });
    return stdout.trim();
  } catch (error) {
    if (error.killed) throw new Error("Windows 命令超时。");
    const detail = clip(typeof error.stderr === "string" ? error.stderr.trim() : "", 240);
    throw new Error(detail ? `${file} 执行失败：${detail}` : `${file} 执行失败。`);
  }
}

function powershell(script, variables) {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], variables);
}

function mb(bytes) {
  return Math.round(bytes / (1024 * 1024) * 100) / 100;
}

const TOP_PROCESSES = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $sort = if ($env:ASABA_MCP_SORT -eq 'cpu') { 'CPU' } else { 'WorkingSet64' }
  $rows = @(Get-Process | Sort-Object -Property $sort -Descending |
    Select-Object -First ([int]$env:ASABA_MCP_LIMIT) Id, ProcessName, WorkingSet64, CPU, Path)
  ConvertTo-Json -InputObject $rows -Compress
`;

async function topProcesses({ sortBy, limit }) {
  requireWindows();
  sortBy = choice(sortBy, "memory", ["memory", "cpu"]);
  limit = boundedInteger(limit, 10, 1, 25);
  const rows = JSON.parse(await powershell(TOP_PROCESSES, { ASABA_MCP_SORT: sortBy, ASABA_MCP_LIMIT: String(limit) }));
  return rows.map((row) => ({
    pid: row.Id, name: row.ProcessName, memoryMB: mb(row.WorkingSet64),
    cpuSeconds: row.CPU == null ? null : Math.round(row.CPU * 100) / 100,
    path: clip(row.Path, 180) || null,
  }));
}

async function directory(input) {
  if (typeof input !== "string" || !/^[a-z]:[\\/]/i.test(input) || /[\u0000-\u001f\u007f"]/.test(input)) {
    throw new Error("请填写本机已存在的绝对目录路径。");
  }
  const resolved = await realpath(input).catch(() => null);
  if (!resolved || !/^[a-z]:[\\/]/i.test(resolved) || !(await stat(resolved)).isDirectory()) {
    throw new Error("目标须为本机已存在的目录。");
  }
  return resolved;
}

async function scanEntries(dir, budget, expired, consume) {
  if (expired()) return;
  let entries;
  try { entries = await opendir(dir); } catch { return; }
  for await (const entry of entries) {
    if (expired()) break;
    if (budget.remaining === 0) {
      budget.truncated = true;
      break;
    }
    budget.remaining -= 1;
    if (entry.isSymbolicLink()) continue;
    const target = path.join(dir, entry.name);
    const info = await lstat(target).catch(() => null);
    if (info && !info.isSymbolicLink() && !expired()) await consume(target, entry.name, info);
  }
}

async function diskHotspots({ target, customPath, limit }) {
  requireWindows();
  const start = Date.now();
  const destination = choice(target, "downloads", ["temp", "downloads", "user_profile"]);
  limit = boundedInteger(limit, 12, 1, 20);
  const root = customPath ?? { temp: tmpdir(), downloads: path.join(homedir(), "Downloads"), user_profile: homedir() }[destination];
  const expired = () => Date.now() - start >= SCAN_MS;
  const top = [];
  const scanBudget = { remaining: MAX_ENTRIES, truncated: false };
  let itemLimit = false;
  let resolved;
  const scan = async () => {
    resolved = await directory(root);
    await scanEntries(resolved, scanBudget, expired, async (targetPath, name, info) => {
      if (info.isFile()) {
        top.push({ name, bytes: info.size, kind: "file" });
      } else if (info.isDirectory()) {
        const total = { name, bytes: 0, kind: "directory" };
        top.push(total);
        const budget = { remaining: MAX_ENTRIES, truncated: false };
        const walk = (folder) => scanEntries(folder, budget, expired, async (entry, _name, stats) => {
          if (stats.isFile()) total.bytes += stats.size;
          else if (stats.isDirectory()) await walk(entry);
        });
        await walk(targetPath);
        itemLimit ||= budget.truncated;
      }
    });
  };
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(true), Math.max(0, SCAN_MS - (Date.now() - start))); });
  let timedOut;
  try {
    timedOut = await Promise.race([scan().then(() => expired()), timeout]);
  } finally {
    clearTimeout(timer);
  }
  return {
    directory: resolved ?? root,
    items: [...top].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
      .slice(0, limit).map(({ bytes, ...item }) => ({ ...item, bytes, sizeMB: mb(bytes) })),
    ...(timedOut ? { timeLimit: "已触发限时截断" } : {}),
    ...(itemLimit || scanBudget.truncated ? { itemLimit: "部分目录已达到 5000 项扫描上限" } : {}),
  };
}

const RECENT_ERRORS = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $filter = @{ LogName = @('Application', 'System'); Level = @(1, 2);
    StartTime = (Get-Date).AddHours(-[int]$env:ASABA_MCP_HOURS) }
  try { $events = @(Get-WinEvent -FilterHashtable $filter) }
  catch {
    if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound,*') { throw }
    $events = @()
  }
  $rows = @($events | Group-Object LogName, ProviderName, Id | Sort-Object Count -Descending |
    Select-Object -First ([int]$env:ASABA_MCP_LIMIT) | ForEach-Object {
      $latest = $_.Group | Sort-Object TimeCreated -Descending | Select-Object -First 1
      @{ logName = $latest.LogName; providerName = $latest.ProviderName; eventId = $latest.Id;
         count = $_.Count; latestAt = $latest.TimeCreated.ToString('o'); message = $latest.Message }
    })
  ConvertTo-Json -InputObject $rows -Compress
`;

async function recentErrors({ hours, limit }) {
  requireWindows();
  hours = boundedInteger(hours, 24, 1, 72);
  limit = boundedInteger(limit, 15, 1, 20);
  const rows = JSON.parse(await powershell(RECENT_ERRORS, { ASABA_MCP_HOURS: String(hours), ASABA_MCP_LIMIT: String(limit) }));
  return { hours, events: rows.map((row) => ({ ...row, message: clip(row.message?.replace(/\s+/g, " ").trim(), 240) })) };
}

const NETWORK_BATTERY = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $batteries = @(Get-CimInstance Win32_Battery | ForEach-Object {
    @{ name = $_.Name; percent = $_.EstimatedChargeRemaining; charging = $_.BatteryStatus -in @(6,7,8,9) }
  })
  $adapters = @(Get-NetAdapter | Where-Object Status -eq 'Up' |
    ForEach-Object { @{ name = $_.Name; linkSpeed = $_.LinkSpeed } })
  $ping = [System.Net.NetworkInformation.Ping]::new()
  try {
    $reply = $ping.Send('223.5.5.5', 2000)
    $latency = if ($reply.Status -eq 'Success') { $reply.RoundtripTime } else { $null }
  } catch { $latency = $null } finally { $ping.Dispose() }
  ConvertTo-Json -InputObject @{
    batteries = $batteries; adapters = $adapters; probe = '223.5.5.5'; latencyMs = $latency
  } -Depth 4 -Compress
`;

async function networkBattery() {
  requireWindows();
  const result = JSON.parse(await powershell(NETWORK_BATTERY));
  return { ...result, batteryStatus: result.batteries.length ? "检测到电池" : "无电池/台式机" };
}

function processKey(name) {
  return name.trim().replace(/\.exe$/i, "").toLowerCase();
}

const PROCESS_NAME = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  (Get-Process -Id ([int]$env:ASABA_MCP_PID)).ProcessName
`;

async function killProcess({ pid, processName }) {
  if (!Number.isInteger(pid) || pid <= 4 || pid > 2147483647 || pid === process.pid || pid === process.ppid) {
    throw new Error("PID 无效或指向 MCP 自身及其父进程。");
  }
  const claimed = typeof processName === "string" ? processKey(processName) : "";
  if (!claimed) throw new Error("请提供待结束进程的名称。");
  if (PROTECTED.has(claimed)) throw new Error("该进程受保护，禁止结束。");
  requireWindows();
  const actual = processKey(await powershell(PROCESS_NAME, { ASABA_MCP_PID: String(pid) }));
  if (PROTECTED.has(actual)) throw new Error("该进程受保护，禁止结束。");
  if (actual !== claimed) throw new Error("当前 PID 的进程名称不匹配，请重新查询。");
  await run("taskkill.exe", ["/PID", String(pid), "/F"]);
  return { pid, processName: actual, terminated: true };
}

async function cleanTemp({ minAgeHours }) {
  requireWindows();
  minAgeHours = boundedInteger(minAgeHours, 24, 1, 720);
  const configured = tmpdir();
  if ((await lstat(configured)).isSymbolicLink()) throw new Error("临时目录不能是符号链接。");
  const root = await directory(configured);
  if (root === path.parse(root).root) throw new Error("临时目录不能是盘符根目录。");
  let deletedCount = 0;
  let skippedCount = 0;
  let freedBytes = 0;
  const cutoff = Date.now() - minAgeHours * 3_600_000;
  for await (const entry of await opendir(root)) {
    try {
      const file = path.join(root, entry.name);
      const info = await lstat(file);
      if (entry.isSymbolicLink() || !info.isFile() || info.isSymbolicLink() || info.mtimeMs >= cutoff) {
        skippedCount += 1;
        continue;
      }
      await unlink(file);
      deletedCount += 1;
      freedBytes += info.size;
    } catch {
      skippedCount += 1;
    }
  }
  return { deletedCount, skippedCount, freedMB: mb(freedBytes) };
}

async function powerAction({ action, delayMinutes }) {
  requireWindows();
  switch (action) {
    case "lock": await run("rundll32.exe", ["user32.dll,LockWorkStation"]); break;
    case "sleep": await run("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]); break;
    case "shutdown_schedule":
      if (!Number.isInteger(delayMinutes) || delayMinutes < 5 || delayMinutes > 480) {
        throw new Error("关机延时须为 5 至 480 分钟的整数。");
      }
      await run("shutdown.exe", ["/s", "/t", String(delayMinutes * 60)]);
      return { action, delayMinutes };
    case "shutdown_cancel": await run("shutdown.exe", ["/a"]); break;
    default: throw new Error("电源操作不在允许的列表中。");
  }
  return { action, accepted: true };
}

// Pass the validated URL to the Windows file association API as data.
const OPEN_HTTPS = String.raw`
  $ErrorActionPreference = 'Stop'
  $start = [System.Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $env:ASABA_MCP_TARGET_URL
  $start.UseShellExecute = $true
  [void][System.Diagnostics.Process]::Start($start)
`;

async function openTarget({ target }) {
  if (typeof target !== "string" || !target || /[\u0000-\u001f\u007f"]/.test(target)) {
    throw new Error("只允许打开 HTTPS 网址或本机目录。");
  }
  if (/^https:\/\//i.test(target)) {
    let url;
    try { url = new URL(target); } catch { throw new Error("HTTPS 网址无效。"); }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || /['\\]/.test(target)) {
      throw new Error("HTTPS 网址无效。");
    }
    requireWindows();
    await powershell(OPEN_HTTPS, { ASABA_MCP_TARGET_URL: url.href });
    return { opened: url.href };
  }
  if (EXECUTABLE.test(target)) throw new Error("禁止打开可执行文件或脚本，只允许目录或 HTTPS 网址。");
  requireWindows();
  const dir = await directory(target);
  await run("explorer.exe", [dir]);
  return { opened: dir };
}

const integer = { type: "integer" };
const string = { type: "string" };
const tools = [
  tool("pc_top_processes", "按内存或累计 CPU 时间读取进程用量。", {
    sortBy: { ...string, enum: ["memory", "cpu"] }, limit: integer,
  }, topProcesses),
  tool("pc_disk_hotspots", "限时扫描本机目录的一级子项并按体积排序。", {
    target: { ...string, enum: ["temp", "downloads", "user_profile"] }, customPath: string, limit: integer,
  }, diskHotspots),
  tool("pc_recent_errors", "汇总近期 Windows Application 和 System 严重及错误日志。", {
    hours: integer, limit: integer,
  }, recentErrors),
  tool("pc_network_battery", "读取电池、启用网卡及一次基础连通延迟。", {}, networkBattery, { openWorldHint: true }),
  tool("pc_kill_process", "核对 PID 及名称后结束一个未受保护的进程。", {
    pid: integer, processName: string,
  }, killProcess, { ...CONTROL, required: ["pid", "processName"] }),
  tool("pc_clean_temp", "删除当前用户临时目录内早于指定时间的普通文件。", {
    minAgeHours: integer,
  }, cleanTemp, CONTROL),
  tool("pc_power_action", "请求锁屏、睡眠、定时关机或取消定时关机。", {
    action: { ...string, enum: ["lock", "sleep", "shutdown_schedule", "shutdown_cancel"] }, delayMinutes: integer,
  }, powerAction, { ...CONTROL, required: ["action"] }),
  tool("pc_open_target", "打开一个 HTTPS 网址或已存在的本机目录。", { target: string }, openTarget, {
    readOnlyHint: false, openWorldHint: true, required: ["target"],
  }),
];

await serveStdio("pc-health", tools);
