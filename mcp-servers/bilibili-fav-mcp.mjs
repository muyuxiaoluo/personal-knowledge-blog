import { boundedInteger, choice, clip, serveStdio, tool } from "./_mcp-stdio.mjs";

const API = "https://api.bilibili.com";
const REFERER = "https://www.bilibili.com/";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_OLDEST_PAGES = 100;
const BV = /^BV[0-9A-Za-z]{10}$/;
const sessdata = process.env.BILI_SESSDATA?.trim() || "";
const validCookie = sessdata && !/[\x00-\x20\x7f;"\\]/.test(sessdata);

function redact(text) {
  return sessdata ? text.replaceAll(sessdata, "[凭据已隐藏]") : text;
}

function numericId(value, label) {
  if (typeof value !== "string" || !/^\d{1,20}$/.test(value) || !/[1-9]/.test(value)) {
    throw new Error(`${label} 必须是纯数字 ID。`);
  }
  return value;
}

function userId(mid) {
  const value = mid ?? process.env.BILI_UID?.trim();
  if (!value) throw new Error("请在 MCP 设置中填写 BILI_UID，或在本次请求中传入 mid。");
  return numericId(value, "mid / BILI_UID");
}

async function fetchJson(url, authenticated = false) {
  const headers = { "User-Agent": USER_AGENT, Referer: REFERER };
  if (authenticated && validCookie) headers.Cookie = `SESSDATA=${sessdata}`;
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(12_000), redirect: "error" });
  } catch {
    throw new Error("B 站请求无法连接或已超时。");
  }
  if (!response.ok) throw new Error(`B 站服务返回 HTTP ${response.status}。`);
  try { return await response.json(); } catch { throw new Error("B 站服务返回了无效数据。"); }
}

async function api(endpoint, params) {
  const url = new URL(endpoint, API);
  url.search = new URLSearchParams(params).toString();
  const body = await fetchJson(url, true);
  if (body?.code !== 0 || !body.data) {
    if (body?.code === -101) throw new Error("B 站要求登录，请在 MCP 设置中配置可用的 BILI_SESSDATA。");
    const code = Number.isSafeInteger(body?.code) ? `（${body.code}）` : "";
    throw new Error(`B 站接口未返回所需数据${code}。`);
  }
  return body.data;
}

async function folders(mid) {
  const data = await api("/x/v3/fav/folder/created/list-all", { up_mid: userId(mid) });
  return (data.list ?? []).map((entry) => ({
    id: String(entry.id), title: entry.title, mediaCount: entry.media_count,
    isPublic: typeof entry.attr === "number" ? (entry.attr & 1) === 0 : null,
  }));
}

function favoriteTime(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const date = new Date(raw * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function video(item) {
  return {
    bvid: item.bvid, title: item.title, upName: item.upper?.name ?? null, durationSec: item.duration ?? null,
    intro: clip(item.intro, 160), favTime: favoriteTime(item.fav_time),
    url: BV.test(item.bvid ?? "") ? `https://www.bilibili.com/video/${item.bvid}` : null,
  };
}

async function favoritePage(mediaId, page, pageSize, keyword = "") {
  return api("/x/v3/fav/resource/list", {
    media_id: mediaId, pn: String(page), ps: String(pageSize), keyword, order: "mtime",
  });
}

function knownPages(data, pageSize, keyword = "") {
  if (data.has_more === false) return 1;
  const total = keyword ? data.total : data.info?.media_count;
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  return Math.ceil(total / pageSize);
}

async function listFavoriteItems({ mediaId, page, pageSize, keyword = "", sort }) {
  mediaId = numericId(mediaId, "mediaId");
  page = boundedInteger(page, 1, 1, Number.MAX_SAFE_INTEGER);
  pageSize = boundedInteger(pageSize, 20, 1, 20);
  sort = choice(sort, "newest", ["newest", "oldest_dusty"]);
  if (typeof keyword !== "string") throw new Error("keyword 须为字符串。");
  if (sort === "newest") {
    const data = await favoritePage(mediaId, page, pageSize, keyword);
    return { mediaId, page, sort, items: (data.medias ?? []).map(video), hasMore: data.has_more === true };
  }
  const first = await favoritePage(mediaId, 1, pageSize, keyword);
  const pages = knownPages(first, pageSize, keyword);
  if (pages === null || pages > MAX_OLDEST_PAGES) {
    const data = page === 1 ? first : await favoritePage(mediaId, page, pageSize, keyword);
    return {
      mediaId, page, sort: "newest", items: (data.medias ?? []).map(video), hasMore: data.has_more === true,
      sortNote: "当前结果无法定位末页，按最近收藏顺序返回。",
    };
  }
  const sourcePage = pages - page + 1;
  const rows = sourcePage <= 0 ? [] : sourcePage === 1 ? first.medias : (await favoritePage(mediaId, sourcePage, pageSize, keyword)).medias;
  return { mediaId, page, sort, items: [...(rows ?? [])].reverse().map(video), hasMore: sourcePage > 1 };
}

async function pickDusty({ mediaId, count, minDays = 30 }) {
  count = boundedInteger(count, 3, 1, 5);
  if (!Number.isSafeInteger(minDays) || minDays < 1) throw new Error("minDays 必须为正整数。");
  const id = mediaId === undefined ? (await folders()).find((folder) => folder.mediaCount > 0)?.id : numericId(mediaId, "mediaId");
  if (!id) return { items: [], note: "当前账号没有可采样的非空收藏夹。" };
  const pageSize = 20;
  const first = await favoritePage(id, 1, pageSize);
  const pages = knownPages(first, pageSize);
  if (pages === null) return { mediaId: id, items: [], note: "收藏夹页数未知，暂无法定位较早的收藏。" };
  const sourcePages = Array.from({ length: Math.min(3, pages) }, (_, offset) => pages - offset);
  const samples = await Promise.all(sourcePages.map((page) => page === 1 ? first : favoritePage(id, page, pageSize)));
  const cutoff = Date.now() / 1000 - minDays * 86400;
  const unique = new Map(samples.flatMap((page) => page.medias ?? [])
    .filter((item) => typeof item.bvid === "string" && BV.test(item.bvid) && item.title !== "已失效视频"
      && item.attr !== 9 && Number.isFinite(item.fav_time) && item.fav_time > 0 && item.fav_time < cutoff)
    .map((item) => [item.bvid, item]));
  const candidates = [...unique.values()];
  const items = [];
  while (items.length < count && candidates.length) {
    const [item] = candidates.splice(Math.floor(Math.random() * candidates.length), 1);
    items.push(video(item));
  }
  return { mediaId: id, minDays, items };
}

function subtitleUrl(raw) {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || ![".hdslb.com", ".bilibili.com"].some((suffix) => url.hostname.endsWith(suffix))) return null;
    return url;
  } catch {
    return null;
  }
}

