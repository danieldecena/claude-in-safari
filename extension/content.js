// Runs in every page (manifest content_scripts, and tabs.executeScript for tabs that were
// already open). background.js calls window.__cis.run via executeScript, because Safari's
// runtime.onMessage never delivered a reply; refs live in this page's memory.
// The version guard lets an updated extension replace handlers in already-open pages
// (their refs reset, so re-run read_page after an update). No top-level bindings here:
// executeScript re-runs this file in the same isolated world, and a top-level const
// would throw a redeclaration SyntaxError on every call after the first.
if ((window.__cis?.version ?? 0) < 14) {
  const CIS_VERSION = 14;

  // Console capture (manifest injects this file at document_start so early logs are seen).
  // console.* runs in the page world, so a hook is injected there and relayed via postMessage;
  // pages with a strict CSP block the inline hook and only window error events get captured.
  const push = (level, text) => {
    const logs = window.__cis_logs;
    logs.push({ t: Date.now(), level, text: String(text).slice(0, 2000) });
    if (logs.length > 500) logs.splice(0, logs.length - 500);
  };
  const fmt = (a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } };
  const LEVELS = ["log", "info", "warn", "error", "debug"];
  if (!window.__cis_logs) {
    window.__cis_logs = [];
    window.addEventListener("message", (ev) => {
      if (ev.source === window && ev.data?.__cis_console) push(ev.data.__cis_console.level, ev.data.__cis_console.text);
    });
    window.addEventListener("error", (ev) => push("error", ev.message + (ev.filename ? ` (${ev.filename}:${ev.lineno})` : "")));
    window.addEventListener("unhandledrejection", (ev) => push("error", `unhandled rejection: ${ev.reason?.message ?? ev.reason}`));
    const hook = document.createElement("script");
    hook.textContent = `(${function () {
      const fmt = (a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } };
      for (const level of ["log", "info", "warn", "error", "debug"]) {
        const orig = console[level];
        console[level] = function (...args) {
          try { window.postMessage({ __cis_console: { level, text: args.map(fmt).join(" ") } }, "*"); } catch {}
          return orig.apply(this, args);
        };
      }
    }})()`;
    (document.head ?? document.documentElement).appendChild(hook);
    hook.remove();
  }

  const refs = new Map();
  const ids = new WeakMap();
  let nextRef = 1;
  const refFor = (el) => {
    if (!ids.has(el)) {
      const id = `ref_${nextRef++}`;
      ids.set(el, id);
      refs.set(id, new WeakRef(el));
    }
    return ids.get(el);
  };

  const INPUT_ROLES = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", range: "slider" };
  const TAG_ROLES = { a: "link", button: "button", select: "combobox", textarea: "textbox", img: "img", nav: "navigation", main: "main", header: "banner", footer: "contentinfo", form: "form", table: "table", ul: "list", ol: "list", li: "listitem" };
  const INTERACTIVE = new Set(["link", "button", "textbox", "checkbox", "radio", "combobox", "slider", "menuitem", "tab", "switch"]);

  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") return INPUT_ROLES[el.type] ?? "textbox";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "a" && !el.hasAttribute("href")) return null;
    return TAG_ROLES[tag] ?? null;
  };

  const nameOf = (el) => {
    const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder");
    if (label) return label.trim();
    if (el.tagName === "INPUT" && /^(button|submit|reset)$/.test(el.type)) return el.value;
    if (el.labels?.[0]) return el.labels[0].innerText.trim();
    return (el.innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
  };

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  };

  const BUDGET_MS = 8000;
  // Open shadow roots render as part of the page (LinkedIn's Easy Apply modal lives in one).
  const kids = (el) => (el.shadowRoot ? [...el.shadowRoot.children, ...el.children] : el.children);

  // Card, code and password fields are recognised by their autocomplete hint, name or id, since many
  // checkout forms set only a name. Their values are reported as a length, never the text.
  // A show-password toggle flips type to text, so the words themselves count too.
  const SECRET_HINT = /(^|[^a-z])(otp|cvv|cvc|csc|pin|ssn|iban|pwd)([^a-z]|$)|cc-(number|csc|exp)|ccnum|card[-_ ]?(number|num|no)|one-time|verification[-_ ]?code|pass(word|wd|code)|current-password|new-password|routing[-_ ]?(number|no)|account[-_ ]?(number|no)|social[-_ ]?security/i;

  // Everything the page controls is printed through these, so a label or value cannot add lines,
  // fake a [ref_N], or close the quote around itself. Matching in find still uses the raw text.
  const clean = (s, n = 100) => String(s).replace(/\s+/g, " ").trim().replace(/"/g, "'").replace(/\[/g, "(").replace(/\]/g, ")").slice(0, n);
  const cleanUrl = (s) => String(s).replace(/["\[\]\s]/g, encodeURIComponent).slice(0, 300);

  const describe = (el, role) => {
    let line = role;
    const name = clean(nameOf(el));
    if (name) line += ` "${name}"`;
    line += ` [${refFor(el)}]`;
    if (el.href) line += ` href="${cleanUrl(el.href)}"`;
    if (el.type && el.tagName === "INPUT") line += ` type="${el.type}"`;
    const ac = el.getAttribute("autocomplete");
    if (ac) line += ` autocomplete="${clean(ac, 60)}"`;
    const rules = el.getAttribute("passwordrules");
    if (rules) line += ` passwordrules="${clean(rules, 120)}"`;
    const secret = el.type === "password" || SECRET_HINT.test(`${ac} ${el.name} ${el.id} ${el.getAttribute("aria-label")} ${el.placeholder}`);
    if (secret && el.value) line += ` value="(${el.value.length} chars, hidden)"`;
    else if ("value" in el && el.value && el.tagName !== "BUTTON" && !/^(button|submit|reset)$/.test(el.type)) line += ` value="${clean(el.value, 60)}"`;
    return line;
  };

  const readPage = ({ filter = "all", maxChars = 50000 } = {}) => {
    const lines = [];
    const deadline = Date.now() + BUDGET_MS;
    let partial = false;
    const walk = (el, depth) => {
      if (partial || !(el instanceof Element) || !visible(el)) return;
      if (Date.now() > deadline) { partial = true; return; }
      const role = roleOf(el);
      const keep = role && (filter !== "interactive" || INTERACTIVE.has(role));
      if (keep) lines.push(`${"  ".repeat(depth)}${describe(el, role)}`);
      for (const c of kids(el)) walk(c, keep ? depth + 1 : depth);
    };
    walk(document.body, 0);
    if (partial) lines.push("(partial: time budget hit)");
    const out = lines.join("\n");
    return out.length > maxChars ? `${out.slice(0, maxChars)}\n[truncated at ${maxChars} chars]` : out;
  };

  const find = ({ query }) => {
    const q = query.toLowerCase();
    const hits = [];
    const deadline = Date.now() + BUDGET_MS;
    const walk = (el) => {
      if (hits.length >= 20 || !(el instanceof Element)) return;
      if (Date.now() > deadline) { if (hits.at(-1) !== "(partial: time budget hit)") hits.push("(partial: time budget hit)"); return; }
      const role = roleOf(el);
      if (role && visible(el)) {
        const hay = `${role} ${nameOf(el)} ${el.getAttribute("href") ?? ""}`.toLowerCase();
        if (hay.includes(q)) hits.push(describe(el, role));
      }
      for (const c of kids(el)) walk(c);
    };
    walk(document.body);
    return hits;
  };

  const getPageText = () => {
    // One article is the page; several (a feed, a listing) are not, so fall back to main or body.
    const root = (document.querySelectorAll("article").length === 1 ? document.querySelector("article") : null) ?? document.querySelector("main") ?? document.body;
    return { title: document.title, url: location.href, text: root.innerText };
  };

  const deref = (ref) => {
    if (!ref) throw new Error("ref is required; get one from read_page or find");
    if (/^f\d+:/.test(ref)) throw new Error(`${ref} is a frame-tagged ref that reached the wrong frame; re-run read_page or find`);
    const el = refs.get(ref)?.deref();
    if (!el?.isConnected) throw new Error(`${ref} not found or no longer in the page; re-run read_page or find`);
    return el;
  };

  const mouseOpts = (el) => {
    const r = el.getBoundingClientRect();
    return { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  };

  const click = ({ ref }) => {
    const el = deref(ref);
    if (el.disabled) throw new Error(`${ref} is disabled; a click would do nothing`);
    el.scrollIntoView({ block: "center", inline: "center" });
    const o = mouseOpts(el);
    el.dispatchEvent(new PointerEvent("pointerdown", o));
    el.dispatchEvent(new MouseEvent("mousedown", o));
    el.focus?.();
    el.dispatchEvent(new PointerEvent("pointerup", o));
    el.dispatchEvent(new MouseEvent("mouseup", o));
    if (typeof el.click === "function") el.click();
    else el.dispatchEvent(new MouseEvent("click", o));
    return { clicked: describe(el, roleOf(el) ?? "element"), url: location.href };
  };

  const type = ({ ref, text }) => {
    if (text == null) throw new Error("type needs text");
    const el = deref(ref);
    el.scrollIntoView({ block: "center" });
    el.focus();
    if (el.isContentEditable) {
      el.textContent = text;
    } else if ("value" in el) {
      // Frameworks patch .value on the instance; the prototype setter keeps their change tracking intact.
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
      set ? set.call(el, text) : (el.value = text);
    } else {
      throw new Error(`${ref} is not an editable element`);
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { typed: describe(el, roleOf(el) ?? "element") };
  };

  const keyPress = ({ ref, key }) => {
    if (!key) throw new Error("key needs a key name like Enter, Escape, Tab or ArrowDown");
    const el = ref ? deref(ref) : (document.activeElement ?? document.body);
    const code = key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key) : key;
    const o = { bubbles: true, cancelable: true, key, code };
    const proceed = el.dispatchEvent(new KeyboardEvent("keydown", o));
    el.dispatchEvent(new KeyboardEvent("keyup", o));
    // Synthetic events trigger no browser default action, so Enter submits the enclosing form by hand.
    if (proceed && key === "Enter" && el.tagName !== "TEXTAREA" && !el.isContentEditable) el.closest?.("form")?.requestSubmit?.();
    return { key, target: el === document.body ? "body" : describe(el, roleOf(el) ?? "element"), url: location.href };
  };

  const scroll = ({ ref, direction, amount }) => {
    if (ref && !direction) {
      deref(ref).scrollIntoView({ block: "center", inline: "center" });
    } else {
      const d = direction ?? "down";
      const a = amount ?? Math.round((d === "left" || d === "right" ? innerWidth : innerHeight) * 0.8);
      const left = d === "left" ? -a : d === "right" ? a : 0;
      const top = d === "up" ? -a : d === "down" ? a : 0;
      (ref ? deref(ref) : window).scrollBy({ left, top, behavior: "instant" });
    }
    return { scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), maxY: Math.max(0, document.documentElement.scrollHeight - innerHeight) };
  };

  // Async code (anything using await) runs as an async function: its `return` is the result.
  // The reply channel to background does not deliver, so a pending promise is parked here and
  // background polls window.__cis.poll(id).
  const parked = new Map();
  let nextParked = 1;
  const settle = (result) => {
    try {
      JSON.stringify(result);
      return { result: result === undefined ? "undefined" : result };
    } catch {
      return { result: String(result) };
    }
  };
  // The content-script world has its own console, which the page-world hook never sees;
  // wrap it for the duration of the eval so the code's own logs reach read_console.
  const javascript = ({ code }) => {
    const orig = {};
    for (const level of LEVELS) {
      orig[level] = console[level];
      console[level] = (...args) => { push(level, args.map(fmt).join(" ")); return orig[level].apply(console, args); };
    }
    try {
      let result;
      try {
        result = (0, eval)(code);
      } catch (e) {
        if (!(e instanceof SyntaxError && /\bawait\b/.test(code))) throw e;
        result = (0, eval)(`(async () => {\n${code}\n})()`);
      }
      if (typeof result?.then !== "function") return settle(result);
      const id = nextParked++;
      parked.set(id, { done: false });
      result.then(
        (v) => parked.set(id, { done: true, out: settle(v) }),
        (e) => parked.set(id, { done: true, error: String(e?.message ?? e) }),
      );
      return { __cis_pending: id };
    } finally {
      Object.assign(console, orig);
    }
  };

  const readConsole = ({ clear = false } = {}) => {
    const lines = (window.__cis_logs ?? []).map((l) => `${new Date(l.t).toISOString().slice(11, 23)} [${l.level}] ${l.text}`);
    if (clear) window.__cis_logs?.splice(0);
    return lines;
  };

  const set = ({ ref, value }) => {
    if (value === undefined) throw new Error("set needs value");
    const el = deref(ref);
    el.scrollIntoView({ block: "center" });
    if (el.tagName === "SELECT") {
      const want = String(value);
      const opts = [...el.options];
      const opt = opts.find((o) => o.value === want) ?? opts.find((o) => o.text.trim() === want);
      if (!opt) throw new Error(`no option "${want}" in ${ref}; options: ${opts.map((o) => JSON.stringify(o.text.trim())).join(", ")}`);
      el.value = opt.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.type === "checkbox" || el.type === "radio") {
      if (typeof value !== "boolean") throw new Error(`${ref} is a ${el.type}; value must be true or false`);
      if (el.disabled) throw new Error(`${ref} is disabled and cannot be set`);
      if (el.checked !== value) el.click();
      if (el.checked !== value) throw new Error(`${ref} is still ${el.checked ? "checked" : "unchecked"} after the click (the page reverted it, or it is a radio that cannot be unchecked)`);
    } else {
      return type({ ref, text: String(value) });
    }
    return { set: describe(el, roleOf(el) ?? "element") };
  };

  const ACTIONS = { click, type, key: keyPress, scroll, set };
  const computer = (params) => {
    const fn = ACTIONS[params.action];
    if (!fn) throw new Error(`unknown action: ${params.action}`);
    return fn(params);
  };

  const readNetwork = ({ clear = false } = {}) => {
    const rows = performance.getEntriesByType("resource").map((e) =>
      `${e.initiatorType} ${e.responseStatus || "?"} ${Math.round(e.duration)}ms ${e.transferSize ?? "?"}B ${e.name}`);
    if (clear) performance.clearResourceTimings();
    if (rows.length >= 250) rows.push("(timing buffer is full at 250 entries; later requests are not recorded until you call with clear)");
    return rows;
  };

  const navHistory = ({ action }) => {
    action === "back" ? history.back() : history.forward();
    return {};
  };

  const handlers = { get_page_text: getPageText, read_page: readPage, find, computer, javascript, read_console: readConsole, read_network: readNetwork, history: navHistory };
  window.__cis = {
    version: CIS_VERSION,
    run: (method, params) => {
      try {
        return { result: handlers[method](params ?? {}) };
      } catch (e) {
        return { error: String(e?.message ?? e) };
      }
    },
    poll: (id) => {
      const p = parked.get(id);
      if (!p) return { error: `javascript call ${id} is gone (the page navigated or reloaded)` };
      if (!p.done) return { pending: true };
      parked.delete(id);
      return p.error ? { error: p.error } : { result: p.out };
    },
  };
}
