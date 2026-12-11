// Connects out to the bridge (bridge/server.js). The bridge owns the socket because a
// Safari service worker cannot listen; it can only dial.
const PORT = 18765;
// CIS_TOKEN comes from token.js (gitignored, loaded first by the manifest): any Safari
// extension has a safari-web-extension:// origin, so origin alone doesn't identify this one.

const startedAt = Date.now();

let ws;
let backoff = 1000;
// Shown by the toolbar popup.
let connectedAt = null;
// The last few commands, newest first; the tab title is filled in as soon as Safari answers.
const recent = [];
// What the bridge reports about itself ({sessions, bootedAt}); null until it says, or when gone.
let bridgeStatus = null;
// CIS_VERSION of the bundled content.js, so the popup shows which build Safari actually loaded.
let contentVersion = null;
fetch(chrome.runtime.getURL("content.js")).then((r) => r.text())
  .then((t) => { contentVersion = Number(t.match(/CIS_VERSION = (\d+)/)?.[1]) || null; })
  .catch(() => {});

function remember(method, params) {
  const entry = { method, at: Date.now(), tabId: params?.tabId ?? null, title: null };
  if (method === "computer" && params?.action) entry.method = `computer ${params.action}`;
  if (method === "tab" && params?.action) entry.method = `tab ${params.action}`;
  recent.unshift(entry);
  recent.splice(5);
  if (entry.tabId != null) chrome.tabs.get(entry.tabId).then((t) => { entry.title = t.title || t.url; }).catch(() => {});
}

function connect() {
  if (ws && ws.readyState <= WebSocket.OPEN) return;
  ws = new WebSocket(`ws://127.0.0.1:${PORT}/?token=${CIS_TOKEN}`);
  ws.onopen = () => {
    backoff = 1000;
    connectedAt = Date.now();
    ws.send(JSON.stringify({ type: "hello", startedAt, ua: navigator.userAgent }));
  };
  ws.onmessage = async (ev) => {
    const sock = ev.target;
    let id, method, params, type, sessions, bootedAt;
    try { ({ id, method, params, type, sessions, bootedAt } = JSON.parse(ev.data)); } catch { return; }
    // The bridge announces itself (and every relay join or leave) with a status message.
    if (type === "status") { bridgeStatus = { sessions, bootedAt }; return; }
    if (!method) return;
    remember(method, params);
    let reply;
    try {
      reply = { id, result: await handle(method, params ?? {}) };
    } catch (e) {
      reply = { id, error: String(e?.message ?? e) };
    }
    // The bridge may have gone while the call ran; send() on a closed socket throws.
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply));
  };
  ws.onclose = (ev) => {
    // A Reconnect from the popup may already have opened the replacement socket.
    if (ev.target === ws) { connectedAt = null; bridgeStatus = null; }
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 5000);
  };
}

// Tabs opened before the extension loaded have no content script, so load it first;
// content.js guards against running twice.
// A tab that is still loading (right after navigate) returns nothing from executeScript, so
// retry for a few seconds before giving up. Errors the page's own code raised are not retried.
const ACTING = new Set(["computer", "javascript", "history"]);
// A frame that never settles would otherwise hold the whole call until the bridge gives up; the
// 5s retry budget is only checked between attempts. javascript may legitimately run for a while.
const exec = (method, frameId, tabId, opts) => Promise.race([
  chrome.tabs.executeScript(tabId, opts),
  new Promise((_, rej) => setTimeout(() => rej(new Error("executeScript did not settle")), method === "javascript" ? 18000 : frameId ? 3000 : 6000)),
]);
// Tab activation is shared state: two calls that each "put the previous tab back" would restore
// each other's tab. One at a time.
let activation = Promise.resolve();
const exclusive = (fn) => { const run = activation.then(fn, fn); activation = run.catch(() => {}); return run; };
async function inPage(tabId, method, params, frameId, { retryMs = 5000 } = {}) {
  const code = `window.__cis.run(${JSON.stringify(method)}, ${JSON.stringify(params)})`;
  const deadline = Date.now() + retryMs;
  let last = "no result";
  let woke = false;
  for (;;) {
    try {
      const at = frameId ? { frameId } : {};
      await exec(method, frameId, tabId, { file: "content.js", ...at });
      // An acting call is sent once the page answers a probe, never re-sent: a click that
      // navigated the page also returns nothing, and a retry would click again on the new page.
      const ready = !ACTING.has(method) || (await exec(method, frameId, tabId, { code: "window.__cis && window.__cis.version", ...at }))[0];
      if (ready) {
        let r;
        try {
          [r] = await exec(method, frameId, tabId, { code, ...at });
        } catch (e) {
          if (!ACTING.has(method)) throw e;
          throw Object.assign(new Error(`${method} was sent but the page did not reply (${String(e?.message ?? e)}); it may have run, so check the page before repeating it`), { fromPage: true });
        }
        if (r?.error) throw Object.assign(new Error(r.error), { fromPage: true });
        if (r) return r.result;
        if (ACTING.has(method)) throw Object.assign(new Error(`${method} was sent but the page returned no reply (it may have navigated); check the page before repeating it`), { fromPage: true });
      }
      last = "no result";
    } catch (e) {
      if (e.fromPage) throw e;
      last = String(e?.message ?? e);
    }
    if (!woke && !frameId) {
      woke = true;
      if (await wakeIfUnloaded(tabId)) continue;
    }
    if (Date.now() + 250 >= deadline) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`tab ${tabId} did not accept the script (still loading or not scriptable): ${last}`);
}