function chineseSubtitle(track) {
  return /(?:^|-)zh(?:-|$)/i.test(track?.lan ?? "") || /中文|汉语|漢語/.test(track?.lan_doc ?? "");
}

async function subtitles(bvid, cid) {
  if (!sessdata) return { subtitleStatus: "未配置 BILI_SESSDATA，未尝试读取字幕。" };
  if (!validCookie) return { subtitleStatus: "BILI_SESSDATA 格式有误，未尝试读取字幕。" };
  if (!cid) return { subtitleStatus: "视频未返回可用的 cid。" };
  const params = { bvid, cid: String(cid) };
  let failed = false;
  for (const endpoint of ["/x/player/wbi/v2", "/x/player/v2"]) {
    try {
      const data = await api(endpoint, params);
      const tracks = Array.isArray(data.subtitle?.subtitles) ? data.subtitle.subtitles : [];
      const track = tracks.find((item) => chineseSubtitle(item) && subtitleUrl(item.subtitle_url));
      if (!track) continue;
      const payload = await fetchJson(subtitleUrl(track.subtitle_url));
      const lines = Array.isArray(payload?.body) ? payload.body : [];
      const subtitle = clip(lines.map((line) => typeof line.content === "string" ? line.content.trim() : "")
        .filter(Boolean).join("\n"), 6000);
      if (subtitle) return { subtitleStatus: "已读取中文字幕。", subtitle };
    } catch {
      failed = true;
    }
  }
  return { subtitleStatus: failed ? "字幕接口或字幕文件读取未完成，当前无可用字幕。" : "当前视频没有可用的中文字幕。" };
}

async function videoDigest({ bvid }) {
  if (typeof bvid !== "string" || !BV.test(bvid)) throw new Error("bvid 格式无效，应为 BV 后接十位字母或数字。");
  const data = await api("/x/web-interface/view", { bvid });
  const pages = (data.pages ?? []).slice(0, 20).map((page) => ({ cid: page.cid, title: page.part }));
  const cid = data.cid ?? pages[0]?.cid ?? null;
  return {
    bvid, title: data.title, upName: data.owner?.name ?? null, durationSec: data.duration ?? null,
    intro: data.desc ?? "", pages, cid, url: `https://www.bilibili.com/video/${bvid}`,
    ...await subtitles(bvid, cid),
  };
}

const readonly = { openWorldHint: true };
const string = { type: "string" };
const integer = { type: "integer" };
const tools = [
  tool("bili_list_folders", "读取指定或默认 B 站用户的收藏夹列表。", { mid: string }, ({ mid }) => folders(mid), readonly),
  tool("bili_list_fav_items", "分页读取收藏视频，也可在可定位末页时查看最早的收藏。", {
    mediaId: string, page: integer, pageSize: integer, keyword: string, sort: { ...string, enum: ["newest", "oldest_dusty"] },
  }, listFavoriteItems, { ...readonly, required: ["mediaId"] }),
  tool("bili_pick_dusty_videos", "从较早的收藏中随机选取有效且达到指定收藏天数的视频。", {
    mediaId: string, count: integer, minDays: integer,
  }, pickDusty, readonly),
  tool("bili_get_video_digest", "读取视频简介、分 P 元数据与可访问的中文字幕。", { bvid: string }, videoDigest, {
    ...readonly, required: ["bvid"],
  }),
];

await serveStdio("bilibili-fav", tools, { redact });
