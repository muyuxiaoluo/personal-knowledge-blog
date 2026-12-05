const APP = "/mobile/";
const SHELL = [APP, ...["app.mjs", "style.css", "manifest.json", "icon-192.png", "icon-512.png"].map((file) => APP + file)];
const CACHE = "asaba-mobile-shell-v2";
const SHARE_CACHE = "asaba-mobile-share-v1";
const SHARE_META = APP + "__shared_meta__";
const SHARE_IMAGE = APP + "__shared_image__";

if (typeof document === "undefined") {
  self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys
      .filter((name) => name.startsWith("asaba-mobile-shell-") && name !== CACHE)
      .map((name) => caches.delete(name)))).then(() => self.clients.claim()));
  });
  self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    if (event.request.method === "POST" && url.pathname === APP + "share-target") {
      event.respondWith(receiveShare(event.request));
      return;
    }
    if (event.request.method !== "GET" || !SHELL.includes(url.pathname)) return;
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then((cache) => cache.match(url.pathname))));
  });
} else {
  start();
}

function withShareCache(action) {
  const perform = async () => action(await caches.open(SHARE_CACHE));
  return navigator.locks ? navigator.locks.request(SHARE_CACHE, perform) : perform();
}

async function receiveShare(request) {
  const form = await request.formData();
  const meta = Object.fromEntries(["title", "text", "url"].map((key) => {
    const value = form.get(key);
    return [key, typeof value === "string" ? value : ""];
  }));
  const image = form.getAll("image").find((value) => value instanceof File && value.size > 0 && value.type.startsWith("image/"));
  await withShareCache(async (cache) => {
    if (image) await cache.put(SHARE_IMAGE, new Response(image));
    else await cache.delete(SHARE_IMAGE);
    await cache.put(SHARE_META, Response.json(meta));
  });
  return Response.redirect(new URL(APP + "?shared=1", request.url), 303);
}