// A tab Safari restored in the background has no web content yet: tabs.get reports its URL
// and status "complete", but it has no main frame, executeScript returns nothing, and
// tabs.reload does not load it (STP 27.0, 2026-10-13). Showing it for a moment makes Safari
// load it, and the load carries on after the previous tab is put back.
const wakeIfUnloaded = (tabId) => exclusive(() => wake(tabId));
async function wake(tabId) {
  if ((await allFrames(tabId)).length) return false;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.active) return false;
  const [prev] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  await chrome.tabs.update(tabId, { active: true });
  await new Promise((r) => setTimeout(r, 350));
  if (prev && prev.id !== tabId) await chrome.tabs.update(prev.id, { active: true }).catch(() => {});
  return true;
}

// Page tools reach the top frame only; the reading tools also visit each subframe so an app
// living in an iframe (iCloud Mail) is not invisible. Refs are per-frame memory, so subframe
// refs are tagged f<frameId>: and computer routes them back to that frame. A frame that will not take the
// script (sandboxed, still loading) is skipped: the top-frame answer stands on its own.
async function allFrames(tabId) {
  return (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => [])) ?? [];
}

async function requireFrame(tabId, frameId, what, hint) {
  if (!(await allFrames(tabId)).some((f) => f.frameId === frameId)) throw new Error(`${what}: frame ${frameId} no longer exists; ${hint}`);
}

// Ad and tracker frames never hold anything the tools need, and each one that refuses the
// script used to cost a full retry budget.
const SKIP_FRAME = /doubleclick\.net|googlesyndication\.com|googletagmanager\.com|recaptcha\/api2\/(anchor|bframe)/;
const subframes = async (tabId) => (await allFrames(tabId)).filter((f) => f.frameId !== 0 && !SKIP_FRAME.test(f.url ?? ""));

async function withFrames(tabId, method, params, top) {
  const subs = (await Promise.all((await subframes(tabId)).map(async (f) => {
    try {
      let r = await inPage(tabId, method, params, f.frameId, { retryMs: 0 });
      if (method === "read_page") r = r.replace(/\[(ref_\d+)\]/g, `[f${f.frameId}:$1]`);
      return { frameId: f.frameId, url: f.url, r };
    } catch {
      return null;
    }
  }))).filter(Boolean);
  if (method === "get_page_text") {
    const withText = subs.filter((f) => f.r.text?.trim()).map((f) => ({ frameId: f.frameId, url: f.url, text: f.r.text }));
    return withText.length ? { ...top, frames: withText } : top;
  }
  // Frames with nothing to list still get a header, so javascript can target them by frameId.
  return top + subs.map((f) => `\n[frame f${f.frameId} ${f.url}]\n${f.r.trim() ? f.r : "(no headings, links or fields)"}`).join("");
}

// Polls an async javascript call parked by content.js; 12s stays under the bridge's 15s timeout.
async function pollJs(tabId, id, frameId) {
  const at = frameId ? { frameId } : {};
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const [r] = await chrome.tabs.executeScript(tabId, { code: `window.__cis.poll(${id})`, ...at });
    if (r?.error) throw new Error(r.error);
    if (r && !r.pending) return r.result;
  }
  throw new Error("javascript: async code still running after 12s");
}