function start() {
  const $ = (id) => document.getElementById(id);
  const tag = (name, text, className) => {
    const node = document.createElement(name);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const read = (key) => {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  };
  const store = (key, value) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch { /* Browser storage can be unavailable. */ }
  };
  const SESSION = "asaba-mobile-session";
  const DEVICE = "asaba-mobile-device";
  const labels = { meal: "餐食", expense: "记一笔", note: "随记", link: "链接" };
  const statusText = { pending: "待电脑收件", ingested: "已整理", archived: "已归档" };
  const deviceId = read(DEVICE) || "asaba-mobile-" + crypto.randomUUID();
  store(DEVICE, deviceId);
  let session = read(SESSION);
  let access = null;
  let refreshing = null;
  let tab = "capture";
  let photo = null;
  let captureId = null;
  let chat = [];
  let stream = null;
  let photoRequest = 0;
  const snapshotKey = (username) => "asaba-mobile-snapshot:" + username;

  function notice(text = "") {
    $("notice").textContent = text;
    $("notice").hidden = !text;
  }

  async function errorMessage(response) {
    const body = await response.json().catch(() => null);
    return body?.error || `请求未完成（${response.status}）。`;
  }

  function remember(login) {
    access = { token: login.accessToken, expiry: Date.parse(login.expiresAt) };
    session = { username: login.username, refreshToken: login.refreshToken };
    store(SESSION, session);
  }

  function clearSession() {
    if (session?.username) store(snapshotKey(session.username), null);
    access = null;
    session = null;
    stream?.abort();
    chat = [];
    $("messages").replaceChildren();
    $("recent").replaceChildren();
    $("snapshot-details").replaceChildren();
    $("deposit").reset();
    $("question").reset();
    setPhoto(null);
    store(SESSION, null);
    renderSession();
  }

  function select(view) {
    tab = view;
    notice();
    for (const button of $("tabs").querySelectorAll("[data-view]")) {
      const selected = button.dataset.view === view;
      $(button.dataset.view).hidden = !selected;
      if (selected) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    if (view === "snapshot") void snapshot();
    if (view === "capture") void recent();
  }

  function renderSession() {
    $("login").hidden = Boolean(session);
    $("workspace").hidden = !session;
    $("tabs").hidden = !session;
    $("logout").hidden = !session;
  }

  async function refresh() {
    if (!session?.refreshToken) throw new Error("请先登录。");
    const original = session;
    const perform = async (retried = false) => {
      const shared = read(SESSION);
      const source = shared?.username === original.username ? shared : original;
      const response = await fetch("/v3/auth/refresh", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: source.refreshToken }),
      });
      if (session !== original) throw new Error("账户已切换。");
      if (response.status === 401) {
        const latest = read(SESSION);
        if (!retried && latest?.username === original.username && latest.refreshToken !== source.refreshToken) {
          return perform(true);
        }
        clearSession();
        throw new Error("登录已过期，请重新登录。");
      }
      if (!response.ok) throw new Error(await errorMessage(response));
      const next = await response.json();
      if (session !== original) throw new Error("账户已切换。");
      remember(next);
      return access.token;
    };
    return navigator.locks ? navigator.locks.request("asaba-mobile-refresh", () => perform()) : perform();
  }

  async function token() {
    if (access?.expiry > Date.now() + 30_000) return access.token;
    refreshing ??= refresh().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function api(path, options = {}) {
    const send = async () => fetch(path, {
      ...options,
      headers: { Authorization: `Bearer ${await token()}`, ...(options.headers ?? {}) },
      cache: "no-store",
    });
    let response = await send();
    if (response.status === 401) {
      await response.body?.cancel();
      access = null;
      response = await send();
    }
    if (!response.ok) throw new Error(await errorMessage(response));
    return response;
  }

  function json(method, data) {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
  }

  async function busy(button, action) {
    button.disabled = true;
    try { await action(); }
    catch (error) { if (error.name !== "AbortError") notice(error.message || "请求未完成。"); }
    finally { button.disabled = false; }
  }

  $("login").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void busy(event.submitter, async () => {
      notice();
      const response = await fetch("/v1/auth/login", json("POST", { username: form.get("username").trim(), password: form.get("password"), deviceId }));
      if (!response.ok) throw new Error(await errorMessage(response));
      remember(await response.json());
      $("login").reset();
      renderSession();
      select("capture");
      await consumeShared();
    });
  });
  $("logout").addEventListener("click", () => {
    void busy($("logout"), async () => {
      const previous = session;
      clearSession();
      notice();
      if (previous?.refreshToken) {
        await fetch("/v3/auth/logout", json("POST", { refreshToken: previous.refreshToken })).catch(() => undefined);
      }
    });
  });
  $("tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-view]");
    if (button) select(button.dataset.view);
  });

  function setPhoto(next) {
    if (next === null) photoRequest++;
    photo = next;
    captureId = null;
    $("picture").hidden = !next;
    $("remove-picture").hidden = !next;
    if (next) $("picture").src = next;
    else $("picture").removeAttribute("src");
  }

  async function compress(file) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = objectUrl;
      await img.decode();
      const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.82);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function consumeShared() {
    if (!session || !("caches" in window)) return;
    const shared = await withShareCache(async (cache) => {
      const meta = await cache.match(SHARE_META);
      const image = await cache.match(SHARE_IMAGE);
      if (!session) return null;
      await Promise.all([cache.delete(SHARE_META), cache.delete(SHARE_IMAGE)]);
      return { meta, image };
    });
    if (!shared || !session) return;
    if (new URLSearchParams(location.search).has("shared")) history.replaceState(null, "", APP);
    if (!shared.meta && !shared.image) return;

    const { title = "", text = "", url = "" } = shared.meta ? await shared.meta.json() : {};
    const message = [...new Set([title, text, url].map((value) => value.trim()).filter(Boolean))].join("\n");
    const request = ++photoRequest;
    let result = null;
    let imageFailed = false;
    if (shared.image) {
      try { result = await compress(await shared.image.blob()); }
      catch { imageFailed = true; }
    }
    if (!session || request !== photoRequest) return;
    const form = $("deposit");
    if (message) {
      form.elements.namedItem("text").value = message;
      captureId = null;
    }
    if (result) {
      setPhoto(result);
      form.elements.namedItem("kind").value = "meal";
    } else if (!shared.image && (url.trim() || /https?:\/\/\S+/i.test(message))) {
      form.elements.namedItem("kind").value = "link";
    }
    if (imageFailed) notice("分享的图片无法读取，请重新选择。");
    else if (result || message) notice("已接收分享内容，确认后点击投递");
  }

  for (const id of ["camera", "photo"]) $(id).addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const request = ++photoRequest;
    try {
      const result = await compress(file);
      if (request === photoRequest) setPhoto(result);
    } catch {
      if (request === photoRequest) notice("图片无法读取，请重新选择。");
    }
  });
  $("remove-picture").addEventListener("click", () => setPhoto(null));
  $("deposit").addEventListener("input", () => { captureId = null; });
  $("deposit").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void busy(event.submitter, async () => {
      const text = form.get("text").trim();
      if (!text && !photo) throw new Error("请填写内容或添加图片。");
      captureId ??= crypto.randomUUID();
      await api("/v4/inbox/items", json("POST", {
        clientId: captureId, kind: form.get("kind"), source: "pwa", text,
        ...(photo ? { imageBase64: photo.split(",", 2)[1], imageMimeType: "image/jpeg" } : {}),
      }));
      $("deposit").reset();
      setPhoto(null);
      notice("已投递到手机收件箱。");
      await recent();
    });
  });

  function time(value) {
    if (!value) return "";
    return new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  async function recent() {
    if (!session) return;
    const account = session.username;
    try {
      const { items } = await (await api("/v4/inbox/items?limit=20")).json();
      if (session?.username !== account) return;
      $("recent").replaceChildren(...(items.length ? items.map((item) => {
        const row = tag("li");
        const head = tag("div", null, "row");
        head.append(tag("strong", labels[item.kind]), tag("span", statusText[item.status], "status"), tag("time", time(item.createdAt)));
        row.append(head, tag("p", item.text || "图片投递", "item-text"));
        return row;
      }) : [tag("li", "还没有投递。", "muted")]));
    } catch (error) { if (tab === "capture") notice(error.message); }
  }
  $("refresh-items").addEventListener("click", () => void busy($("refresh-items"), recent));

  function renderSnapshot(value, cached) {
    const data = value?.payload;
    $("snapshot-time").textContent = data ? `${cached ? "离线缓存 · " : "更新于 "}${time(value.updatedAt)}` : "电脑还没有推送随身快照。";
    const projects = Array.isArray(data?.projects) ? data.projects.filter((item) => item && typeof item.title === "string") : [];
    const actions = Array.isArray(data?.actions) ? data.actions.filter((item) => item && typeof item.title === "string") : [];
    const sections = [
      ["正在推进", projects.filter((item) => item.workspaceKind !== "maintenance")],
      ["长期维护", projects.filter((item) => item.workspaceKind === "maintenance")],
      ["今日顺手待办", actions],
    ];
    const nodes = sections.filter(([, items]) => items?.length).map(([heading, items]) => {
      const box = tag("section", null, "stack");
      box.append(tag("h3", heading));
      const list = tag("ul");
      for (const item of items) {
        const row = tag("li");
        row.append(tag("strong", item.title));
        if (item.checkpoint) row.append(tag("p", item.checkpoint, "item-text"));
        if (item.staleDays >= 3) row.append(tag("p", `已 ${item.staleDays} 天未更新`, "muted"));
        list.append(row);
      }
      box.append(list);
      return box;
    });
    $("snapshot-details").replaceChildren(...nodes);
  }

  async function snapshot() {
    if (!session) return;
    const account = session.username;
    const key = snapshotKey(account);
    const cached = read(key);
    renderSnapshot(cached, true);
    try {
      const value = await (await api("/v4/mobile/snapshot")).json();
      if (session?.username !== account) return;
      store(key, value);
      renderSnapshot(value, false);
    } catch (error) {
      if (!cached && tab === "snapshot") notice(error.message);
    }
  }
  $("refresh-snapshot").addEventListener("click", () => void busy($("refresh-snapshot"), snapshot));

  async function readChat(response, onDelta) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error("对话连接中断，请重试。");
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          const frame = JSON.parse(line.slice(5));
          if (frame.error) throw new Error(frame.error);
          if (frame.done) return;
          if (frame.delta) onDelta(frame.delta);
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  $("question").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("question").elements.question;
    const content = input.value.trim();
    if (!content || stream) return;
    void busy(event.submitter, async () => {
      notice();
      const owner = stream = new AbortController();
      const question = tag("article", null, "message user");
      question.append(tag("p", content));
      const reply = tag("article", null, "message");
      const paragraph = tag("p", "正在思考…");
      reply.append(paragraph);
      $("messages").append(question, reply);
      input.value = "";
      let answer = "";
      const turn = { role: "user", content };
      try {
        const response = await api("/v4/mobile/chat", {
          ...json("POST", { messages: [...chat, turn].slice(-12) }), signal: owner.signal,
        });
        await readChat(response, (delta) => { answer += delta; paragraph.textContent = answer; });
        if (!answer) { paragraph.textContent = "浅羽没有返回内容。"; return; }
        chat = [...chat, turn, { role: "assistant", content: [...answer].slice(0, 4000).join("") }].slice(-12);
        const forward = tag("button", "转投桌面收件箱", "quiet");
        forward.type = "button";
        const clientId = crypto.randomUUID();
        forward.addEventListener("click", () => void busy(forward, async () => {
          await api("/v4/inbox/items", json("POST", {
            source: "pwa", kind: "note", clientId, text: [...answer].slice(0, 8000).join(""),
          }));
          forward.textContent = "已转投";
          notice("已转投桌面收件箱。");
        }));
        reply.append(forward);
      } catch (error) {
        if (!owner.signal.aborted) {
          paragraph.textContent = answer ? answer + "\n\n（对话中断）" : error.message;
          input.value ||= content;
          throw error;
        }
      } finally { if (stream === owner) stream = null; }
    });
  });

  renderSession();
  if (session) {
    select("capture");
    void consumeShared().catch(() => notice("暂时无法读取分享内容。"));
  }
  if ("serviceWorker" in navigator) void navigator.serviceWorker.register(APP + "app.mjs", { type: "module" }).catch(() => {});
}