async function handle(method, params) {
  switch (method) {
    case "debug_tab": {
      const out = {};
      out.tab = await chrome.tabs.get(params.tabId).catch((e) => `ERR ${e?.message ?? e}`);
      out.frames = await chrome.webNavigation.getAllFrames({ tabId: params.tabId }).catch((e) => `ERR ${e?.message ?? e}`);
      out.exec = await chrome.tabs.executeScript(params.tabId, { code: "document.readyState" }).catch((e) => `ERR ${e?.message ?? e}`);
      return out;
    }
    case "ping":
      // uptimeMs resetting between pings means Safari killed and restarted the worker.
      return { pong: true, startedAt, uptimeMs: Date.now() - startedAt };
    case "tabs_context": {
      const tabs = await chrome.tabs.query({});
      return tabs.map((t) => ({ tabId: t.id, windowId: t.windowId, url: t.url, title: t.title, active: t.active }));
    }
    case "navigate": {
      if (!/^https?:\/\//.test(params.url)) throw new Error("navigate: url must start with http:// or https://");
      // Without this wait, a page tool called right after navigate can read the previous
      // document, which executeScript still accepts while the new one loads.
      let loaded;
      const done = new Promise((r) => (loaded = r));
      let t;
      const onUpdated = (id, change) => { if (id === (params.tabId ?? t?.id) && change.status === "complete") loaded(); };
      chrome.tabs.onUpdated.addListener(onUpdated);
      try {
        t = params.tabId == null
          ? await chrome.tabs.create({ url: params.url, active: false })
          : await chrome.tabs.update(params.tabId, { url: params.url });
        await Promise.race([done, new Promise((r) => setTimeout(r, 10000))]);
      } finally {
        chrome.tabs.onUpdated.removeListener(onUpdated);
      }
      return { tabId: t.id, windowId: t.windowId };
    }
    case "screenshot": return exclusive(async () => {
      // captureVisibleTab only sees the active tab, so background tabs get activated
      // briefly (with a beat to render) and the previous active tab is put back after.
      const tab = await chrome.tabs.get(params.tabId);
      const [prev] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      if (!tab.active) {
        await chrome.tabs.update(params.tabId, { active: true });
        await new Promise((r) => setTimeout(r, 350));
      }
      try {
        return { dataUrl: await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }) };
      } finally {
        if (prev && prev.id !== params.tabId) await chrome.tabs.update(prev.id, { active: true }).catch(() => {});
      }
    });
    case "tab": {
      const { tabId, action } = params;
      if (action === "close") await chrome.tabs.remove(tabId);
      else if (action === "reload") await chrome.tabs.reload(tabId);
      else if (action === "back" || action === "forward") await inPage(tabId, "history", { action });
      else throw new Error(`tab: unknown action ${action}`);
      return { tabId, action };
    }
    case "get_page_text":
    case "read_page":
      return withFrames(params.tabId, method, params, await inPage(params.tabId, method, params));
    case "find": {
      const top = await inPage(params.tabId, "find", params);
      const per = await Promise.all((await subframes(params.tabId)).map((f) =>
        inPage(params.tabId, "find", params, f.frameId, { retryMs: 0 })
          .then((r) => r.map((l) => l.replace(/\[(ref_\d+)\]/g, `[f${f.frameId}:$1]`)), () => [])));
      return [...top, ...per.flat()].slice(0, 20);
    }
    case "computer": {
      // Refs from subframes arrive as f<frameId>:ref_N; the content script in that frame knows
      // only the bare ref_N.
      const m = /^f(\d+):(ref_\d+)$/.exec(params.ref ?? "");
      if (!m) return inPage(params.tabId, method, params);
      const frameId = Number(m[1]);
      await requireFrame(params.tabId, frameId, params.ref, "re-run read_page or find");
      return inPage(params.tabId, method, { ...params, ref: m[2] }, frameId);
    }
    case "javascript": {
      if (params.frameId) await requireFrame(params.tabId, params.frameId, "javascript", "re-run read_page");
      const r = await inPage(params.tabId, method, params, params.frameId);
      return r?.__cis_pending ? pollJs(params.tabId, r.__cis_pending, params.frameId) : r;
    }
    case "read_console":
    case "read_network":
      return inPage(params.tabId, method, params);
    default:
      throw new Error(`unknown method: ${method}`);
  }
}

// Safari doesn't reliably run the manifest content script at load (per-site permission
// gating), so inject at commit time through executeScript, which does work; the version
// guard in content.js makes double injection a no-op. Console capture depends on this.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) return;
  chrome.tabs.executeScript(tabId, { file: "content.js" }).catch(() => {});
});

// Called by popup.js through getBackgroundPage(): Safari's runtime.onMessage replies are
// unreliable (see content.js), and top-level functions are properties of this window.
function popupStatus() {
  return {
    connected: ws?.readyState === WebSocket.OPEN,
    connectedAt,
    port: PORT,
    recent: recent.map((e) => ({ ...e })),
    bridge: bridgeStatus,
    contentVersion,
    browser: navigator.userAgent.match(/Version\/[\d.]+/)?.[0]?.replace("Version/", "Safari ") ?? "Safari",
  };
}

function popupReconnect() {
  backoff = 1000;
  ws?.close();
  connect();
}

// Wakes a suspended worker so it can redial; the S1 spike measures whether this is enough.
chrome.alarms.create("keepalive", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
