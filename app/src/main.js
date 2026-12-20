// Tabibu — Tauri frontend. Talks to the Rust core via window.__TAURI__ (the
// commands in src-tauri/src/commands.rs). Data fields use snake_case to match
// serde; only top-level invoke arg keys are camelCase (Tauri maps them).

import { ICONS, BRAND_PATH } from "./icons.js";

const TAURI = window.__TAURI__;
const invoke = TAURI.core.invoke;
const Channel = TAURI.core.Channel;

// ---------- DOM helper ----------
function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") e.className = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
function icon(name, cls = "") {
  const key = name.replace(/-/g, "_");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[key] || ""}</svg>`;
  return h("span", { class: cls, html: svg });
}

// ---------- in-app dialogs ----------
// The webview's window.confirm/alert are unreliable here: the Tauri dialog
// plugin's overrides return a Promise (so `if (!confirm(x))` never blocks and
// destructive actions ran UNconfirmed), and without the plugin the native wry
// panels are a no-op. So we render our own modal/toast — deterministic, and
// styled to match the app. uiConfirm resolves true/false; always `await` it.
function uiConfirm(message, { danger = false, okLabel = "OK" } = {}) {
  return new Promise((resolve) => {
    const finish = (v) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
      else if (e.key === "Enter") { e.preventDefault(); finish(true); }
    };
    const ok = h("button", { class: danger ? "danger" : "primary", onClick: () => finish(true) }, okLabel);
    const card = h("div", { class: "modal-card", onClick: (e) => e.stopPropagation() },
      h("p", { class: "modal-msg" }, message),
      h("div", { class: "modal-actions" },
        h("button", { onClick: () => finish(false) }, "Cancel"), ok));
    const overlay = h("div", { class: "modal-overlay", onClick: () => finish(false) }, card);
    document.body.append(overlay);
    document.addEventListener("keydown", onKey, true);
    ok.focus();
  });
}
// One-field modal prompt (e.g. an admin password). Resolves the entered value,
// or null on Cancel/Escape. Mirrors uiConfirm's structure.
function uiPromptText(message, { password = false } = {}) {
  return new Promise((resolve) => {
    const finish = (v) => { document.removeEventListener("keydown", onKey, true); overlay.remove(); resolve(v); };
    const input = h("input", { type: password ? "password" : "text", style: "width:100%;margin-top:12px" });
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish(null); }
      else if (e.key === "Enter") { e.preventDefault(); finish(input.value); }
    };
    const card = h("div", { class: "modal-card", onClick: (e) => e.stopPropagation() },
      h("p", { class: "modal-msg" }, message), input,
      h("div", { class: "modal-actions" },
        h("button", { onClick: () => finish(null) }, "Cancel"),
        h("button", { class: "primary", onClick: () => finish(input.value) }, "OK")));
    const overlay = h("div", { class: "modal-overlay", onClick: () => finish(null) }, card);
    document.body.append(overlay);
    document.addEventListener("keydown", onKey, true);
    input.focus();
  });
}
function uiToast(message, { danger = false } = {}) {
  const t = h("div", { class: "toast" + (danger ? " danger" : "") }, message);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 300); }, 3600);
}

// ---------- formatting ----------
// Storage + file sizes use DECIMAL units (1 KB = 1000 B) — that's what macOS
// reports everywhere (Finder, About This Mac, Get Info). Using binary here made
// "available disk" read ~7% low vs the OS (e.g. 56 GB instead of 60 GB).
function fmtBytes(n) {
  n = Number(n) || 0;
  const sign = n < 0 ? "-" : "";
  n = Math.abs(n);
  if (n < 1000) return `${sign}${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  // 999.5 (not 1000): toFixed would otherwise round 999.6 up to "1000 KB".
  do { n /= 1000; i++; } while (n >= 999.5 && i < u.length - 1);
  return `${sign}${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}
// Whole-disk capacity — decimal GB/TB with up to 2 decimals (trailing zeros
// trimmed), so it reads exactly like About This Mac ("60.41 GB", "494.38 GB").
function fmtDisk(bytes) {
  const n = Number(bytes) || 0;
  const [div, unit] = n >= 1e12 ? [1e12, "TB"] : [1e9, "GB"];
  return `${parseFloat((n / div).toFixed(2))} ${unit}`;
}
// RAM is the exception: memory is measured in BINARY (1 GiB = 1024³), so 16 GB
// of RAM must read "16 GB", not 17.2. Used only for system memory + swap.
function fmtRam(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1023.5 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}
// Is a path the user's home folder or inside it? ONE definition for the "~"
// shorthand and for every out-of-home warning, so they can't drift apart. (A
// bare prefix test would also match a sibling like /Users/alex.backup.)
const underHome = (p) => state.home && (p === state.home || p.startsWith(state.home + "/"));
function displayPath(p) {
  return underHome(p) ? "~" + p.slice(state.home.length) : p;
}
// Space Analyzer's view of two engine rules (the engine denylist is the guard;
// this only drives the UI): Keychains can never be removed, and personal stores
// only from the Review screen. If this list drifts the engine still refuses.
const inHomeDirs = (p, rels) => !!state.home && rels.some((r) => {
  const base = `${state.home}/${r}`;
  return p === base || p.startsWith(base + "/");
});
const spaceLocked = (p) => inHomeDirs(p, ["Library/Keychains"]);
const spaceReviewOnly = (p) => inHomeDirs(p, [
  "Library/Mail", "Library/Messages", "Library/Photos", "Library/Application Support/MobileSync"]);
const CAT_NAMES = {
  Trash: "Trash", UserCache: "User Caches", DevCache: "Developer Caches",
  Temp: "Temporary Files", Log: "Logs", Duplicate: "Duplicates",
  LargeOldFile: "Large & Old Files", AppRemnant: "App Remnants",
  OrphanedSupport: "Orphaned Support", Malware: "Security",
};
const catName = (c) => CAT_NAMES[c] || c;

// ---------- app state ----------
const state = { home: "", fda: true, current: "smart" };

// ---------- nav ----------
const NAV = [
  { section: "Overview", items: [
    { id: "dashboard", title: "Dashboard", icon: "gauge" },
    { id: "smart", title: "Smart Scan", icon: "sparkles" },
  ]},
  { section: "Cleanup", items: [
    { id: "junk", title: "Junk", icon: "trash-2" },
    { id: "space", title: "Space Analyzer", icon: "folder-search" },
    { id: "dupes", title: "Duplicates", icon: "copy" },
    { id: "large", title: "Large & Old", icon: "files" },
  ]},
  { section: "Applications", items: [
    { id: "uninstall", title: "Uninstaller", icon: "rocket" },
    { id: "brew", title: "Developer / CLI", icon: "terminal" },
    { id: "devartifacts", title: "Build artifacts", icon: "package" },
    { id: "docker", title: "Docker", icon: "container" },
    { id: "universal", title: "Universal Binaries", icon: "layers" },
    { id: "startup", title: "Startup Items", icon: "activity" },
  ]},
  { section: "Health", items: [
    { id: "disk", title: "Disk", icon: "hard-drive" },
    { id: "memory", title: "Memory & CPU", icon: "cpu" },
    { id: "battery", title: "Battery", icon: "battery" },
    { id: "network", title: "Network", icon: "wifi" },
  ]},
  { section: "Security", items: [{ id: "security", title: "Security", icon: "shield" }] },
  { section: "", items: [{ id: "settings", title: "Settings", icon: "rotate_ccw" }] },
];

// Per-view accent (honest theming, inspired by CleanMyMac's section colors).
const THEME = {
  dashboard: "#14b8a6", smart: "#8b5cf6", junk: "#16a34a", dupes: "#3b82f6",
  large: "#0ea5e9", space: "#8b5cf6", uninstall: "#6366f1", brew: "#d97706", docker: "#2496ed", universal: "#0891b2", startup: "#f59e0b", disk: "#a855f7",
  memory: "#f97316", battery: "#22c55e", network: "#0284c7", security: "#ec4899", settings: "#64748b",
};
// Hero copy + sub-features per scan view.
const HERO = {
  smart: { feats: ["Caches, temp files & logs", "Large old downloads", "Reviewed before anything is removed"] },
  junk: { feats: ["User & developer caches", "Temporary files & logs", "Running-app caches flagged for review"] },
  large: { feats: ["Big files in Downloads", "Suggestions only — nothing pre-selected", "You decide what goes"] },
};

function buildShell() {
  const nav = h("div", { class: "nav" });
  for (const grp of NAV) {
    const sec = h("div", { class: "nav-section" });
    if (grp.section) sec.append(h("div", { class: "label" }, grp.section));
    for (const it of grp.items) {
      const row = h("div", { class: "nav-item", "data-id": it.id, onClick: () => navigate(it.id) },
        icon(it.icon), h("span", {}, it.title));
      sec.append(row);
    }
    nav.append(sec);
  }
  const sidebar = h("div", { class: "sidebar" },
    h("div", { class: "brand" },
      h("span", { class: "logo", html: `<svg viewBox="0 0 551 888" fill="currentColor"><path d="${BRAND_PATH}" /></svg>` }),
      "Tabibu"),
    nav,
    h("div", { class: "footer", id: "footer" }));
  const content = h("div", { class: "content" },
    h("div", { class: "titlebar" }, h("h1", { id: "view-title" }, "Smart Scan"),
      h("div", { class: "actions", id: "view-actions" })),
    h("div", { class: "view", id: "view" }));
  document.getElementById("app").append(sidebar, content);
  updateFooter();
}

function updateFooter() {
  const f = document.getElementById("footer");
  f.innerHTML = "";
  const ok = state.fda;
  f.append(h("span", { class: "dot", style: `background:${ok ? "var(--tier-safe)" : "var(--tier-review)"}` }),
    h("span", {}, ok ? "Full Disk Access on" : "Limited access"));
}

function navigate(id) {
  state.current = id;
  document.querySelectorAll(".nav-item").forEach((n) =>
    n.classList.toggle("active", n.dataset.id === id));
  // Apply the section accent to both the view and the sidebar (active item).
  const accent = THEME[id] || "var(--accent)";
  document.getElementById("view").style.setProperty("--view-accent", accent);
  document.querySelector(".nav-item.active")?.style.setProperty("--view-accent", accent);
  // Leaving the Developer/CLI view drops its transient action toast + stale flag
  // so neither can reappear without context on return.
  if (id !== "brew") { brewState.outcome = null; brewState.stale = false; }
  if (id !== "docker") { dockerState.outcome = null; dockerState.stale = false; }
  // A connection test is point-in-time; drop it on leave so it can't reappear
  // as "current" on return.
  if (id !== "network") netView.conn = { phase: "idle", data: null, err: null };
  render();
}
function setTitle(t, actions = []) {
  document.getElementById("view-title").textContent = t;
  const a = document.getElementById("view-actions");
  a.innerHTML = "";
  actions.forEach((btn) => a.append(btn));
}
// A view that re-renders in place (tick a row, open a folder) rebuilds its list,
// which used to snap the scroll position back to the top on every click. A list
// opts in with `data-keep-scroll="<name>"`; the position carries over only to a
// list with the SAME name, so it never leaks from one screen to another.
function setView(node) {
  const v = document.getElementById("view");
  const old = v.querySelector("[data-keep-scroll]");
  const kept = old && { name: old.dataset.keepScroll, top: old.scrollTop };
  v.innerHTML = "";
  v.append(node);
  const list = kept && v.querySelector(`[data-keep-scroll="${CSS.escape(kept.name)}"]`);
  if (list) list.scrollTop = kept.top;
}

// timers (monitor polling) cleanup on navigation
let activeTimers = [];
function cancelTimers() { activeTimers.forEach(clearInterval); activeTimers = []; scanTimer = null; }
// The single live-scan tick (only one scan view is active at a time). Tracked
// separately so it's cleared when the scan ends or restarts — otherwise each
// Rescan would stack another interval that only navigation reaps.
let scanTimer = null;
function clearScanTimer() { if (scanTimer) { clearInterval(scanTimer); scanTimer = null; } }

// =====================================================================
// Scan flow (Smart Scan / Junk / Large & Old)
// =====================================================================
const SCAN_DEFS = {
  smart: { title: "Smart Scan", icon: "sparkles", scanners: [],
    sub: "One scan across caches, temporary files, logs, and large old files. Nothing is removed until you review and choose." },
  junk: { title: "Junk", icon: "trash-2", scanners: ["trash", "user_cache", "container_cache", "app_support_cache", "system_cache", "dev_cache", "temp", "log"],
    sub: "Caches, temporary files, and logs that are safe to clear. Caches of running apps are flagged for review, not auto-selected." },
  large: { title: "Large & Old", icon: "files", scanners: ["large_old"],
    sub: "Suggestions only — big files in Downloads you may have forgotten. Nothing is selected for you." },
};

const sessions = {}; // id -> session
function getSession(id) {
  if (!sessions[id]) sessions[id] = { phase: "idle", items: [], selection: new Set(), summary: null, sizeFilter: 0 };
  return sessions[id];
}

function scanView(id) {
  const def = SCAN_DEFS[id];
  const s = getSession(id);
  const actions = [];
  if (s.phase === "scanning") actions.push(h("button", { onClick: () => stopScan(id) }, "Stop"));
  if (s.phase === "review") actions.push(h("button", { onClick: () => { resetSession(id); startScan(id); } }, "Rescan"));
  if (s.phase === "done" || s.phase === "error") actions.push(h("button", { onClick: () => { resetSession(id); startScan(id); } }, "Scan Again"));
  setTitle(def.title, actions);

  if (s.phase === "idle") {
    const hero = heroLanding(def.icon, def.title, def.sub, (HERO[id] || {}).feats || [], () => startScan(id));
    if (id === "junk" || id === "smart") { hero.append(emptyTrashControl()); hero.append(systemCacheControl()); hero.append(flushDnsControl()); }
    return setView(hero);
  }
  if (s.phase === "scanning") return setView(scanningPanel(id));
  if (s.phase === "review") return setView(reviewPanel(id));
  if (s.phase === "reclaiming") return setView(centeredSpinner("Moving items to the Trash…"));
  if (s.phase === "done") return setView(resultPanel(id));
  if (s.phase === "error") return setView(centered("circle-alert", "Something went wrong", s.error, "Try Again", () => { resetSession(id); startScan(id); }));
}

// Monotonic scan sequence: events/promises from a superseded scan (Rescan,
// Scan Again) must not touch the state or timer the newer scan now owns.
let scanSeq = 0;
function startScan(id) {
  const def = SCAN_DEFS[id];
  const s = getSession(id);
  clearScanTimer(); // don't stack a tick on Rescan
  // The backend runs ONE streaming scan at a time (a new scan cancels the
  // previous). Reset any other view left mid-scan so it doesn't spin forever
  // on a channel that's now superseded.
  for (const [sid, sess] of Object.entries(sessions)) {
    if (sid !== id && sess.phase === "scanning") sess.phase = sess.items.length ? "review" : "idle";
  }
  const seq = ++scanSeq;
  s.phase = "scanning"; s.items = []; s.selection = new Set(); s.summary = null; s.sizeFilter = 0;
  let dirty = false;
  const ch = new Channel();
  ch.onmessage = (msg) => {
    if (seq !== scanSeq) return; // stale scan — a newer one owns the UI/timer
    if (msg.kind === "item") {
      // After Stop flipped phase to "review", late items must be dropped —
      // otherwise they'd be added (and Safe-selected) invisibly and trashed unseen.
      if (s.phase !== "scanning") return;
      s.items.push(msg.item);
      if (msg.item.tier === "Safe") s.selection.add(msg.item.path);
      dirty = true;
    } else if (msg.kind === "done") {
      clearScanTimer(); // stop ticking once the scan ends
      s.summary = { cancelled: msg.cancelled, scanners: msg.scanners };
      s.phase = s.items.length ? "review" : "idle";
      if (id === state.current) scanView(id);
    }
  };
  // batched re-render ~100ms so streaming never thrashes the UI
  scanTimer = setInterval(() => {
    if (dirty && s.phase === "scanning" && id === state.current) { dirty = false; scanLiveUpdate(id); }
  }, 100);
  activeTimers.push(scanTimer);
  invoke("scan", { scanners: def.scanners, onEvent: ch }).catch((e) => {
    if (seq !== scanSeq) return; // a newer scan owns the state now
    clearScanTimer();
    s.phase = "error"; s.error = String(e);
    if (id === state.current) scanView(id);
  });
  scanView(id);
}
function stopScan(id) { invoke("cancel_scan"); clearScanTimer(); const s = getSession(id); s.phase = s.items.length ? "review" : "idle"; scanView(id); }
function resetSession(id) { sessions[id] = { phase: "idle", items: [], selection: new Set(), summary: null, sizeFilter: 0 }; }

function tallies(items) {
  const acc = {};
  for (const it of items) { const e = acc[it.category] || [0, 0]; acc[it.category] = [e[0] + 1, e[1] + Number(it.size_bytes)]; }
  return Object.entries(acc).map(([c, [n, b]]) => ({ category: catName(c), count: n, bytes: b }))
    .sort((a, b) => b.bytes - a.bytes);
}
const foundBytes = (s) => s.items.reduce((a, i) => a + Number(i.size_bytes), 0);
const selectedBytes = (s) => s.items.reduce((a, i) => s.selection.has(i.path) ? a + Number(i.size_bytes) : a, 0);

// Size-threshold filter shared by the scan-review and duplicates screens. The
// active threshold (bytes; 0 = All) hides rows below it — a VIEW filter only:
// selection is untouched, so the "Selected" stat and the reclaim confirmation
// stay the source of truth about what will actually be removed. Bulk
// "Select All" respects the active threshold (see the reclaim bars).
const SIZE_FILTERS = [
  { label: "All", bytes: 0 },
  { label: "≥1 MB", bytes: 1024 ** 2 },
  { label: "≥10 MB", bytes: 10 * 1024 ** 2 },
  { label: "≥100 MB", bytes: 100 * 1024 ** 2 },
  { label: "≥1 GB", bytes: 1024 ** 3 },
];
// A `.seg` segmented control + optional "Showing N of M" counter. `onPick(bytes)`
// receives the chosen threshold.
function sizeFilterBar(current, onPick, showing) {
  const seg = h("div", { class: "seg" });
  for (const f of SIZE_FILTERS)
    seg.append(h("button", { class: (current || 0) === f.bytes ? "on" : "", onClick: () => onPick(f.bytes) }, f.label));
  return h("div", { class: "filter-row" },
    h("span", { class: "flabel" }, "Size"), seg,
    showing ? h("span", { class: "showing dim" }, showing) : null);
}

// Live-scan loader: the small circle spinner (same one used elsewhere) with a
// verbose one-line status that updates as items stream — count, total found,
// and the file currently being scanned.
function scanningPanel(id) {
  const wrap = h("div", { class: "center" },
    h("div", { class: "spinner" }),
    h("p", { class: "scan-line", id: "scan-line" }, "Starting scan…"),
    h("button", { style: "margin-top:8px", onClick: () => stopScan(id) }, "Stop"),
    h("p", { class: "faint", style: "margin-top:10px;font-size:11px" },
      "Reviewing happens after the scan — nothing is removed yet."));
  return wrap;
}
// Update the one-line status in place (called on the ~100ms streaming tick).
function scanLiveUpdate(id) {
  const el = document.getElementById("scan-line");
  if (!el) return;
  const s = getSession(id);
  const last = s.items.length ? s.items[s.items.length - 1] : null;
  el.textContent = last && last.path
    ? `${s.items.length} found · ${fmtBytes(foundBytes(s))} · ${displayPath(last.path)}`
    : "Scanning your Mac…";
}

function reviewPanel(id) {
  const s = getSession(id);
  const wrap = h("div", { class: "review" });
  if (!state.fda) wrap.append(fdaNotice());
  // summary
  wrap.append(summaryHeader(s, id));
  wrap.append(scannerFooter(s));
  // size filter (smart / junk / large & old all render through here)
  const min = s.sizeFilter || 0;
  const shown = s.items.filter((i) => Number(i.size_bytes) >= min).length;
  wrap.append(sizeFilterBar(min, (b) => { s.sizeFilter = b; scanView(id); },
    min ? `Showing ${shown} of ${s.items.length}` : null));
  // grouped list
  const list = h("div", { class: "list", id: `list-${id}` });
  renderReviewList(list, id);
  wrap.append(list);
  // reclaim bar
  wrap.append(reclaimBar(id));
  return wrap;
}

function summaryHeader(s, id) {
  const sb = selectedBytes(s);
  const head = h("div", { class: "summary card" });
  const selStat = statBlock("Selected", fmtBytes(sb), `${s.selection.size} items`, sb > 0);
  selStat.id = `sel-stat-${id}`; // updateReclaimBar refreshes this in place on toggle
  head.append(h("div", { class: "stats" },
    statBlock("Found", fmtBytes(foundBytes(s)), `${s.items.length} items`, false),
    selStat));
  const total = foundBytes(s) || 1;
  for (const t of tallies(s.items)) {
    head.append(h("div", { class: "tally" },
      h("span", { class: "name" }, t.category),
      h("span", { class: "prop" }, h("div", { style: `width:${Math.max(t.bytes / total * 100, 2)}%` })),
      h("span", { class: "count mono" }, t.count),
      h("span", { class: "size" }, fmtBytes(t.bytes))));
  }
  return head;
}
function statBlock(k, v, sub, sel) {
  return h("div", { class: "stat" }, h("div", { class: "k" }, k),
    h("div", { class: "v" + (sel ? " sel" : "") }, v), h("div", { class: "sub" }, sub));
}
function scannerFooter(s) {
  if (!s.summary) return h("span");
  const blocked = s.summary.scanners.reduce((a, o) => a + Number(o.guard_rejected || 0), 0);
  const errored = s.summary.scanners.filter((o) => o.error);
  if (!blocked && !errored.length) return h("span");
  const row = h("div", { class: "row", style: "padding:4px 24px;font-size:11px;color:var(--text-dim)" });
  if (blocked) row.append(h("span", {}, `🛡 ${blocked} blocked by safety guard`));
  errored.forEach((o) => row.append(h("span", {}, `⚠ ${o.id}: ${o.error}`)));
  return row;
}

function renderReviewList(list, id) {
  const s = getSession(id);
  list.innerHTML = "";
  const min = s.sizeFilter || 0;
  const items = min ? s.items.filter((i) => Number(i.size_bytes) >= min) : s.items;
  if (!items.length) {
    list.append(h("div", { class: "dim", style: "padding:20px 24px;font-size:12px" },
      min ? "No items at or above this size. Lower the size filter to see more." : "Nothing to review."));
    return;
  }
  const groups = {};
  for (const it of items) (groups[it.category] ||= []).push(it);
  const ordered = Object.entries(groups).sort((a, b) =>
    b[1].reduce((x, i) => x + Number(i.size_bytes), 0) - a[1].reduce((x, i) => x + Number(i.size_bytes), 0));
  for (const [cat, items] of ordered) {
    const tot = items.reduce((x, i) => x + Number(i.size_bytes), 0);
    list.append(h("div", { class: "cat-head" }, h("span", {}, catName(cat)),
      h("span", { class: "dim mono", style: "font-size:12px" }, `${items.length} · ${fmtBytes(tot)}`)));
    for (const it of items) list.append(reviewRow(it, id, list));
  }
}
// A visible "Reveal in Finder" button for any result row. Clicking it must NOT
// toggle the row's selection, so it stops propagation.
// Build the button (with its parsed icon SVG) once, then cloneNode per row —
// avoids re-parsing the identical SVG for every result in a large list.
let _revealTemplate = null;
function revealBtn(path) {
  if (!_revealTemplate) {
    _revealTemplate = h("button", { class: "reveal-btn" }, icon("folder-search"), "Reveal");
  }
  const b = _revealTemplate.cloneNode(true);
  b.title = `Reveal in Finder:\n${path}`;
  b.addEventListener("click", (e) => { e.stopPropagation(); invoke("reveal_in_finder", { path }); });
  return b;
}
// Shared selectable result row: a checkbox + caller-supplied middle content + a
// Reveal button, where clicking anywhere on the row (except the buttons) toggles
// selection. Used by every review screen so the click/stop-propagation contract
// lives in one place. `onToggle(on)` mutates the owning selection set + bar; the
// factory owns the checkbox state. `path` also tags the checkbox so a bulk
// action can re-sync checkboxes in place without a full re-render; a row with
// no `path` (e.g. a Docker volume — not a file) simply has no Reveal button.
function selectableRow({ rowClass = "item selectable", checked, path, content, onToggle }) {
  const cb = h("input", { type: "checkbox" });
  cb.checked = checked;
  if (path !== undefined) cb.dataset.path = path;
  const setSel = (on) => { cb.checked = on; onToggle(on); };
  cb.addEventListener("click", (e) => e.stopPropagation());
  cb.addEventListener("change", () => setSel(cb.checked));
  const row = h("div", { class: rowClass }, cb, ...content, path === undefined ? null : revealBtn(path));
  row.addEventListener("click", () => setSel(!cb.checked));
  return row;
}
// Shared "items left untouched, with reason" box for any reclaim report. Returns
// Condense a backend error to a short, human line (the raw string is a verbose
// Rust Debug dump that blows out the container). "doesn't exist" means the entry
// vanished between scan and remove (e.g. a daemon rewrote its cache) — already gone.
function tidyError(e) {
  const s = String(e);
  if (/does(?:n'|n’|n)?t exist/i.test(s)) return "already removed";
  if (/permission denied|not permitted|EACCES|EPERM/i.test(s)) return "permission denied";
  const m = s.match(/description:\s*"([\s\S]*?)"\s*}\s*$/);
  return (m ? m[1] : s).trim();
}
// null when there's nothing skipped, so callers can `if (box) c.append(box)`.
function skippedBox(report, heading) {
  const fails = (report.outcomes || []).filter((o) => o.error);
  if (!fails.length) return null;
  const box = h("div", { class: "toast-fail" }, h("div", { style: "font-weight:600;margin-bottom:6px" }, heading));
  fails.forEach((f) => box.append(h("div", { class: "ln" },
    h("span", { style: "color:var(--text)" }, displayPath(f.path)),
    ` — ${tidyError(f.error)}`)));
  return box;
}
// Telemetry: unchecking a Safe suggestion is a false-positive signal. Backend
// no-ops unless the user opted in; only category/tier/size bucket — never path.
function maybeRecordDeselect(it) {
  if (it.tier !== "Safe") return;
  invoke("record_deselection", {
    category: it.category, tier: it.tier,
    sizeBytes: it.size_bytes, tsUnix: Math.floor(Date.now() / 1000),
  }).catch(() => {});
}
function reviewRow(it, id) {
  const s = getSession(id);
  return selectableRow({
    checked: s.selection.has(it.path), path: it.path,
    content: [
      h("div", { class: "path" }, h("div", { class: "p", title: it.path }, displayPath(it.path)),
        h("div", { class: "reason" }, it.reason)),
      h("span", { class: "isize" }, fmtBytes(it.size_bytes)),
      h("span", { class: `badge ${it.tier}` }, it.tier),
    ],
    onToggle: (on) => {
      if (on) s.selection.add(it.path);
      else { s.selection.delete(it.path); maybeRecordDeselect(it); }
      updateReclaimBar(id);
    },
  });
}

function reclaimBar(id) {
  const s = getSession(id);
  const bar = h("div", { class: "reclaim-bar", id: `bar-${id}` });
  renderReclaimBar(bar, id);
  return bar;
}
function updateReclaimBar(id) {
  const b = document.getElementById(`bar-${id}`);
  if (b) renderReclaimBar(b, id);
  // keep the summary header's "Selected" stat in step with the bar
  const st = document.getElementById(`sel-stat-${id}`);
  if (st) {
    const s = getSession(id), sb = selectedBytes(s);
    const v = st.querySelector(".v");
    v.textContent = fmtBytes(sb);
    v.className = "v" + (sb > 0 ? " sel" : "");
    st.querySelector(".sub").textContent = `${s.selection.size} items`;
  }
}
// Shared select-all / clear / total / Move-to-Trash action bar (scan review +
// duplicates render the same skeleton with different labels and handlers).
function renderActionBar(bar, { selectLabel, onSelectAll, clearLabel, onClear, bytes, count, onTrash }) {
  bar.innerHTML = "";
  bar.append(
    h("button", { onClick: onSelectAll }, selectLabel),
    h("button", { onClick: onClear, disabled: count === 0 ? "" : null }, clearLabel),
    h("div", { class: "spacer" }),
    h("div", { class: "tot" }, h("div", { class: "v" }, fmtBytes(bytes)), h("div", { class: "k" }, `${count} selected`)),
    h("button", { class: "danger lg", disabled: count === 0 ? "" : null, onClick: onTrash }, "Move to Trash"));
}
function renderReclaimBar(bar, id) {
  const s = getSession(id);
  renderActionBar(bar, {
    selectLabel: "Select All Safe",
    // Respect the active size filter: only select Safe items currently shown.
    onSelectAll: () => { const min = s.sizeFilter || 0; s.items.forEach((i) => { if (i.tier === "Safe" && Number(i.size_bytes) >= min) s.selection.add(i.path); }); rerenderReview(id); },
    clearLabel: "Deselect All",
    onClear: () => { s.selection.clear(); rerenderReview(id); },
    bytes: selectedBytes(s), count: s.selection.size,
    onTrash: () => confirmReclaim(id),
  });
}
function rerenderReview(id) {
  const list = document.getElementById(`list-${id}`);
  if (list) renderReviewList(list, id);
  updateReclaimBar(id);
  // refresh summary selected figure
  if (id === state.current) scanView(id);
}

async function confirmReclaim(id) {
  const s = getSession(id);
  const n = s.selection.size, b = fmtBytes(selectedBytes(s));
  if (n === 0) return;
  if (!(await uiConfirm(`Move ${n} item${n === 1 ? "" : "s"} (${b}) to the Trash?\n\nItems go to the Trash so you can restore them. Tabibu writes an undo record first.`, { danger: true, okLabel: "Move to Trash" }))) return;
  const items = s.items.filter((i) => s.selection.has(i.path));
  s.phase = "reclaiming"; scanView(id);
  invoke("reclaim", { items, extraRoots: [] })
    .then((report) => { s.phase = "done"; s.report = report; if (id === state.current) scanView(id); })
    .catch((e) => { s.phase = "error"; s.error = String(e); if (id === state.current) scanView(id); });
}

function resultPanel(id) {
  const s = getSession(id), r = s.report;
  const c = h("div", { class: "center" },
    icon("sparkles", "glyph"),
    h("h2", {}, `${fmtBytes(r.reclaimed_bytes)} reclaimed`),
    h("p", {}, `${r.succeeded} item${r.succeeded === 1 ? "" : "s"} moved to the Trash` + (r.failed ? ` · ${r.failed} skipped` : "")));
  const sb = skippedBox(r, "Skipped (with reason):");
  if (sb) c.append(sb);
  const acts = h("div", { class: "row", style: "margin-top:8px" });
  if (r.manifest_path) acts.append(h("button", { onClick: () => invoke("reveal_in_finder", { path: r.manifest_path }) }, "Show Undo Record"));
  acts.append(h("button", { class: "primary", onClick: () => { resetSession(id); scanView(id); } }, "Done"));
  c.append(acts);
  return c;
}

// =====================================================================
// shared building blocks
// =====================================================================
function centered(ic, title, msg, btn, fn) {
  const c = h("div", { class: "center" }, icon(ic, "glyph"), h("h2", {}, title), h("p", {}, msg));
  if (btn) c.append(h("button", { class: "primary lg", onClick: fn }, btn));
  return c;
}
// Themed hero landing (CleanMyMac-inspired, honest copy): accent orb, title,
// description, feature sub-list, prominent Scan button.
function heroLanding(ic, title, sub, feats, onScan) {
  const featList = h("div", { class: "feats" });
  for (const f of feats) featList.append(h("div", { class: "feat" }, h("span", { class: "fi" }, icon("sparkles")), h("span", {}, f)));
  return h("div", { class: "hero" },
    h("div", { class: "orb" }, icon(ic)),
    h("h2", {}, title),
    h("div", { class: "sub" }, sub),
    feats.length ? featList : null,
    h("button", { class: "scan-btn", onClick: onScan }, "Scan"));
}
// "Empty Trash" — permanently delete everything in the Trash (all of it),
// alongside the review-based cleanup. Shows the current Trash size on the label.
function emptyTrashControl() {
  const btn = h("button", { class: "danger", onClick: doEmptyTrash }, "Empty Trash");
  invoke("trash_size").then((b) => {
    if (b > 0) btn.textContent = `Empty Trash (${fmtBytes(b)})`;
    else { btn.textContent = "Trash is empty"; btn.disabled = true; }
  }).catch(() => {});
  return h("div", { class: "row", style: "gap:8px;justify-content:center;margin-top:14px" }, btn);
}
// Clear root-owned system caches (iconservices.store, coresymbolicationd) — the
// ones a plain scan can't touch without privilege. One admin prompt; the target
// paths are hardcoded in Rust, never sent from here.
function systemCacheControl() {
  const btn = h("button", { onClick: doCleanSystemCaches }, "Clean system caches (admin)");
  invoke("system_cache_targets").then((ts) => {
    if (!(ts || []).some((t) => t.exists)) { btn.textContent = "No system caches to clear"; btn.disabled = true; }
  }).catch(() => {});
  return h("div", { class: "row", style: "gap:8px;justify-content:center;margin-top:8px" }, btn);
}
async function doCleanSystemCaches() {
  const ts = await invoke("system_cache_targets").catch(() => []);
  const present = (ts || []).filter((t) => t.exists);
  if (!present.length) return uiToast("No system caches to clear");
  if (!(await uiConfirm(
    `Clear root-owned system caches?\n\n${present.map((t) => `• ${t.label}`).join("\n")}\n\nThese belong to macOS and rebuild automatically. Removal is permanent (not sent to the Trash) and takes your admin password once.`,
    { danger: true, okLabel: "Clean (admin)" }))) return;
  let res;
  try { res = await invoke("clean_system_caches"); }
  catch (e) { return uiToast(String(e) === "Cancelled." ? "Cancelled." : `Clean failed: ${e}`, { danger: true }); }
  uiToast(`Reclaimed ${fmtBytes(res.freed_bytes)} of system cache.`);
  render();
}
// Flush the DNS resolver cache — maintenance (non-destructive), one admin prompt.
function flushDnsControl() {
  return h("div", { class: "row", style: "gap:8px;justify-content:center;margin-top:8px" },
    h("button", { onClick: doFlushDns }, "Flush DNS cache"));
}
async function doFlushDns() {
  if (!(await uiConfirm(
    "Flush the DNS cache?\n\nClears macOS's DNS resolver cache and restarts mDNSResponder — fixes stale DNS after a network change. Non-destructive; frees no disk. Takes your admin password.",
    { okLabel: "Flush DNS" }))) return;
  try { await invoke("flush_dns"); uiToast("DNS cache flushed."); }
  catch (e) { uiToast(`Flush failed: ${e}`, { danger: true }); }
}
async function doEmptyTrash() {
  const size = await invoke("trash_size").catch(() => 0);
  if (!size) return uiToast("Trash is already empty");
  if (!(await uiConfirm(
    `Permanently empty the Trash?\n\nThis deletes everything in your Trash (${fmtBytes(size)}) for good — it can't be undone.`,
    { danger: true, okLabel: "Empty Trash" }))) return;
  let res;
  try { res = await invoke("empty_trash"); }
  catch (e) { return uiToast(`Empty Trash failed: ${e}`, { danger: true }); }
  // A "freed 0" with no access is really a Full Disk Access problem, not an
  // empty Trash — macOS gates ~/.Trash behind it.
  if (res.full_disk_access === false && res.deleted_items === 0) {
    uiToast("Can't read the Trash — grant Tabibu Full Disk Access in System Settings → Privacy & Security, then Relaunch.", { danger: true });
    return render();
  }
  const failed = res.errors && res.errors.length;
  uiToast(failed
    ? `Freed ${fmtBytes(res.freed_bytes)} — ${res.errors.length} item(s) couldn't be deleted`
    : `Emptied the Trash — freed ${fmtBytes(res.freed_bytes)} (${res.deleted_items} item${res.deleted_items === 1 ? "" : "s"})`,
    { danger: !!failed });
  render();
}
function centeredSpinner(msg) { return h("div", { class: "center" }, h("div", { class: "spinner" }), h("p", {}, msg)); }
// Spinner with a Stop button for the long synchronous scans (whole-home
// duplicates, leftovers, security) — fires cancel_sync in the backend.
function cancellableSpinner(msg) {
  return h("div", { class: "center" }, h("div", { class: "spinner" }), h("p", {}, msg),
    h("button", { style: "margin-top:8px", onClick: () => invoke("cancel_sync").catch(() => {}) }, "Stop"));
}
function fdaNotice() {
  return h("div", { class: "notice" }, icon("lock-keyhole"),
    h("div", { class: "body" },
      h("h3", {}, "Grant Full Disk Access once for complete results"),
      h("p", {}, "macOS gates the Trash, other apps' containers and caches, and Safari/Mail data behind Full Disk Access. Tabibu can't enable it for you (Apple security). Turn Tabibu on in System Settings → Privacy & Security → Full Disk Access, then Relaunch (macOS applies it only on restart)."),
      // macOS 27.3 reworked this flow: warnings that steer users to Files & Folders,
      // and a listed-but-off app is denied silently (no prompt any more).
      h("p", { class: "dim", style: "font-size:11.5px;margin-top:6px" }, "On macOS 27.3 or later, adding an app shows a few warnings and suggests Files & Folders instead. Folder access only covers Desktop, Documents and Downloads — it can't reach the Trash or app caches — so continue to Full Disk Access. If Tabibu is already in the list but switched off, macOS now denies it without asking: switch it on. Still limited after a relaunch? Remove Tabibu with “–” and add it again."),
      h("div", { class: "row", style: "gap:8px;flex-wrap:wrap" },
        h("button", { class: "primary", onClick: openFdaSettings }, "Open Privacy Settings"),
        h("button", { onClick: relaunchApp }, "Relaunch Tabibu"),
        h("button", { onClick: recheckFDA }, "Re-check"))));
}
function openFdaSettings() {
  invoke("open_url", { url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" });
}
async function relaunchApp() {
  // Restarts the process so a just-granted FDA takes effect (macOS caches the
  // decision per-process). invoke never returns if the restart succeeds.
  try { await invoke("relaunch"); } catch (e) { uiToast(`Couldn't relaunch: ${e}`, { danger: true }); }
}
async function recheckFDA() {
  try { const info = await invoke("system_info"); state.fda = info.full_disk_access; } catch {}
  if (!state.fda) {
    uiToast("Still limited. If you just enabled Full Disk Access, Relaunch Tabibu — macOS applies it only on restart.", { danger: true });
  }
  updateFooter();
  render();
}

// =====================================================================
// Duplicates
// =====================================================================
const dupeState = { phase: "idle", groups: [], selection: new Set(), sizeFilter: 0 };
function duplicatesView() {
  setTitle("Duplicates", []);
  const d = dupeState;
  if (d.phase === "idle") {
    return setView(heroLanding("copy", "Find Duplicate Files",
      "Tabibu scans your whole Mac and compares files by content (not just name). You choose which copies to remove — nothing is deleted without your say-so.",
      ["Scans everything in your home", "Content-compared, not name-matched", "You pick exactly what to delete"],
      scanDupes));
  }
  if (d.phase === "scanning") return setView(cancellableSpinner("Comparing files by content across your Mac — this can take a while."));
  if (d.phase === "reclaiming") return setView(centeredSpinner("Moving duplicates to the Trash…"));
  if (d.phase === "error") return setView(centered("circle-alert", "Something went wrong", d.error, "Try Again", () => { d.phase = "idle"; render(); }));
  if (d.phase === "done") return setView(dupeResult());
  return setView(dupeReview());
}
// Always scans the whole Mac (the home tree) — no folder choice.
async function scanDupes() {
  const d = dupeState;
  d.phase = "scanning"; d.groups = []; d.selection = new Set(); d.sizeFilter = 0;
  render();
  try {
    d.groups = await invoke("find_duplicates", { root: null, minSize: 4096 });
    d.phase = d.groups.length ? "review" : "idle";
    if (!d.groups.length) uiToast("No duplicate files found.");
  } catch (e) {
    if (/cancel/i.test(String(e))) { d.phase = "idle"; } else { d.phase = "error"; d.error = String(e); }
  }
  render();
}
function dupeReclaimBytes() {
  let t = 0;
  for (const g of dupeState.groups) for (const p of g.paths) if (dupeState.selection.has(p)) t += Number(g.size_bytes);
  return t;
}
function dupeReview() {
  const d = dupeState;
  const wrap = h("div", { class: "review" });
  const totDup = d.groups.reduce((a, g) => a + Number(g.size_bytes) * Math.max(g.paths.length - 1, 0), 0);
  wrap.append(h("div", { class: "row", style: "padding:16px 24px" },
    h("div", {}, h("div", { style: "font-weight:600" }, `${d.groups.length} duplicate sets · up to ${fmtBytes(totDup)} reclaimable`),
      h("div", { class: "dim", style: "font-size:11px" }, "Tick the copies to delete. The newest in each set is marked — but you can remove any copy you choose."))));
  const min = d.sizeFilter || 0;
  const groups = min ? d.groups.filter((g) => Number(g.size_bytes) >= min) : d.groups;
  wrap.append(sizeFilterBar(min, (b) => { d.sizeFilter = b; render(); },
    min ? `Showing ${groups.length} of ${d.groups.length} sets` : null));
  const list = h("div", { class: "list" });
  if (!groups.length) list.append(h("div", { class: "dim", style: "padding:20px 24px;font-size:12px" }, "No duplicate sets at or above this size. Lower the size filter to see more."));
  for (const g of groups) {
    const box = h("div", { class: "dupe-group" }, h("div", { class: "gh" }, `${fmtBytes(g.size_bytes)} each · ${g.paths.length} copies`));
    g.paths.forEach((p, idx) => box.append(dupePathRow(g, p, idx)));
    list.append(box);
  }
  wrap.append(list);
  const bar = h("div", { class: "reclaim-bar" });
  // Hold live element refs so updates target THIS view's nodes (no global
  // getElementById by a literal id that could collide with another pane).
  dupeState.listEl = list;
  dupeState.barEl = bar;
  renderDupeBar(bar);
  wrap.append(bar);
  return wrap;
}
// Every copy is independently selectable (incl. the newest) + revealable.
function dupePathRow(g, p, idx) {
  const labelEls = [h("span", { class: "mono", style: "font-size:12px", title: p }, displayPath(p))];
  if (idx === 0) labelEls.push(h("span", { class: "keep" }, "newest"));
  return selectableRow({
    rowClass: "dupe-path selectable", checked: dupeState.selection.has(p), path: p,
    content: [h("div", { style: "flex:1;min-width:0;display:flex;align-items:center;gap:8px;overflow:hidden" }, ...labelEls)],
    onToggle: (on) => { if (on) dupeState.selection.add(p); else dupeState.selection.delete(p); updateDupeBar(); },
  });
}
// Reflect the selection set onto the existing checkboxes without rebuilding the
// (potentially huge) list — used by the bulk select/clear buttons.
function syncDupeRows() {
  if (!dupeState.listEl) return;
  dupeState.listEl.querySelectorAll("input[type=checkbox]").forEach((cb) => {
    if (cb.dataset.path !== undefined) cb.checked = dupeState.selection.has(cb.dataset.path);
  });
}
function updateDupeBar() { if (dupeState.barEl && dupeState.barEl.isConnected) renderDupeBar(dupeState.barEl); }
function renderDupeBar(bar) {
  renderActionBar(bar, {
    selectLabel: "Select all but newest",
    // Respect the active size filter: only groups currently shown.
    onSelectAll: () => { const min = dupeState.sizeFilter || 0; dupeState.groups.forEach((g) => { if (Number(g.size_bytes) >= min) g.paths.slice(1).forEach((p) => dupeState.selection.add(p)); }); syncDupeRows(); updateDupeBar(); },
    clearLabel: "Clear",
    onClear: () => { dupeState.selection.clear(); syncDupeRows(); updateDupeBar(); },
    bytes: dupeReclaimBytes(), count: dupeState.selection.size,
    onTrash: reclaimDupes,
  });
}
async function reclaimDupes() {
  const d = dupeState;
  if (d.selection.size === 0) return;
  // Guard against deleting every copy of a file (data loss). Trash is
  // recoverable, but warn clearly.
  const wiped = d.groups.filter((g) => g.paths.every((p) => d.selection.has(p))).length;
  let msg = `Move ${d.selection.size} duplicate file(s) (${fmtBytes(dupeReclaimBytes())}) to the Trash?`;
  if (wiped > 0) msg += `\n\n⚠ ${wiped} set(s) have ALL copies selected — every copy will be trashed (recoverable from the Trash).`;
  if (!(await uiConfirm(msg, { danger: true, okLabel: "Move to Trash" }))) return;
  const items = [];
  for (const g of d.groups) {
    const keeper = g.paths[0];
    for (const p of g.paths) if (d.selection.has(p))
      items.push({ path: p, category: "Duplicate", size_bytes: g.size_bytes, tier: "Review",
        reason: `Duplicate of ${keeper.split("/").pop()}`, selected: true, action: "Trash" });
  }
  d.phase = "reclaiming"; render();
  // Whole-home scope; the engine still protects Documents/Desktop/Pictures/
  // Mail/iCloud via the denylist (those are reported skipped, never touched).
  invoke("reclaim", { items, extraRoots: [state.home] })
    .then((r) => { d.phase = "done"; d.report = r; render(); })
    .catch((e) => { d.phase = "error"; d.error = String(e); render(); });
}
function dupeResult() {
  const r = dupeState.report;
  const c = h("div", { class: "center" }, icon("sparkles", "glyph"),
    h("h2", {}, `${fmtBytes(r.reclaimed_bytes)} reclaimed`),
    h("p", {}, `${r.succeeded} duplicate${r.succeeded === 1 ? "" : "s"} moved to the Trash`
      + (r.failed ? ` · ${r.failed} skipped` : "")));
  // Show skipped items (e.g. copies in protected folders left untouched) so the
  // user understands why a selection wasn't fully removed.
  const sb = skippedBox(r, "Skipped (left untouched):");
  if (sb) c.append(sb);
  c.append(h("button", { class: "primary", onClick: () => { dupeState.phase = "idle"; dupeState.groups = []; dupeState.selection = new Set(); render(); } }, "Done"));
  return c;
}

// =====================================================================
// Disk (treemap)
// =====================================================================
const diskState = { loading: true, root: null, stack: [], error: null };
async function diskView() {
  setTitle("Disk", []);
  if (diskState.loading) {
    setView(centeredSpinner("Measuring your home folder…"));
    try {
      const tree = await invoke("size_tree", { root: state.home, maxDepth: 4 });
      diskState.root = tree; diskState.stack = [tree]; diskState.loading = false;
      if (state.current === "disk") diskView();
    } catch (e) { diskState.error = String(e); diskState.loading = false; if (state.current === "disk") diskView(); }
    return;
  }
  if (diskState.error) return setView(centered("circle-alert", "Couldn't read the disk", diskState.error, "Retry", () => { diskState.loading = true; diskState.error = null; diskView(); }));
  const node = diskState.stack[diskState.stack.length - 1];
  const wrap = h("div", {});
  // Free-space + SMART header (fetched once, cached on diskState).
  const hdr = h("div", { class: "row", style: "padding:14px 24px 4px", id: "disk-hdr" });
  wrap.append(hdr);
  if (!diskState.meta) {
    Promise.all([invoke("disk_space").catch(() => null), invoke("smart_status").catch(() => "Unknown")])
      .then(([disk, smart]) => { diskState.meta = { disk, smart }; const el = document.getElementById("disk-hdr"); if (el) fillDiskHeader(el); });
  } else { fillDiskHeader(hdr); }
  // breadcrumb
  const crumbs = h("div", { class: "crumbs" });
  diskState.stack.forEach((n, idx) => {
    if (idx) crumbs.append(icon("chevron-right"));
    const name = n.path.split("/").pop() || n.path;
    crumbs.append(h("span", { class: "c" + (idx === diskState.stack.length - 1 ? " last" : ""),
      onClick: () => { if (idx < diskState.stack.length - 1) { diskState.stack = diskState.stack.slice(0, idx + 1); diskView(); } } }, name));
  });
  wrap.append(crumbs);
  wrap.append(treemap(node));
  setView(wrap);
}
function fillDiskHeader(el) {
  const m = diskState.meta || {};
  el.innerHTML = "";
  if (m.disk) {
    const usedPct = Math.round((1 - m.disk.available_bytes / Math.max(m.disk.total_bytes, 1)) * 100);
    el.append(h("span", { style: "font-weight:600" }, `${fmtDisk(m.disk.available_bytes)} free`),
      h("span", { class: "dim" }, `of ${fmtDisk(m.disk.total_bytes)} · ${usedPct}% used`));
  }
  el.append(h("div", { class: "spacer" }));
  const ok = m.smart === "Verified";
  el.append(h("span", { class: "dim", style: "font-size:12px" }, "SMART:"),
    h("span", { style: `font-weight:600;color:${ok ? "var(--tier-safe)" : "var(--text-dim)"}` }, m.smart || "Unknown"));
}
function treemap(node) {
  const box = h("div", { class: "treemap", style: "height:520px" });
  // Physical on-disk size (szOf), so tiles reflect real usage, not inflated logical size.
  const kids = (node.children || []).filter((c) => szOf(c) > 0).sort((a, b) => szOf(b) - szOf(a));
  const total = kids.reduce((a, c) => a + szOf(c), 0) || 1;
  // slice-and-dice
  const W = 100; let offset = 0;
  kids.forEach((c) => {
    const frac = szOf(c) / total;
    const hue = 165 + (c.path.length % 6) * 8;
    const tile = h("div", { class: "tile",
      style: `left:${offset}%;top:0;width:${frac * W}%;height:100%;background:hsl(${hue} 42% 46%)`,
      title: `${displayPath(c.path)} — ${fmtBytes(szOf(c))}`,
      onClick: () => { if (c.is_dir && (c.children || []).length) { diskState.stack.push(c); diskView(); } } });
    if (frac * W > 6) tile.append(h("div", { class: "tn" }, c.path.split("/").pop()), h("div", { class: "ts" }, fmtBytes(szOf(c))));
    box.append(tile);
    offset += frac * W;
  });
  if (!kids.length) box.append(h("div", { class: "center" }, h("p", { class: "dim" }, "This folder is empty or unreadable.")));
  return box;
}

// =====================================================================
// Space Analyzer — bubble map + drill-down list, with reversible removal
// =====================================================================
// Rooted at the WHOLE DISK ("/"). One folder at a time: its contents as a list
// on the left and as circle-packed bubbles on the right (area ∝ on-disk size).
// Click a folder (row or bubble) to drill in; back/forward + breadcrumb to move
// around. Tick anything to move it to the Trash (reversible). Sizes are real
// on-disk usage (alloc_bytes, du-style), never inflated logical size. The backend
// `reclaim` always routes through the Trash and REFUSES system paths and anything
// that contains one (/System, /usr, /Library, /Users, ~/Library…) — those ARE
// reachable from a "/" walk, so that refusal is the real guard, not the UI.
// `trail` is the open folder's node chain (root → cwd); `back`/`fwd` hold earlier
// trails. `gen` counts scans: an async result (scan or lazy load) that started
// under an older generation is stale and must not touch the current tree's state.
const spaceState = { phase: "idle", root: null, trail: [], back: [], fwd: [], sel: new Map(), error: null, report: null, freedBytes: 0, gen: 0, disk: null };
// Physical (on-disk) size of a node — the du-style number. Falls back to logical
// only if an older payload lacks alloc_bytes. The whole view sizes/sorts on this.
const szOf = (n) => Number(n.alloc_bytes ?? n.size_bytes) || 0;
// Whole-disk root. The size_tree command skips the macOS firmlink-duplicate /
// synthetic mounts itself (tabibu_walk::macos_disk_excludes), so a "/" scan shows
// real usage without double-counting the data volume.
const DISK_ROOT = "/";
const nodeName = (n) => n.path === "/" ? "Macintosh HD" : (n.path.split("/").pop() || n.path);

function spaceView() {
  setTitle("Space Analyzer", []);
  const s = spaceState;
  if (s.phase === "idle") {
    return setView(heroLanding("folder-search", "Space Analyzer",
      "See exactly what's filling your disk as a bubble map — the bigger the bubble, the more space it takes. Click into any folder, then move whatever you don't need to the Trash (reversible). Sizes are real on-disk usage, not inflated logical size.",
      ["Bubble map of every folder", "Every folder viewable and removable", "Real on-disk sizes (du-style)"],
      startSpaceScan));
  }
  // Error is checked BEFORE the busy phases so a failed scan isn't trapped behind
  // the scanning spinner (phase stays "scanning" on a rejected walk).
  if (s.error) return setView(centered("circle-alert", "Couldn't scan the disk", s.error, "Back", () => { s.phase = "idle"; s.error = null; spaceView(); }));
  if (s.phase === "scanning") return setView(cancellableSpinner("Measuring your disk…"));
  if (s.phase === "reclaiming") return setView(centeredSpinner("Moving selected items to the Trash…"));
  if (s.phase === "review") return setView(spaceReview());
  if (s.phase === "done") return setView(spaceResult());
  if (!s.root || !s.trail.length) { s.phase = "idle"; return spaceView(); } // defensive: nothing to show → landing
  setView(spaceBrowse());
}

function startSpaceScan() {
  const s = spaceState;
  s.phase = "scanning"; s.error = null; s.sel.clear(); s.root = null; s.trail = []; s.back = []; s.fwd = [];
  spaceInflight.clear(); // a load still in flight belongs to the old tree
  const gen = ++s.gen;
  spaceView();
  // Disk capacity for the footer bar; optional, the view works without it.
  invoke("disk_space").then((d) => {
    s.disk = d;
    if (gen === s.gen && state.current === "space" && s.phase === "browse") spaceView();
  }).catch(() => {});
  // Load several levels up front (the walk already sizes the WHOLE subtree
  // regardless of depth — maxDepth only bounds how many levels are retained), so
  // the first few drill-downs are instant; deeper folders lazy-load on open.
  invoke("size_tree", { root: DISK_ROOT, maxDepth: 3 })
    .then((root) => {
      if (gen !== s.gen) return; // superseded by a newer scan
      s.root = root; s.trail = [root];
      s.phase = "browse";
    })
    // Stop is not a failure: go back to the landing, don't show an error screen.
    .catch((e) => { if (gen !== s.gen) return; if (isWalkCancel(e)) s.phase = "idle"; else s.error = String(e); })
    .finally(() => { if (gen === s.gen && state.current === "space") spaceView(); });
}
// The walker's error text when a scan is stopped (`WalkError::Cancelled`).
const isWalkCancel = (e) => String(e).includes("walk cancelled");

// Paths whose children are being fetched right now (guards double fetches).
const spaceInflight = new Set();
// Navigate to `trail` (a node chain), remembering where we were for Back.
function spaceGo(trail) {
  const s = spaceState;
  s.back.push(s.trail); s.fwd = []; s.trail = trail;
  spaceLoad(trail[trail.length - 1], true); // opening a folder retries a stopped load
  spaceView();
}
const spaceOpen = (node) => spaceGo(spaceState.trail.concat(node));
function spaceStep(from, to) {
  const s = spaceState;
  if (!from.length) return;
  to.push(s.trail); s.trail = from.pop();
  spaceLoad(s.trail[s.trail.length - 1]);
  spaceView();
}
// Lazy-load a folder's children the first time it is opened. Two levels per
// fetch: every fetch walks the whole subtree to size it whatever depth is kept,
// so keeping two means half as many walks while drilling down.
function spaceLoad(node, retry = false) {
  const s = spaceState;
  if (retry) node._stopped = false;
  if (node._stopped || !node.is_dir || node._loaded || (node.children && node.children.length) || szOf(node) === 0 || spaceInflight.has(node.path)) return;
  spaceInflight.add(node.path);
  const gen = s.gen;
  invoke("size_tree", { root: node.path, maxDepth: 2 })
    .then((fresh) => { node.children = fresh.children || []; node._loaded = true; node._error = null; })
    .catch((e) => {
      if (gen !== s.gen) return; // this folder belonged to an older scan
      // A stopped walk leaves the folder unloaded and says so (Retry / opening it
      // again reloads); a real failure is remembered and shown. Neither may look
      // like an empty folder.
      if (isWalkCancel(e)) node._stopped = true;
      else { node.children = []; node._loaded = true; node._error = String(e); }
    })
    .finally(() => {
      if (gen !== s.gen) return;
      spaceInflight.delete(node.path);
      if (state.current === "space" && s.phase === "browse") spaceView();
    });
}

// Selected paths with nested descendants removed: if a folder AND something
// nested inside it are both selected, keep only the folder. Trashing the folder
// removes the child too — otherwise we'd double-count and the child's reclaim
// would fail once its parent is already gone.
function prunedSelection() {
  const paths = [...spaceState.sel.keys()].sort(); // ancestors sort before their descendants
  const kept = [];
  for (const p of paths) {
    if (!kept.some((k) => p === k || p.startsWith(k + "/"))) kept.push(p);
  }
  return kept;
}
const selEntry = (c) => ({ bytes: szOf(c), count: Number(c.count) || 0 });
function toggleSel(c) {
  const s = spaceState;
  if (spaceLocked(c.path)) return;
  if (s.sel.has(c.path)) s.sel.delete(c.path);
  else s.sel.set(c.path, selEntry(c));
  spaceView();
}
const LOCKED_TIP = "Protected — your keychains hold passwords and can't be removed";
// At the disk root: used space that no folder walk can see — the APFS system
// volumes (Preboot, VM swap, Recovery), local snapshots, purgeable space, and
// folders this app can't read. Shown so the root adds up to the disk's real
// "used" figure instead of silently coming up short. Never selectable.
function spaceHiddenBytes(cwd) {
  const d = spaceState.disk;
  if (cwd.path !== DISK_ROOT || !d) return 0;
  const total = Number(d.total_bytes), gap = total - Number(d.available_bytes) - szOf(cwd);
  return gap > total * 0.005 ? gap : 0; // ignore rounding-level differences
}
const HIDDEN_NAME = "System & hidden space";
const HIDDEN_TIP = "Used space that isn't in any folder: macOS system volumes (Preboot, VM swap, Recovery), local Time Machine snapshots, purgeable space, and folders Tabibu can't read. macOS manages it — it can't be moved to the Trash.";
const canDrill = (c) => c.is_dir && szOf(c) > 0;
// "6 Dec 2026 at 13:01" in the user's locale (walker gives Unix seconds).
const fmtModified = (secs) => new Date(secs * 1000).toLocaleString(undefined,
  { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const itemsLabel = (n) => { n = Number(n) || 0; return `${n.toLocaleString()} item${n === 1 ? "" : "s"}`; };

function spaceBrowse() {
  const s = spaceState;
  const cwd = s.trail[s.trail.length - 1];
  const wrap = h("div", { class: "space" });

  // top bar: back / forward, breadcrumb, rescan
  const crumbs = h("div", { class: "space-crumbs" });
  s.trail.forEach((n, i) => {
    if (i) crumbs.append(icon("chevron-right", "sep"));
    const last = i === s.trail.length - 1;
    crumbs.append(h("button", { class: "crumb" + (last ? " last" : ""), disabled: last ? "" : null,
      onClick: () => spaceGo(s.trail.slice(0, i + 1)) }, icon(i ? "folder" : "hard-drive"), nodeName(n)));
  });
  wrap.append(h("div", { class: "space-top" },
    h("button", { class: "nav-btn", title: "Back", "aria-label": "Back", disabled: s.back.length ? null : "",
      onClick: () => spaceStep(s.back, s.fwd) }, icon("chevron-left")),
    h("button", { class: "nav-btn", title: "Forward", "aria-label": "Forward", disabled: s.fwd.length ? null : "",
      onClick: () => spaceStep(s.fwd, s.back) }, icon("chevron-right")),
    crumbs,
    h("button", { onClick: startSpaceScan }, "Rescan")));
  // Without Full Disk Access, protected folders (Mail, other apps' data, the
  // Trash…) can't be read and show as empty — say so instead of under-reporting.
  if (!state.fda) wrap.append(fdaNotice());

  // Row ↔ bubble hover link: hovering either lights up both.
  const linked = new Map();
  const link = (path, el) => {
    if (!linked.has(path)) linked.set(path, []);
    linked.get(path).push(el);
    el.addEventListener("mouseenter", () => linked.get(path).forEach((x) => x.classList.add("hot")));
    el.addEventListener("mouseleave", () => linked.get(path).forEach((x) => x.classList.remove("hot")));
    return el;
  };

  wrap.append(h("div", { class: "space-main" }, spacePanel(cwd, link), spaceStage(cwd, link)));
  wrap.append(spaceFooter());
  return wrap;
}

// Left: the open folder's header + its contents, largest first.
function spacePanel(cwd, link) {
  const s = spaceState;
  const kids = cwd.children || [];
  const hidden = spaceHiddenBytes(cwd);
  const panel = h("div", { class: "space-panel" },
    h("div", { class: "space-head" }, icon(cwd.path === "/" ? "hard-drive" : "folder", "big"),
      h("div", { style: "min-width:0" },
        h("div", { class: "t", title: displayPath(cwd.path) }, nodeName(cwd)),
        h("div", { class: "dim" }, `${fmtBytes(szOf(cwd) + hidden)}${hidden ? " used" : ""}  |  ${itemsLabel(cwd.count)}`))));
  // Scroll is kept per folder: re-rendering the same folder keeps its place,
  // opening another one starts at its top (largest entries).
  const list = h("div", { class: "space-list", "data-keep-scroll": `space-list:${cwd.path}` });
  // Children are sorted largest-first, so the first page holds what matters. A
  // folder with 10,000 entries would otherwise put 10,000 rows in the DOM and
  // rebuild them on every click.
  const shown = Math.min(kids.length, cwd._limit || SPACE_PAGE);
  let hiddenRow = hidden ? h("div", { class: "srow hidden", title: HIDDEN_TIP },
    h("span", { class: "nocheck" }), icon("lock-keyhole", "ficon"),
    h("span", { class: "nm" }, HIDDEN_NAME), h("span", { class: "sz" }, fmtBytes(hidden))) : null;
  for (const c of kids.slice(0, shown)) {
    if (hiddenRow && hidden >= szOf(c)) { list.append(hiddenRow); hiddenRow = null; } // in size order
    const on = s.sel.has(c.path), locked = spaceLocked(c.path);
    list.append(link(c.path, h("div", { class: "srow" + (on ? " on" : "") + (canDrill(c) ? " drill" : ""),
      title: displayPath(c.path), onClick: () => (canDrill(c) ? spaceOpen(c) : toggleSel(c)) },
      h("input", { type: "checkbox", checked: on ? "" : null, disabled: locked ? "" : null, title: locked ? LOCKED_TIP : null,
        "aria-label": `Select ${nodeName(c)}`, onClick: (e) => { e.stopPropagation(); toggleSel(c); } }),
      icon(c.is_dir ? "folder" : "file", "ficon" + (c.is_dir ? " dir" : "")),
      h("span", { class: "nm" }, nodeName(c)),
      h("span", { class: "sz" }, fmtBytes(szOf(c))),
      revealBtn(c.path))));
  }
  if (hiddenRow) list.append(hiddenRow);
  if (shown < kids.length) {
    const rest = kids.slice(shown);
    list.append(h("div", { class: "srow drill", onClick: () => { cwd._limit = shown + SPACE_PAGE; spaceView(); } },
      icon("chevron-right", "ficon"),
      h("span", { class: "nm dim" }, `Show ${Math.min(rest.length, SPACE_PAGE).toLocaleString()} more of ${rest.length.toLocaleString()}…`),
      h("span", { class: "sz" }, fmtBytes(rest.reduce((a, c) => a + szOf(c), 0)))));
  }
  panel.append(list);
  return panel;
}
const SPACE_PAGE = 200; // rows shown per folder before a "show more" row

// Right: the open folder's biggest children as packed bubbles (area ∝ size);
// everything past the first BUBBLES_MAX folds into one "Other items" bubble.
const BUBBLES_MAX = 9;
function spaceStage(cwd, link) {
  const s = spaceState;
  const stage = h("div", { class: "space-stage" });
  if (spaceInflight.has(cwd.path)) {
    stage.append(h("div", { class: "space-msg" }, h("div", { class: "spinner" }), "Measuring this folder…"));
    return stage;
  }
  if (cwd._stopped) {
    stage.append(h("div", { class: "space-msg" }, icon("circle-alert"), "Loading this folder was stopped.",
      h("button", { onClick: () => { spaceLoad(cwd, true); spaceView(); } }, "Retry")));
    return stage;
  }
  if (cwd._error) {
    stage.append(h("div", { class: "space-msg" }, icon("circle-alert"), "Couldn't read this folder — it may need Full Disk Access."));
    return stage;
  }
  const kids = (cwd.children || []).filter((c) => szOf(c) > 0);
  const hidden = spaceHiddenBytes(cwd);
  if (!kids.length && !hidden) {
    stage.append(h("div", { class: "space-msg" }, icon("folder"), "This folder is empty."));
    return stage;
  }
  const top = kids.length > BUBBLES_MAX + 1 ? kids.slice(0, BUBBLES_MAX) : kids;
  const rest = kids.slice(top.length);
  const items = top.map((c) => ({ node: c, bytes: szOf(c) }));
  if (rest.length) items.push({ other: rest.length, bytes: rest.reduce((a, c) => a + szOf(c), 0) });
  if (hidden) items.push({ hidden: true, bytes: hidden });
  items.sort((a, b) => b.bytes - a.bytes); // pack largest first

  // Radius ∝ √bytes (area ∝ size), floored so a 4 KB file beside a 40 GB folder
  // is still a visible, clickable bubble.
  const rmax = Math.sqrt(items[0].bytes);
  const circles = packCircles(items.map((it) => Math.max(Math.sqrt(it.bytes), rmax * 0.2)));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of circles) { x0 = Math.min(x0, c.x - c.r); y0 = Math.min(y0, c.y - c.r); x1 = Math.max(x1, c.x + c.r); y1 = Math.max(y1, c.y + c.r); }
  const W = x1 - x0, H = y1 - y0;
  const box = h("div", { class: "bubbles", style: `aspect-ratio:${W} / ${H};width:min(92cqw, calc(92cqh * ${W / H}))` });
  const tip = h("div", { class: "btip", role: "tooltip" });

  items.forEach((it, i) => {
    const c = circles[i];
    const d = (2 * c.r) / W; // diameter as a fraction of the box width
    const pos = `left:${((c.x - c.r - x0) / W) * 100}%;top:${((c.y - c.r - y0) / H) * 100}%;width:${d * 100}%;--d:${d};animation-delay:${i * 25}ms`;
    const size = d >= 0.2 ? " lg" : d >= 0.11 ? " md" : " sm"; // name+size / name / icon only
    if (it.other || it.hidden) {
      box.append(h("div", { class: "bubble other" + size, style: pos,
        title: it.hidden ? HIDDEN_TIP : `${it.other.toLocaleString()} smaller items · ${fmtBytes(it.bytes)} — listed on the left` },
        icon(it.hidden ? "lock-keyhole" : "files", "bi"), h("span", { class: "bn" }, it.hidden ? HIDDEN_NAME : "Other items"),
        h("span", { class: "bs" }, fmtBytes(it.bytes))));
      return;
    }
    const n = it.node, on = s.sel.has(n.path), locked = spaceLocked(n.path);
    const b = h("button", { class: "bubble" + size + (on ? " on" : "") + (n.is_dir ? " dir" : " file"), style: pos,
      "aria-label": `${nodeName(n)}, ${fmtBytes(it.bytes)}${canDrill(n) ? ", open folder" : ""}`,
      onClick: () => (canDrill(n) ? spaceOpen(n) : toggleSel(n)) },
      icon(n.is_dir ? "folder" : "file", "bi"),
      h("span", { class: "bn" }, nodeName(n)),
      h("span", { class: "bs" }, fmtBytes(it.bytes)));
    // Selection dot on the bubble's upper-left rim (shown on hover / when ticked).
    const pick = h("input", { type: "checkbox", class: "bpick", checked: on ? "" : null, disabled: locked ? "" : null,
      title: locked ? LOCKED_TIP : `Select ${nodeName(n)}`, "aria-label": `Select ${nodeName(n)}`,
      style: `left:${((c.x - c.r * 0.72 - x0) / W) * 100}%;top:${((c.y - c.r * 0.72 - y0) / H) * 100}%`,
      onClick: (e) => { e.stopPropagation(); toggleSel(n); } });
    const show = () => {
      tip.replaceChildren(h("div", { class: "tn" }, nodeName(n)),
        h("div", {}, `Size: ${fmtBytes(it.bytes)}${n.is_dir ? `  |  ${itemsLabel(n.count)}` : ""}`),
        ...(n.modified ? [h("div", {}, `Modified: ${fmtModified(n.modified)}`)] : []), // replaceChildren would print "null"
        h("div", { class: "tp" }, displayPath(n.path)));
      // Beside the bubble, on whichever side has more room.
      const right = c.x - x0 < W / 2;
      tip.style.left = right ? `${((c.x + c.r * 0.6 - x0) / W) * 100}%` : "";
      tip.style.right = right ? "" : `${((x1 - c.x + c.r * 0.6) / W) * 100}%`;
      tip.style.top = `${((c.y - y0) / H) * 100}%`;
      tip.classList.add("show");
    };
    const hide = () => tip.classList.remove("show");
    for (const el of [b, pick]) {
      el.addEventListener("mouseenter", show); el.addEventListener("mouseleave", hide);
      el.addEventListener("focus", show); el.addEventListener("blur", hide);
      link(n.path, el);
    }
    box.append(b, pick);
  });
  box.append(tip);
  stage.append(box);
  return stage;
}

// Greedy front-placement circle packing for a handful of circles (≤ 10): place
// each (largest first) at the non-overlapping spot nearest the centre, trying
// positions tangent to every placed circle and to every placed pair. Slightly
// favours horizontal spread to suit a wide stage.
// ponytail: O(n³) candidates — fine for ≤ 10 bubbles; d3-hierarchy's pack if this ever shows hundreds.
function packCircles(radii, gap = 0.04) {
  const placed = [];
  for (const r0 of radii) {
    const r = r0 * (1 + gap);
    if (!placed.length) { placed.push({ x: 0, y: 0, r }); continue; }
    let best = null;
    const tryAt = (x, y) => {
      if (placed.some((q) => Math.hypot(q.x - x, q.y - y) < q.r + r - 1e-9)) return;
      const score = Math.hypot(x / 1.35, y);
      if (!best || score < best.score) best = { x, y, score };
    };
    for (const a of placed) {
      for (let k = 0; k < 16; k++) { const t = (k * Math.PI) / 8; tryAt(a.x + (a.r + r) * Math.cos(t), a.y + (a.r + r) * Math.sin(t)); }
      for (const b of placed) {
        if (a === b) continue;
        // Centres at distance a.r+r from a and b.r+r from b: intersect two circles.
        const dx = b.x - a.x, dy = b.y - a.y, dd = Math.hypot(dx, dy);
        const ra = a.r + r, rb = b.r + r;
        if (dd === 0 || dd > ra + rb) continue;
        const l = (ra * ra - rb * rb + dd * dd) / (2 * dd), hh = Math.sqrt(Math.max(0, ra * ra - l * l));
        const mx = a.x + (l * dx) / dd, my = a.y + (l * dy) / dd;
        tryAt(mx + (hh * dy) / dd, my - (hh * dx) / dd);
        tryAt(mx - (hh * dy) / dd, my + (hh * dx) / dd);
      }
    }
    placed.push({ x: best.x, y: best.y, r });
  }
  return placed.map((p) => ({ x: p.x, y: p.y, r: p.r / (1 + gap) }));
}

// "1 item in total" / "12 items in total" — the pick itself plus everything in it
// (folders included, so not "files").
const nItems = (n) => `${itemsLabel(n)} in total`;
// Totals over the de-duplicated selection, using physical on-disk bytes.
function spaceSelTotals() {
  const s = spaceState;
  const paths = prunedSelection();
  let bytes = 0, items = 0;
  for (const p of paths) { const v = s.sel.get(p) || {}; bytes += v.bytes || 0; items += 1 + (v.count || 0); }
  return { paths, bytes, items };
}

function spaceFooter() {
  const s = spaceState;
  const { paths, bytes, items } = spaceSelTotals();
  const n = paths.length;
  const d = s.disk, used = d ? Number(d.total_bytes) - Number(d.available_bytes) : 0;
  return h("div", { class: "reclaim-bar space-foot" },
    d && Number(d.total_bytes) > 0 ? h("div", { class: "space-disk" },
      h("div", { class: "row" }, h("b", {}, "Macintosh HD"), h("span", { class: "dim" }, `${fmtBytes(used)} of ${fmtBytes(Number(d.total_bytes))} used`)),
      h("div", { class: "bar" }, h("i", { style: `width:${(used / Number(d.total_bytes)) * 100}%` }))) : null,
    h("div", { class: "space-selsum" }, icon("info"), n
      ? `${n} selected  |  ${fmtBytes(bytes)} · ${nItems(items)}`
      : h("span", { class: "dim" }, "No items selected  |  click a bubble to open it, tick to remove")),
    h("div", { style: "flex:1" }),
    n ? h("button", { onClick: () => { s.sel.clear(); spaceView(); } }, "Clear") : null,
    // Two paths, as requested: review the exact list first, OR trash directly.
    n ? h("button", { style: "margin-left:8px", onClick: () => { s.phase = "review"; spaceView(); } }, "Review…") : null,
    h("button", { class: "danger", style: "margin-left:8px", disabled: n ? null : "", onClick: () => doSpaceRemove(false) }, "Move to Trash"));
}

// Review screen: the exact de-duped list that will be trashed, with per-item
// removal and an out-of-home flag, before committing. Reached via "Review…".
function spaceReview() {
  const s = spaceState;
  const refresh = () => { if (!spaceSelTotals().paths.length) s.phase = "browse"; spaceView(); };
  const { paths, bytes, items } = spaceSelTotals();
  const outside = paths.filter((p) => !underHome(p)).length;
  const personal = paths.filter(spaceReviewOnly).length;
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "notice", style: "margin:16px 24px 0;align-items:center" },
    icon("trash-2"),
    h("div", { class: "body", style: "margin:0" },
      h("h3", {}, "Review before removing"),
      h("p", { style: "margin:0" },
        `${paths.length} item(s) · ${fmtBytes(bytes)} · ${nItems(items)} — all reversible (Trash).`
        + (outside ? `  ⚠️ ${outside} outside your home folder.` : "")
        + (personal ? `  ⚠️ ${personal} with mail, messages or device backups.` : ""))),
    h("div", { style: "flex:1" }),
    h("button", { onClick: () => { s.phase = "browse"; spaceView(); } }, "Back")));
  const list = h("div", { class: "list" });
  for (const p of paths) {
    const v = s.sel.get(p) || {};
    const name = p.split("/").pop() || p;
    list.append(h("div", { class: "item" },
      icon(underHome(p) ? "folder" : "circle-alert", "ficon"),
      h("div", { class: "path" },
        h("div", { class: "nm", title: displayPath(p) }, name),
        h("div", { class: "reason" }, displayPath(p))),
      underHome(p) ? null : h("span", { class: "badge Review wide" }, "Outside home"),
      spaceReviewOnly(p) ? h("span", { class: "badge Review wide" }, "Personal data") : null,
      h("span", { class: "isize" }, fmtBytes(v.bytes || 0)),
      h("button", { title: "Remove from selection", onClick: () => { s.sel.delete(p); refresh(); } }, "✕")));
  }
  wrap.append(list);
  wrap.append(h("div", { class: "reclaim-bar" },
    h("div", {}, `${paths.length} selected · ${fmtBytes(bytes)}`),
    h("div", { style: "flex:1" }),
    h("button", { onClick: () => { s.phase = "browse"; spaceView(); } }, "Back"),
    // Reviewed items go straight to Trash — EXCEPT any outside the home folder
    // or holding personal data (Mail, Messages…), which still route through the
    // strong confirm (doSpaceRemove), so the Review path never narrows that guard.
    h("button", { class: "danger", style: "margin-left:8px", disabled: paths.length ? null : "",
      onClick: () => (spaceSelTotals().paths.some((p) => !underHome(p) || spaceReviewOnly(p))
        ? doSpaceRemove(true) : spaceReclaim(true)) }, "Move to Trash")));
  return wrap;
}

// A quick confirm (flagging anything outside home or personal), then trash.
// `reviewed` is true only when called from the Review screen: Mail, Messages and
// device backups are never taken by the direct button — it opens Review instead.
async function doSpaceRemove(reviewed) {
  const { paths, bytes, items } = spaceSelTotals(); // de-duped, physical bytes
  if (!paths.length) return;
  const personal = paths.filter(spaceReviewOnly);
  if (personal.length && !reviewed) {
    spaceState.phase = "review"; spaceView();
    uiToast(`${displayPath(personal[0])} holds personal data — review the list, then move it to the Trash from here.`);
    return;
  }
  const outside = paths.filter((p) => !underHome(p));
  const warn = (outside.length
    ? `\n\n⚠️ ${outside.length} of these are OUTSIDE your home folder (e.g. ${displayPath(outside[0])}) — system, app, or other-user locations. Only move them if you're sure.`
    : "") + (personal.length
    ? `\n\n⚠️ This includes your mail, messages or device backups (e.g. ${displayPath(personal[0])}). The app that owns them loses that data.`
    : "");
  const ok = await uiConfirm(
    `Move ${paths.length} item(s) (${fmtBytes(bytes)}, ${nItems(items)}) to the Trash?${warn}\n\nReversible — everything goes to the Trash, restore it anytime.`,
    { danger: true, okLabel: "Move to Trash" });
  if (!ok) return;
  spaceReclaim(reviewed);
}

// Shared trash routine for both the direct "Move to Trash" and the Review
// screen. Operates on the de-duped selection with physical on-disk bytes.
async function spaceReclaim(reviewed) {
  const s = spaceState;
  const { paths, bytes } = spaceSelTotals();
  if (!paths.length) return;
  // Category DevCache so reclaim's user-data override lets explicit picks inside
  // Documents/Desktop/etc. go to the Trash (the user asked for no protection).
  // reclaim still forces action=Trash (reversible) and still refuses true system
  // paths (/System, /usr/bin, …) and Keychains via the engine denylist; Mail and
  // Messages only pass with `reviewed` (sent by the Review screen's button).
  const items2 = paths.map((p) => ({
    path: p, category: "DevCache", size_bytes: (s.sel.get(p) || {}).bytes || 0,
    tier: "Review", reason: "Selected in Space Analyzer", selected: true, action: "Trash",
  }));
  s.phase = "reclaiming"; spaceView();
  try {
    // Whole-disk scope: reclaim honors "/" here and the engine denylist still
    // blocks true system paths; DevCache + Trash lets user-data picks through.
    s.report = await invoke("reclaim", { items: items2, extraRoots: [DISK_ROOT], reviewed: reviewed === true });
    // Freed = physical bytes of the items that actually trashed (outcomes with no
    // error), consistent with the on-disk sizes shown during selection.
    const outs = s.report.outcomes || [];
    const okPaths = new Set(outs.filter((o) => !o.error).map((o) => o.path));
    s.freedBytes = outs.length
      ? paths.reduce((a, p) => a + (okPaths.has(p) ? (s.sel.get(p) || {}).bytes || 0 : 0), 0)
      : bytes;
    s.phase = "done";
    s.sel.clear();
  } catch (e) {
    // A failed removal is not a failed scan: keep the tree + selection, just say so.
    s.phase = "browse";
    uiToast(`Couldn't move the items to the Trash: ${e}`, { danger: true });
  }
  spaceView();
}

function spaceResult() {
  const r = spaceState.report || {};
  const c = h("div", { class: "center" }, icon("folder-search", "glyph"),
    h("h2", {}, "Removal complete"),
    h("p", {}, `${fmtBytes(spaceState.freedBytes || 0)} moved to the Trash`
      + (r.succeeded != null ? ` · ${r.succeeded} item${r.succeeded === 1 ? "" : "s"}` : "")
      + (r.failed ? ` · ${r.failed} skipped` : "")));
  const sb = skippedBox(r, "Skipped (left untouched):");
  if (sb) c.append(sb);
  // Back to the scan landing — the user re-scans explicitly.
  c.append(h("button", { class: "primary", onClick: () => { spaceState.phase = "idle"; spaceState.root = null; spaceState.trail = []; spaceView(); } }, "Done"));
  return c;
}

// =====================================================================
// Memory & CPU
// =====================================================================
const DAEMON_NOTES = {
  kernel_task: "Not a bug to fix: macOS uses kernel_task to absorb CPU time and keep the Mac cool when it heats up. High usage usually means something else is generating heat.",
  mds_stores: "Spotlight building its search index. Spikes after updates or large file changes, then settles.",
  mdworker: "Spotlight indexing helper — temporary while indexing.",
  photoanalysisd: "Photos analyzing your library for faces and scenes. Finishes faster plugged in and idle.",
  WindowServer: "Draws everything on screen. High usage often comes from many windows or scaled/external displays.",
  bird: "iCloud Drive sync. Activity means files are uploading or downloading.",
  cloudd: "iCloud sync engine. Busy during large syncs.",
  trustd: "Verifies code signatures and certificates. Brief spikes when launching new apps.",
  backupd: "Time Machine backup in progress.",
};
const monState = { byCpu: true, sample: null, thermal: null };
function memoryView() {
  setTitle("Memory & CPU", []);
  invoke("thermal_info").then((t) => { monState.thermal = t; if (state.current === "memory") renderMemory(); }).catch(() => {});
  const tick = async () => {
    try { monState.sample = await invoke("monitor_sample", { topN: 12, byCpu: monState.byCpu }); }
    catch { return; }
    if (state.current === "memory") renderMemory();
  };
  tick();
  const t = setInterval(tick, 2000);
  activeTimers.push(t);
  renderMemory();
}
function ring(value, label, color) {
  const r = 38, c = 2 * Math.PI * r, off = c * (1 - Math.min(Math.max(value, 0), 1));
  return h("div", { class: "dial" },
    h("div", { html: `<svg viewBox="0 0 92 92"><circle cx="46" cy="46" r="${r}" fill="none" stroke="var(--track)" stroke-width="8"/><circle cx="46" cy="46" r="${r}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 46 46)"/><text x="46" y="52" text-anchor="middle" font-size="18" font-weight="600" fill="var(--text)">${label}</text></svg>` }));
}
function renderMemory() {
  const s = monState.sample;
  if (!s) return setView(centeredSpinner("Sampling…"));
  const memFrac = Number(s.used_memory_bytes) / Math.max(Number(s.total_memory_bytes), 1);
  const wrap = h("div", {});
  const memColor = memFrac > 0.9 ? "var(--tier-risky)" : memFrac > 0.75 ? "var(--tier-review)" : "var(--tier-safe)";
  wrap.append(h("div", { class: "dials" },
    ring(memFrac, `${Math.round(memFrac * 100)}%`, memColor),
    h("div", { class: "dial" }, ring(Number(s.cpu_percent) / 100, `${Math.round(s.cpu_percent)}%`, "var(--accent)"), h("div", { class: "lbl" }, "CPU")),
    h("div", {},
      kv("Memory used", `${fmtRam(s.used_memory_bytes)} / ${fmtRam(s.total_memory_bytes)}`),
      kv("Swap used", fmtRam(s.used_swap_bytes)),
      kv("Thermal", monState.thermal ? monState.thermal.pressure + (monState.thermal.speed_limit != null ? ` (CPU ${monState.thermal.speed_limit}%)` : "") : "—"))));
  wrap.append(h("div", { class: "row", style: "padding:0 24px 6px;align-items:center;gap:10px" },
    h("button", { disabled: monState.freeingMem ? "" : null, onClick: doFreeMemory },
      monState.freeingMem ? "Freeing…" : "Free up memory"),
    h("div", { class: "dim", style: "font-size:11px" },
      "Returns inactive/cached memory to the free pool (macOS purge, one admin prompt). Harmless — no data lost. Not a substitute for quitting heavy apps.")));
  if (memFrac > 0.9) {
    const heavy = [...s.top_processes].sort((a, b) => Number(b.memory_bytes) - Number(a.memory_bytes))[0];
    wrap.append(h("div", { class: "notice" }, icon("circle-alert"),
      h("div", { class: "body" }, h("p", {}, heavy ? `Memory is nearly full. The heaviest app right now is ${heavy.name} (${fmtBytes(heavy.memory_bytes)}). Quitting apps you're not using frees memory honestly — there's no magic button.` : "Memory is nearly full. Quitting unused apps is the real fix."))));
  }
  const head = h("div", { class: "row", style: "padding:8px 24px" }, h("h3", {}, "Top processes"), h("div", { class: "spacer" }),
    h("div", { class: "seg" },
      h("button", { class: monState.byCpu ? "on" : "", onClick: () => { monState.byCpu = true; renderMemory(); } }, "By CPU"),
      h("button", { class: !monState.byCpu ? "on" : "", onClick: () => { monState.byCpu = false; renderMemory(); } }, "By Memory")));
  wrap.append(head);
  for (const p of s.top_processes) {
    const nameEl = h("span", { class: "pname" }, p.name);
    if (p.is_translated === true) nameEl.append(h("span", { class: "rosetta", title: "Running under Rosetta (x86_64 translated)" }, "Rosetta"));
    const row = h("div", { class: "proc" }, nameEl);
    if (DAEMON_NOTES[p.name]) {
      const inf = icon("info"); inf.style.cursor = "pointer"; inf.style.color = "var(--text-dim)";
      inf.addEventListener("click", (e) => showPopover(e, DAEMON_NOTES[p.name]));
      row.append(inf);
    }
    const quit = h("button", { title: "Quit / Force Quit this process", style: "padding:2px 8px" }, "Quit");
    quit.addEventListener("click", () => quitProcess(p));
    row.append(h("div", { class: "spacer" }), h("span", { class: "pcpu" }, `${Math.round(p.cpu_percent)}%`),
      h("span", { class: "pmem" }, fmtBytes(p.memory_bytes)), quit);
    wrap.append(row);
  }
  setView(wrap);
}
async function doFreeMemory() {
  monState.freeingMem = true; renderMemory();
  try {
    const r = await invoke("free_memory");
    const freed = Number(r.freed_bytes);
    uiToast(freed > 0
      ? `Freed ${fmtRam(freed)} back to the free pool.`
      : "Nothing to reclaim right now — macOS already had memory optimized.");
  } catch (e) { uiToast(`Couldn't free memory: ${e}`, { danger: true }); }
  monState.freeingMem = false;
  try { monState.sample = await invoke("monitor_sample", { topN: 12, byCpu: monState.byCpu }); } catch { /* keep last */ }
  renderMemory();
}
async function quitProcess(p) {
  if (!(await uiConfirm(`Quit "${p.name}" (pid ${p.pid})?\n\nThis asks the process to quit. Save your work first — Tabibu can't recover unsaved changes.`, { danger: true, okLabel: "Quit" }))) return;
  // delayed refresh only if the user is still on this view
  const refresh = () => setTimeout(() => { if (state.current === "memory") renderMemory(); }, 600);
  try {
    await invoke("quit_process", { pid: p.pid, force: false });
    refresh();
  } catch (e) {
    if (await uiConfirm(`Couldn't quit gracefully (${e}).\n\nForce Quit "${p.name}"? This kills it immediately and may lose unsaved work.`, { danger: true, okLabel: "Force Quit" })) {
      invoke("quit_process", { pid: p.pid, force: true }).then(refresh).catch((e2) => uiToast(String(e2), { danger: true }));
    }
  }
}
function kv(k, v) { return h("div", { class: "kv" }, h("span", { class: "k" }, k), h("span", { class: "v" }, v)); }
let popoverEl = null;
function showPopover(e, text) {
  if (popoverEl) popoverEl.remove();
  popoverEl = h("div", { class: "popover-note" }, text);
  document.body.append(popoverEl);
  popoverEl.style.left = Math.min(e.clientX, window.innerWidth - 340) + "px";
  popoverEl.style.top = (e.clientY + 12) + "px";
  setTimeout(() => document.addEventListener("click", function close() { if (popoverEl) popoverEl.remove(); popoverEl = null; document.removeEventListener("click", close); }), 0);
}

// =====================================================================
// Battery
// =====================================================================
async function batteryView() {
  setTitle("Battery", []);
  let info;
  try { info = await invoke("battery_info"); }
  catch (e) { return setView(centered("circle-alert", "Something went wrong", String(e), "Try Again", render)); }
  if (state.current !== "battery") return; // user navigated away mid-call
  if (!info.has_battery) return setView(centered("battery", "No battery on this Mac", "This appears to be a desktop Mac or has no internal battery, so there's nothing to report here."));
  const wrap = h("div", { class: "pad" });
  if (info.charge_percent != null) {
    const color = info.charge_percent < 20 ? "var(--tier-risky)" : "var(--tier-safe)";
    wrap.append(h("div", { class: "dials" }, ring(info.charge_percent / 100, `${info.charge_percent}%`, color),
      h("div", {}, info.state ? kv("State", info.state) : null, info.time_remaining ? kv("Time remaining", info.time_remaining) : null)));
  }
  const health = h("div", { class: "card", style: "margin-top:16px;max-width:420px" }, h("h3", { style: "margin-bottom:8px" }, "Battery health"));
  if (info.health_percent != null) health.append(kv("Capacity vs. design", `${info.health_percent}%`));
  if (info.cycle_count != null) health.append(kv("Cycle count", String(info.cycle_count)));
  if (info.condition) health.append(kv("Condition", info.condition));
  if (info.health_percent == null && info.cycle_count == null) health.append(h("p", { class: "dim" }, "Detailed health metrics weren't available from this Mac's battery controller."));
  wrap.append(health);
  setView(wrap);
}

// =====================================================================
// Network (also in the tray popover; here so it's reachable when the
// menu-bar icon is hidden behind the notch)
// =====================================================================
const netView = { sample: null, conn: { phase: "idle", data: null, err: null }, salama: null, engineOn: false, provider: "quad9", dnsBusy: false, advancedOpen: false,
  vpn: null, vpnState: null, vpnBusy: false, addingServer: false, serverForm: { name: "", url: "" } };
const fmtRate = (bps) => `${fmtBytes(bps)}/s`;
const DNS_PROVIDERS = [
  { id: "cloudflare", name: "Cloudflare", desc: "1.1.1.1 · fast, no query logging" },
  { id: "quad9", name: "Quad9", desc: "9.9.9.9 · blocks known-malware domains" },
  { id: "google", name: "Google", desc: "8.8.8.8 · Google Public DNS" },
  { id: "adguard", name: "AdGuard", desc: "blocks ads & trackers at the DNS layer" },
];
function networkView() {
  setTitle("Network", []);
  netView.customOpen = false;
  // The 2s tick refreshes ONLY the throughput cards (in place) — a full
  // re-render would wipe the custom-resolver form the user might be typing in.
  const tick = async () => {
    try { netView.sample = await invoke("network_sample"); } catch { return; }
    if (state.current !== "network") return;
    const el = document.getElementById("net-cards");
    if (el) el.replaceWith(netCardsEl()); else renderNetwork();
  };
  tick();
  activeTimers.push(setInterval(tick, 2000));
  fetchSalama();
  renderNetwork();
}
function fetchSalama() {
  Promise.all([
    invoke("salama_status").catch(() => null),
    invoke("salama_engine_status").catch(() => ({ installed: false })),
    invoke("vpn_config").catch(() => ({ servers: [], active: null })),
    invoke("vpn_state").catch(() => ({ active: null, provisioned: false, connected: false })),
  ]).then(([st, eng, vpn, vpnState]) => {
    netView.salama = st; netView.engineOn = !!(eng && eng.installed);
    netView.vpn = vpn; netView.vpnState = vpnState;
    if (state.current === "network") renderNetwork();
  });
}
function netStat(label, arrow, rate, sub) {
  return h("div", { class: "card net-stat" },
    h("div", { class: "net-stat-h" }, h("span", { class: "arrow" }, arrow), label),
    h("div", { class: "net-stat-v" }, rate),
    h("div", { class: "dim", style: "font-size:12px;margin-top:2px" }, sub));
}
function netCardsEl() {
  const n = netView.sample;
  return h("div", { class: "net-cards", id: "net-cards" },
    netStat("Download", "↓", n ? fmtRate(n.down_bps) : "—", n ? `${fmtBytes(n.total_down_bytes)} total` : ""),
    netStat("Upload", "↑", n ? fmtRate(n.up_bps) : "—", n ? `${fmtBytes(n.total_up_bytes)} total` : ""));
}
function testCard() {
  const c = netView.conn;
  const test = h("div", { class: "card" }, h("h3", { style: "margin-bottom:10px" }, "Test your connection"));
  if (c.phase === "testing") test.append(h("p", { class: "dim" }, "Testing — pinging and checking Wi-Fi…"));
  else test.append(h("button", { class: "primary", onClick: runNetTest }, c.phase === "done" ? "Test Again" : "Test Connection"));
  if (c.phase === "error") test.append(h("p", { style: "color:var(--tier-risky);margin-top:8px" }, `Test failed: ${c.err}`));
  if (c.phase === "done" && c.data) {
    const w = c.data.wifi, p = c.data.ping;
    const rows = h("div", { style: "margin-top:12px" });
    rows.append(kv("Wi-Fi signal", w.connected ? `${w.quality_pct}% · ${w.rssi_dbm} dBm` : "not connected"));
    if (w.connected && w.phy_mode) rows.append(kv("Mode", `${w.phy_mode}${w.tx_rate_mbps ? ` · ${w.tx_rate_mbps} Mbps` : ""}`));
    rows.append(kv("Packet loss", `${p.loss_pct}%`));
    rows.append(kv("Latency", p.avg_ms != null ? `${Math.round(p.avg_ms)} ms` : "—"));
    test.append(rows);
  }
  return test;
}
// Every top-level block is a direct child of .net-page (a flex column with a
// uniform gap), so they line up in one straight, evenly-spaced column.
function renderNetwork() {
  const page = h("div", { class: "net-page" });
  page.append(netCardsEl());
  page.append(testCard());
  for (const el of salamaBlocks()) page.append(el);
  setView(h("div", { class: "pad" }, page));
}
// Salama — LIVE local privacy (exposure + encrypted-DNS profile manager). The
// IP-hiding VPN is server-dependent and shown as pending, honestly.
function salamaBlocks() {
  const out = [];
  out.push(h("div", { class: "row", style: "gap:8px;align-items:center" },
    icon("lock-keyhole"), h("h3", { style: "font-size:15px;font-weight:700" }, "Salama — Private internet"),
    h("span", { class: "dim", style: "font-size:11.5px" }, "local privacy, live")));
  const sal = netView.salama;
  if (!sal) { out.push(h("div", { class: "card" }, h("p", { class: "dim" }, "Checking your exposure…"))); return out; }
  const ex = sal.exposure;
  const on = netView.engineOn;
  const provName = (DNS_PROVIDERS.find((p) => p.id === netView.provider) || DNS_PROVIDERS[1]).name;

  // ---- The one big ON/OFF switch — Salama's own local encrypted resolver ----
  out.push(h("div", { class: "card salama-switch-card" },
    h("div", { style: "flex:1;min-width:0" },
      h("div", { style: "font-weight:700;font-size:14px" }, "Encrypted DNS"),
      h("div", { class: "dim", style: "font-size:12px;margin-top:3px" },
        netView.dnsBusy ? "Working…" : on ? `On · ${provName} — your ISP & Wi-Fi can't see which sites you visit`
           : "Off — your ISP can see the sites you visit"),
      h("div", { class: "dim", style: "font-size:11px;margin-top:2px" }, "Salama's own resolver · no WARP · turning on/off takes your admin password")),
    h("button", { class: "switch" + (on ? " on" : ""), disabled: netView.dnsBusy ? "" : null,
      "aria-label": on ? "Turn off" : "Turn on", onClick: () => (on ? runSalamaOff() : runSalamaOn()) }, h("span", { class: "knob" }))));

  const exCard = h("div", { class: "card" }, h("h3", { style: "margin-bottom:8px" }, "What the network sees"));
  exCard.append(kv("Your public IP", ex.ip || "—"));
  if (ex.country) exCard.append(kv("Location", ex.country));
  if (ex.org) exCard.append(kv("Network", ex.org));
  exCard.append(h("p", { class: "dim", style: "font-size:11.5px;margin-top:8px" },
    "Sites and your ISP see this IP. Encrypted DNS stops your ISP seeing which sites you visit; to hide the IP itself, turn on the Salama VPN below."));
  out.push(exCard);

  // ---- Advanced: pick the resolver Salama forwards to ----
  const adv = h("div", { class: "card" });
  adv.append(h("a", { href: "#", style: "color:var(--view-accent);font-size:12.5px;font-weight:600",
    onClick: (e) => { e.preventDefault(); netView.advancedOpen = !netView.advancedOpen; renderNetwork(); } },
    (netView.advancedOpen ? "▾ " : "▸ ") + "Resolver: " + provName));
  if (netView.advancedOpen) {
    adv.append(h("p", { class: "dim", style: "font-size:11.5px;margin:8px 0" },
      "Which encrypted resolver Salama forwards your DNS to. Changing it while on re-applies (admin password)."));
    for (const p of DNS_PROVIDERS) {
      const sel = p.id === netView.provider;
      adv.append(h("div", { class: "prof-row" + (sel ? " sel" : ""), style: "cursor:pointer",
        onClick: () => runSalamaPick(p.id) },
        h("div", { style: "flex:1;min-width:0" },
          h("div", { style: "font-weight:600;font-size:13px" }, p.name),
          h("div", { class: "dim", style: "font-size:11.5px" }, p.desc)),
        h("span", { style: `font-size:13px;color:${sel ? "var(--view-accent)" : "var(--text-faint)"}` }, sel ? "● selected" : "○")));
    }
  }
  out.push(adv);

  for (const el of vpnBlocks()) out.push(el);
  return out;
}

// Salama VPN — connect to a self-deployed salama-web WireGuard server. Multiple
// servers can be registered by URL (others deploy their own); one is active.
function vpnBlocks() {
  const out = [];
  out.push(h("div", { class: "row", style: "gap:8px;align-items:center;margin-top:6px" },
    icon("shield"), h("h3", { style: "font-size:15px;font-weight:700" }, "Salama VPN — hide my IP"),
    h("span", { class: "dim", style: "font-size:11.5px" }, "beta")));

  const vpn = netView.vpn || { servers: [], active: null };
  const vs = netView.vpnState || { active: null, provisioned: false, connected: false };

  // ---- Server picker (add / select / remove different server URLs) ----
  const picker = h("div", { class: "card" });
  picker.append(h("h3", { style: "margin-bottom:8px" }, "VPN servers"));
  if (!vpn.servers.length) {
    picker.append(h("p", { class: "dim", style: "font-size:12px" },
      "Add your salama-web server (or someone else's) by URL — the one you deployed."));
  }
  for (const s of vpn.servers) {
    const sel = s.id === vpn.active;
    picker.append(h("div", { class: "prof-row" + (sel ? " sel" : ""), style: "cursor:pointer;align-items:center", onClick: () => vpnSelect(s.id) },
      h("div", { style: "flex:1;min-width:0" },
        h("div", { style: "font-weight:600;font-size:13px" }, s.name || s.url),
        h("div", { class: "dim", style: "font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, s.url)),
      h("span", { style: `font-size:12.5px;margin:0 10px;white-space:nowrap;color:${sel ? "var(--view-accent)" : "var(--text-faint)"}` }, sel ? "● active" : "○"),
      h("button", { style: "font-size:11px;padding:4px 9px", title: "Open this server's web dashboard (log in with its admin password)",
        onClick: (e) => { e.stopPropagation(); vpnOpenDashboard(s); } }, "Dashboard"),
      h("button", { style: "font-size:11px;padding:4px 9px;margin-left:6px", onClick: (e) => { e.stopPropagation(); vpnRemove(s); } }, "Remove")));
  }
  if (netView.addingServer) {
    const nameI = h("input", { type: "text", placeholder: "Name (e.g. My VPN)", value: netView.serverForm.name, style: "width:100%;margin-top:10px" });
    const urlI = h("input", { type: "text", placeholder: "https://vpn.example.com", value: netView.serverForm.url, style: "width:100%;margin-top:8px" });
    nameI.addEventListener("input", () => { netView.serverForm.name = nameI.value; });
    urlI.addEventListener("input", () => { netView.serverForm.url = urlI.value; });
    picker.append(nameI, urlI, h("div", { class: "row", style: "gap:8px;margin-top:10px" },
      h("button", { class: "primary", onClick: vpnAddServer }, "Save server"),
      h("button", { onClick: () => { netView.addingServer = false; renderNetwork(); } }, "Cancel")));
  } else {
    picker.append(h("button", { style: "margin-top:12px", onClick: () => { netView.addingServer = true; renderNetwork(); } }, "+ Add server"));
  }
  out.push(picker);

  // ---- Connection (only when a server is active) ----
  if (vpn.active && !vs.provisioned) {
    // Setup state — a roomy card that explains what's needed (incl. WHERE the
    // password comes from), not a cramped one-liner.
    out.push(h("div", { class: "card" },
      h("div", { style: "font-weight:700;font-size:14px" }, "Set up this VPN"),
      h("p", { class: "dim", style: "font-size:12px;margin-top:8px;line-height:1.5" },
        "Fetch a VPN client config from this server. Enter the ",
        h("b", {}, "plain admin password"),
        " you chose when deploying — the text you ran through ",
        h("code", { style: "font-size:11px" }, "wgpw"),
        " / ",
        h("code", { style: "font-size:11px" }, "gen-password.sh"),
        " to create ",
        h("code", { style: "font-size:11px" }, "PASSWORD_HASH"),
        ", ",
        h("b", {}, "not the hash itself"),
        ". It's used once to pull the config and is never stored."),
      h("button", { class: "primary", style: "margin-top:14px", disabled: netView.vpnBusy ? "" : null, onClick: vpnProvision },
        netView.vpnBusy ? "Working…" : "Provision")));
  } else if (vpn.active) {
    // Connected/ready state — one big on/off switch.
    const on = vs.connected;
    const sw = h("button", { class: "switch" + (on ? " on" : ""), disabled: netView.vpnBusy ? "" : null,
      "aria-label": on ? "Turn VPN off" : "Turn VPN on",
      onClick: () => (on ? vpnDisconnect() : vpnConnect()) }, h("span", { class: "knob" }));
    out.push(h("div", { class: "card salama-switch-card" },
      h("div", { style: "flex:1;min-width:0" },
        h("div", { style: "font-weight:700;font-size:14px" }, on ? "VPN on — your IP is hidden" : "VPN off"),
        h("div", { class: "dim", style: "font-size:12px;margin-top:4px;line-height:1.45" },
          netView.vpnBusy ? "Working… (enter your password when asked)"
            : on ? "All traffic routes through your server; DNS goes through the tunnel."
            : "Turn on to route all traffic through your server and hide your IP. If the tunnel drops, your internet resumes automatically. Takes your admin password.")),
      sw));
  }
  return out;
}
async function vpnRefresh() {
  netView.vpn = await invoke("vpn_config").catch(() => netView.vpn);
  netView.vpnState = await invoke("vpn_state").catch(() => netView.vpnState);
  if (state.current === "network") renderNetwork();
}
async function vpnAddServer() {
  const name = netView.serverForm.name.trim();
  const url = netView.serverForm.url.trim();
  if (!/^https?:\/\/.+/.test(url)) return uiToast("Enter a valid http(s):// URL", { danger: true });
  const id = (name || url).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "server";
  try { await invoke("vpn_upsert_server", { id, name: name || url, url }); }
  catch (e) { return uiToast(String(e), { danger: true }); }
  netView.addingServer = false; netView.serverForm = { name: "", url: "" };
  vpnRefresh();
}
async function vpnSelect(id) { try { await invoke("vpn_set_active", { id }); } catch { /* keep */ } vpnRefresh(); }
// Self-host model: the server's own web UI IS the dashboard + login (single
// admin). Open it in the browser; the user signs in with the admin password.
async function vpnOpenDashboard(s) {
  invoke("open_url", { url: s.url }).catch((e) => uiToast(`Couldn't open ${s.url}: ${e}`, { danger: true }));
}
async function vpnRemove(s) {
  if (!(await uiConfirm(`Remove “${s.name || s.url}”?\n\nThis forgets the server and its provisioned config.`, { danger: true, okLabel: "Remove" }))) return;
  try { await invoke("vpn_remove_server", { id: s.id }); } catch (e) { uiToast(String(e), { danger: true }); }
  vpnRefresh();
}
async function vpnProvision() {
  const id = (netView.vpn || {}).active; if (!id) return;
  const pw = await uiPromptText("Enter the PLAIN admin password you chose for this server — the text you turned into PASSWORD_HASH with wgpw, NOT the hash. Used once to fetch the config; never stored.", { password: true });
  if (pw == null) return;
  netView.vpnBusy = true; renderNetwork();
  try { await invoke("vpn_provision", { id, password: pw }); uiToast("Provisioned a VPN client config."); }
  catch (e) { uiToast(`Provision failed: ${e}`, { danger: true }); }
  netView.vpnBusy = false; vpnRefresh();
}
async function vpnConnect() {
  netView.vpnBusy = true; renderNetwork();
  try { await invoke("vpn_connect"); uiToast("VPN on — your IP is now hidden."); }
  catch (e) { uiToast(`Connect failed: ${e}`, { danger: true }); }
  netView.vpnBusy = false;
  fetchSalama(); // re-reads exposure (new public IP) + vpn state
}
async function vpnDisconnect() {
  netView.vpnBusy = true; renderNetwork();
  try { await invoke("vpn_disconnect"); uiToast("VPN off — routes and DNS restored."); }
  catch (e) { uiToast(`Disconnect failed: ${e}`, { danger: true }); }
  netView.vpnBusy = false;
  fetchSalama();
}
async function runSalamaOn() {
  netView.dnsBusy = true; if (state.current === "network") renderNetwork();
  try { await invoke("salama_engine_on", { provider: netView.provider }); uiToast("Salama is on — encrypted DNS active."); }
  catch (e) { if (!/Cancelled/.test(String(e))) uiToast("Couldn't turn on: " + e); }
  netView.dnsBusy = false; setTimeout(fetchSalama, 600);
}
async function runSalamaOff() {
  netView.dnsBusy = true; if (state.current === "network") renderNetwork();
  try { await invoke("salama_engine_off"); uiToast("Salama is off — your DNS is back to normal."); }
  catch (e) { if (!/Cancelled/.test(String(e))) uiToast("Couldn't turn off: " + e); }
  netView.dnsBusy = false; setTimeout(fetchSalama, 600);
}
async function runSalamaPick(id) {
  netView.provider = id;
  if (netView.engineOn && !netView.dnsBusy) { await runSalamaOn(); } // re-apply with new resolver
  else renderNetwork();
}
async function runNetTest() {
  netView.conn = { phase: "testing", data: null, err: null };
  if (state.current === "network") renderNetwork();
  try { netView.conn = { phase: "done", data: await invoke("connection_test"), err: null }; }
  catch (e) { netView.conn = { phase: "error", data: null, err: String(e) }; }
  if (state.current === "network") renderNetwork();
}


// =====================================================================
// Uninstaller
// =====================================================================
const uninstallState = { phase: "browsing", apps: [], query: "", selected: null, remnants: [], chosen: new Set(), trashApp: true };
async function uninstallerView() {
  setTitle("Uninstaller", []);
  const u = uninstallState;
  if (u.phase === "browsing") {
    if (!u.apps.length) { try { u.apps = await invoke("installed_apps"); } catch (e) { /* ignore */ } }
    if (state.current !== "uninstall") return; // navigated away during the /Applications walk
    return renderAppBrowser();
  }
  if (u.phase === "hunting") return setView(u.leftovers ? cancellableSpinner("Scanning for leftover files…") : centeredSpinner("Finding leftover files…"));
  if (u.phase === "reclaiming") return setView(centeredSpinner("Moving to the Trash…"));
  if (u.phase === "done") {
    const r = u.report;
    const c = h("div", { class: "center" }, icon("sparkles", "glyph"),
      h("h2", {}, `${fmtBytes(r.reclaimed_bytes)} reclaimed`),
      h("p", {}, `${r.succeeded} item(s) moved to the Trash` + (r.failed ? ` · ${r.failed} skipped` : "")));
    // Surface items reclaim left untouched (protected/failed) — this flow builds
    // items outside the scan-time guard, so it's the one place skips can occur.
    const sb = skippedBox(r, "Skipped (left untouched):");
    if (sb) c.append(sb);
    // And surface a failure to trash the app bundle itself (no longer swallowed).
    if (u.trashAppError) c.append(h("div", { class: "toast-fail" },
      h("div", { class: "ln" }, `• Could not move the app to the Trash — ${u.trashAppError}`)));
    // Clear the cached app list so the just-uninstalled app is refetched and
    // no longer shows (with a dead Uninstall button) in the browser.
    c.append(h("button", { class: "primary", onClick: () => { u.phase = "browsing"; u.selected = null; u.trashAppError = null; u.apps = []; render(); } }, "Done"));
    return setView(c);
  }
  if (u.phase === "error") return setView(centered("circle-alert", "Something went wrong", u.error, "Back", () => { u.phase = "browsing"; render(); }));
  return renderRemnants();
}
function renderAppBrowser() {
  const u = uninstallState;
  const wrap = h("div", {});
  // Full Disk Access is granted from Settings now (not here).
  wrap.append(h("div", { class: "row", style: "padding:12px 24px" },
    (() => { const i = h("input", { class: "toolbar-input", placeholder: "Search apps" }); i.value = u.query; i.addEventListener("input", () => { u.query = i.value; renderAppList(listEl); }); return i; })(),
    h("div", { class: "spacer" }),
    h("button", { onClick: scanLeftovers, title: "Find support files left behind by apps you've already removed" }, "Find Leftovers…")));
  const listEl = h("div", {});
  wrap.append(listEl);
  renderAppList(listEl);
  setView(wrap);
}
function renderAppList(listEl) {
  const u = uninstallState;
  listEl.innerHTML = "";
  const apps = u.query ? u.apps.filter((a) => a.name.toLowerCase().includes(u.query.toLowerCase())) : u.apps;
  for (const a of apps) {
    listEl.append(h("div", { class: "list-row" },
      h("div", { class: "meta" }, h("div", { class: "t" }, a.name), h("div", { class: "s mono" }, a.bundle_id)),
      h("button", { onClick: () => huntRemnants(a) }, "Uninstall…")));
  }
}
async function huntRemnants(app) {
  const u = uninstallState;
  u.selected = app; u.leftovers = false; u.trashApp = true; u.phase = "hunting"; render();
  try {
    u.remnants = await invoke("find_remnants", { bundleId: app.bundle_id, appName: app.name });
    u.chosen = new Set(u.remnants.filter((r) => r.tier === "Review").map((r) => r.path));
    u.phase = "review";
  } catch (e) { u.phase = "error"; u.error = String(e); }
  render();
}
// Disk-wide leftover/orphan artifacts of apps already uninstalled.
async function scanLeftovers() {
  const u = uninstallState;
  u.selected = { name: "Leftovers", path: null }; u.leftovers = true; u.trashApp = false;
  u.phase = "hunting"; render();
  try {
    u.remnants = await invoke("scan_orphans");
    u.chosen = new Set(); // orphans are Risky — never pre-selected
    u.phase = "review";
  } catch (e) { u.phase = "error"; u.error = String(e); }
  render();
}
function renderRemnants() {
  const u = uninstallState;
  const wrap = h("div", { class: "review" });
  const title = u.leftovers ? "Leftovers from uninstalled apps" : `Uninstall ${u.selected.name}`;
  const sub = u.leftovers
    ? `${u.remnants.length} orphaned item(s) — owning app no longer installed. Review each: these are Risky, so nothing is pre-selected.`
    : `${u.remnants.length} related item(s) found`;
  wrap.append(h("div", { class: "row", style: "padding:16px 24px" },
    h("div", {}, h("div", { style: "font-weight:600" }, title),
      h("div", { class: "dim", style: "font-size:11px" }, sub)),
    h("div", { class: "spacer" }), h("button", { onClick: () => { u.phase = "browsing"; render(); } }, "Back")));
  if (!u.leftovers) {
    const tog = h("input", { type: "checkbox" }); tog.checked = u.trashApp;
    tog.addEventListener("change", () => { u.trashApp = tog.checked; updateRemnantBar(); });
    wrap.append(h("label", { class: "row", style: "padding:0 24px 8px" }, tog, h("span", {}, "Also move the app to the Trash")));
  }
  const list = h("div", { class: "list" });
  for (const it of u.remnants) {
    list.append(selectableRow({
      checked: u.chosen.has(it.path), path: it.path,
      content: [
        h("div", { class: "path" }, h("div", { class: "p", title: it.path }, displayPath(it.path)), h("div", { class: "reason" }, it.reason)),
        h("span", { class: "isize" }, fmtBytes(it.size_bytes)),
        h("span", { class: `badge ${it.tier}` }, it.tier),
      ],
      onToggle: (on) => { if (on) u.chosen.add(it.path); else u.chosen.delete(it.path); updateRemnantBar(); },
    }));
  }
  wrap.append(list);
  const bar = h("div", { class: "reclaim-bar" });
  u.barEl = bar; // live ref — avoids a global literal-id lookup
  wrap.append(bar);
  renderRemnantBar(bar);
  return setView(wrap);
}
function updateRemnantBar() { const u = uninstallState; if (u.barEl && u.barEl.isConnected) renderRemnantBar(u.barEl); }
function renderRemnantBar(bar) {
  const u = uninstallState;
  // Disable when there's nothing to do (no items chosen and not trashing the
  // app) — otherwise the button looks active but doUninstall silently no-ops.
  const nothingToDo = u.chosen.size === 0 && !u.trashApp;
  bar.innerHTML = "";
  bar.append(
    h("div", { class: "dim", style: "font-size:11px" }, `${u.chosen.size} selected`),
    h("div", { class: "spacer" }),
    h("button", { class: "danger lg", disabled: nothingToDo ? "" : null, onClick: doUninstall }, "Uninstall"));
}
async function doUninstall() {
  const u = uninstallState;
  const items = u.remnants.filter((r) => u.chosen.has(r.path));
  if (!items.length && !u.trashApp) return;
  u.phase = "reclaiming"; u.trashAppError = null; render();
  try {
    const home = state.home;
    const report = await invoke("reclaim", { items, extraRoots: [home + "/Library"] });
    // Trashing the .app can fail independently (perms, SIP, missing path);
    // capture it instead of swallowing so the done panel can report it.
    if (u.trashApp) {
      try { await invoke("trash_path", { path: u.selected.path }); }
      catch (e) { u.trashAppError = String(e); }
    }
    u.report = report; u.phase = "done";
  } catch (e) { u.phase = "error"; u.error = String(e); }
  render();
}

// =====================================================================
// Developer / CLI (Homebrew)
// =====================================================================
const brewState = { phase: "idle", report: null, error: null, working: null, outcome: null, stale: false, sort: "size", filter: "" };

// Relative install age. Homebrew records install time but NOT last-used time,
// so this is honestly labelled "installed N ago" — never "last used".
function agoText(unix) {
  if (!Number.isFinite(unix) || unix <= 0) return "date unknown";
  // Floor the difference of seconds (not two separately-floored day counts) so
  // there's no boundary off-by-one; future/skewed timestamps clamp to "today".
  const days = Math.floor((Date.now() / 1000 - unix) / 86400);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${(days / 365).toFixed(1)}y ago`;
}

async function brewView() {
  setTitle("Developer / CLI", []);
  const b = brewState;
  if (b.phase === "idle") return setView(heroLanding("terminal", "Developer / CLI cleanup",
    "Review software installed from the terminal with Homebrew — reclaim old versions and caches, find orphaned dependencies, and spot tools you installed once and forgot.",
    ["Safe: every removal is delegated to brew itself", "Old versions & stale download cache", "Orphaned dependencies & rarely-used tools"],
    analyzeBrew));
  if (b.phase === "analyzing") return setView(centeredSpinner("Analyzing Homebrew packages… (this can take a few seconds)"));
  if (b.phase === "working") return setView(centeredSpinner(b.working || "Working…"));
  if (b.phase === "error") return setView(centered("circle-alert", "Homebrew error", b.error, "Back", () => { b.phase = "idle"; render(); }));
  return setView(renderBrewReport());
}

async function analyzeBrew() {
  const b = brewState;
  b.outcome = null; // a fresh analysis is not "after an action" — drop any toast
  b.phase = "analyzing"; render();
  try { b.report = await invoke("brew_analyze"); b.stale = false; b.phase = "ready"; }
  catch (e) { b.phase = "error"; b.error = String(e); }
  render();
}
// Refresh the report after a destructive action WITHOUT discarding the
// just-set outcome toast, and without bouncing to the error screen on a
// transient analyze failure — the action already happened, so keep showing its
// result over the last good report. If the refresh fails we flag the list as
// stale (so the user knows to re-analyze rather than acting on a removed row).
async function refreshBrewAfterAction() {
  const b = brewState;
  try { b.report = await invoke("brew_analyze"); b.stale = false; }
  catch (e) { b.stale = true; }
  b.phase = "ready"; render();
}

function renderBrewReport() {
  const b = brewState, r = b.report;
  if (!r.status.installed) {
    return centered("terminal", "Homebrew not detected",
      "Homebrew wasn't found at /opt/homebrew or /usr/local. This screen manages packages installed with Homebrew (brew); install it from brew.sh to use it here.",
      "Re-check", analyzeBrew);
  }
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "row", style: "padding:16px 24px;align-items:center" },
    h("div", {}, h("div", { style: "font-weight:600" }, `${r.packages.length} package${r.packages.length === 1 ? "" : "s"} installed`),
      h("div", { class: "dim", style: "font-size:11px" }, `${r.status.version || "Homebrew"} · ${r.status.prefix || ""}`)),
    h("div", { class: "spacer" }),
    h("button", { onClick: analyzeBrew }, "Re-analyze")));
  if (b.outcome) {
    const o = b.outcome;
    wrap.append(h("div", { class: o.ok ? "toast-ok" : "toast-fail", style: "margin:0 24px 10px" },
      h("div", { style: "font-weight:600;margin-bottom:4px" }, o.ok ? (o.freed_bytes ? `Done — about ${fmtBytes(o.freed_bytes)} freed` : "Done") : "Could not complete"),
      h("pre", { class: "brew-out" }, o.message)));
  }
  if (b.stale) {
    wrap.append(h("div", { class: "toast-fail", style: "margin:0 24px 10px" },
      h("div", { class: "ln" }, "The action completed, but the package list couldn't be refreshed — it may be out of date. Click “Re-analyze”.")));
  }
  wrap.append(brewCleanupCard(r));
  if (r.autoremovable.length) wrap.append(brewAutoremoveCard(r));
  wrap.append(brewPackages(r));
  return wrap;
}

function brewCleanupCard(r) {
  const free = Number(r.cleanup.freeable_bytes);
  return h("div", { class: "brew-card" },
    h("div", { class: "bc-icon" }, icon("trash-2")),
    h("div", { style: "flex:1;min-width:0" },
      h("div", { style: "font-weight:600" }, free > 0 ? `${fmtBytes(free)} reclaimable` : "Download cache is clean"),
      h("div", { class: "dim", style: "font-size:11px" }, "Old package versions and stale download cache. Your installed tools are untouched.")),
    free > 0 ? h("button", { class: "primary", onClick: () => runBrewAction("brew_cleanup", "brew cleanup",
      `Run “brew cleanup”?\n\nThis removes old versions and stale download cache (about ${fmtBytes(free)}). Your currently-installed packages are NOT removed.`) }, "Run cleanup") : null);
}

function brewAutoremoveCard(r) {
  const names = r.autoremovable;
  return h("div", { class: "brew-card" },
    h("div", { class: "bc-icon" }, icon("package")),
    h("div", { style: "flex:1;min-width:0" },
      h("div", { style: "font-weight:600" }, `${names.length} unused ${names.length === 1 ? "dependency" : "dependencies"}`),
      h("div", { class: "dim", style: "font-size:11px;word-break:break-word" }, names.join(", "))),
    h("button", { class: "primary", onClick: () => runBrewAction("brew_autoremove", "brew autoremove",
      `Remove ${names.length} orphaned dependenc${names.length === 1 ? "y" : "ies"} that nothing installed needs anymore?\n\n${names.join(", ")}`) }, "Remove unused"));
}

function brewPackages(r) {
  const b = brewState;
  const wrap = h("div", {});
  const search = h("input", { class: "toolbar-input", placeholder: "Filter packages" });
  search.value = b.filter;
  const listEl = h("div", { class: "list" });
  search.addEventListener("input", () => { b.filter = search.value; renderBrewList(listEl); });
  const sortSel = h("select", { class: "toolbar-input", style: "width:auto" },
    h("option", { value: "size" }, "Largest"),
    h("option", { value: "date" }, "Newest"),
    h("option", { value: "old" }, "Oldest"),
    h("option", { value: "name" }, "Name (A–Z)"));
  sortSel.value = b.sort;
  sortSel.addEventListener("change", () => { b.sort = sortSel.value; renderBrewList(listEl); });
  wrap.append(h("div", { class: "row", style: "padding:8px 24px;align-items:center;gap:8px" },
    h("div", { style: "font-weight:600" }, "Installed packages"), h("div", { class: "spacer" }), search, sortSel));
  wrap.append(h("div", { class: "dim", style: "padding:0 24px 8px;font-size:11px" },
    "Homebrew doesn't record last-used times — install date and dependency status are shown instead. “Uninstall” is refused by brew if another package still depends on it."));
  wrap.append(listEl);
  renderBrewList(listEl);
  return wrap;
}

function renderBrewList(listEl) {
  const b = brewState, r = b.report;
  const q = b.filter.trim().toLowerCase();
  const pkgs = r.packages
    .filter((p) => !q || p.name.toLowerCase().includes(q))
    .slice()
    .sort((a, c) => {
      if (b.sort === "name") return a.name.localeCompare(c.name);
      if (b.sort === "date") return (c.installed_unix || 0) - (a.installed_unix || 0);
      if (b.sort === "old") return (a.installed_unix || 0) - (c.installed_unix || 0);
      return (Number(c.size_bytes) || 0) - (Number(a.size_bytes) || 0);
    });
  listEl.innerHTML = "";
  if (!pkgs.length) { listEl.append(h("div", { class: "dim", style: "padding:16px 24px" }, "No matching packages.")); return; }
  for (const p of pkgs) listEl.append(brewPkgRow(p));
}

function brewPkgRow(p) {
  const tags = [];
  if (p.kind === "cask") tags.push(h("span", { class: "btag" }, "cask"));
  if (p.autoremovable) tags.push(h("span", { class: "btag review" }, "unused dep"));
  else if (p.as_dependency && !p.on_request) tags.push(h("span", { class: "btag" }, "dependency"));
  else if (p.on_request) tags.push(h("span", { class: "btag safe" }, "you installed"));
  // Honest "you installed this and it's been a while" hint — not a usage claim.
  const ageDays = Number.isFinite(p.installed_unix) && p.installed_unix > 0
    ? (Date.now() / 1000 - p.installed_unix) / 86400 : 0;
  if (p.on_request && !p.as_dependency && ageDays > 365) tags.push(h("span", { class: "btag review" }, "installed >1y ago"));
  return h("div", { class: "item" },
    h("div", { class: "path", style: "flex:1;min-width:0" },
      h("div", { class: "p", style: "direction:ltr;text-align:left" }, p.name,
        h("span", { class: "dim mono", style: "font-size:11px;margin-left:8px" }, p.version)),
      h("div", { class: "reason" }, `installed ${agoText(p.installed_unix)}`)),
    h("div", { class: "btags" }, ...tags),
    h("span", { class: "isize" }, fmtBytes(p.size_bytes)),
    h("button", { class: "danger", onClick: () => brewUninstall(p) }, "Uninstall"));
}

async function runBrewAction(cmd, label, confirmMsg) {
  if (!(await uiConfirm(confirmMsg, { danger: true, okLabel: label }))) return;
  const b = brewState;
  b.phase = "working"; b.working = `Running ${label}…`; render();
  try { b.outcome = await invoke(cmd); }
  catch (e) { b.outcome = { ok: false, freed_bytes: 0, message: String(e) }; }
  await refreshBrewAfterAction();
}

async function brewUninstall(p) {
  const note = (p.as_dependency && !p.on_request)
    ? `\n\nNote: ${p.name} was installed as a dependency. If anything still needs it, brew will refuse (use “Remove unused” instead).`
    : "";
  if (!(await uiConfirm(`Uninstall ${p.name} (${p.kind})?\n\nRuns “brew uninstall ${p.name}”. Homebrew refuses if another package depends on it — nothing is forced.${note}`, { danger: true, okLabel: "Uninstall" }))) return;
  const b = brewState;
  b.phase = "working"; b.working = `Uninstalling ${p.name}…`; render();
  try { b.outcome = await invoke("brew_uninstall", { name: p.name, cask: p.kind === "cask" }); }
  catch (e) { b.outcome = { ok: false, freed_bytes: 0, message: String(e) }; }
  await refreshBrewAfterAction();
}

// =====================================================================
// Docker (delegates every prune to the docker CLI)
// =====================================================================
const dockerState = { phase: "idle", report: null, error: null, working: null, outcome: null, stale: false,
  volumes: [], volSel: new Set() };

// What each artifact category means + the exact command it prunes to. `danger`
// tiers volumes (they hold persistent data). One card per category.
const DOCKER_CARDS = {
  build_cache: { icon: "layers", title: "Build cache",
    desc: "Layers cached from `docker build`. Rebuilt automatically next build.",
    cmd: "docker_prune_build_cache", label: "Prune build cache",
    confirm: "Prune unused Docker build cache?\n\nRuns “docker builder prune”. Cache is rebuilt on your next build — nothing you're running is affected." },
  images: { icon: "copy", title: "Images",
    desc: "Images not used by any container (they re-download / rebuild when next needed).",
    cmd: "docker_prune_images", label: "Remove unused",
    confirm: "Remove all images not used by a container?\n\nRuns “docker image prune -a”. Images in use by any container (even stopped) are kept; removed ones are re-pulled or rebuilt when next needed." },
  containers: { icon: "trash-2", title: "Stopped containers",
    desc: "Containers that have exited. Running containers are never touched.",
    cmd: "docker_prune_containers", label: "Remove stopped",
    confirm: "Remove all stopped containers?\n\nRuns “docker container prune”. Running containers are not affected." },
  // No blanket prune for volumes: `docker volume prune` only takes ANONYMOUS
  // volumes, so it freed nothing of the reclaimable figure when the unused
  // volumes were named. `open` lists them so the user removes the ones they pick.
  volumes: { icon: "package", title: "Volumes", danger: true,
    desc: "⚠ Volumes no container uses. They can hold databases and other persistent data — review each one.",
    label: "Review volumes…", open: openDockerVolumes },
};

async function dockerView() {
  setTitle("Docker", []);
  const d = dockerState;
  if (d.phase === "idle") return setView(heroLanding("container", "Docker cleanup",
    "Reclaim space from Docker: build cache, images and containers you no longer use, and unused volumes. Every removal is delegated to the `docker` CLI itself — read-only analysis first.",
    ["Safe: every removal is a `docker` command you confirm", "Build cache, unused images & stopped containers", "Unused volumes reviewed one by one (they hold data)"],
    analyzeDocker));
  if (d.phase === "analyzing") return setView(centeredSpinner("Reading Docker disk usage…"));
  if (d.phase === "working") return setView(centeredSpinner(d.working || "Working…"));
  if (d.phase === "volumes") return setView(renderDockerVolumes());
  if (d.phase === "error") return setView(centered("circle-alert", "Docker error", d.error, "Back", () => { d.phase = "idle"; render(); }));
  return setView(renderDockerReport());
}

async function analyzeDocker() {
  const d = dockerState;
  d.outcome = null;
  d.phase = "analyzing"; render();
  try { d.report = await invoke("docker_analyze"); d.stale = false; d.phase = "ready"; }
  catch (e) { d.phase = "error"; d.error = String(e); }
  render();
}

async function refreshDockerAfterAction() {
  const d = dockerState;
  try { d.report = await invoke("docker_analyze"); d.stale = false; }
  catch { d.stale = true; }
  d.phase = "ready"; render();
}

async function runDockerAction(card) {
  const d = dockerState;
  if (!(await uiConfirm(card.confirm, { danger: !!card.danger, okLabel: card.label }))) return;
  d.phase = "working"; d.working = `Running ${card.label}…`; render();
  try { d.outcome = await invoke(card.cmd); }
  catch (e) { d.outcome = { ok: false, freed_bytes: 0, message: String(e) }; }
  await refreshDockerAfterAction();
}

function renderDockerReport() {
  const d = dockerState, r = d.report;
  if (!r.status.installed) {
    return centered("container", "Docker not found",
      "The docker CLI wasn't found. This screen reclaims space from Docker (build cache, images, containers, volumes). Install Docker Desktop to use it here.",
      "Re-check", analyzeDocker);
  }
  if (!r.status.running) {
    return centered("container", "Docker isn't running",
      "The docker CLI is installed but its daemon isn't responding. Start Docker Desktop, then re-check.",
      "Re-check", analyzeDocker);
  }
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "row", style: "padding:16px 24px;align-items:center" },
    h("div", {},
      h("div", { style: "font-weight:600" }, r.total_reclaimable_bytes > 0 ? `${fmtBytes(r.total_reclaimable_bytes)} reclaimable` : "Nothing to reclaim"),
      h("div", { class: "dim", style: "font-size:11px" }, r.status.version || "Docker")),
    h("div", { class: "spacer" }),
    h("button", { onClick: analyzeDocker }, "Re-analyze")));
  if (d.outcome) {
    const o = d.outcome;
    wrap.append(h("div", { class: o.ok ? "toast-ok" : "toast-fail", style: "margin:0 24px 10px" },
      h("div", { style: "font-weight:600;margin-bottom:4px" }, o.ok ? (o.freed_bytes ? `Done — about ${fmtBytes(o.freed_bytes)} freed` : "Done") : "Could not complete"),
      h("pre", { class: "brew-out" }, o.message)));
  }
  if (d.stale) wrap.append(h("div", { class: "toast-fail", style: "margin:0 24px 10px" },
    h("div", { class: "ln" }, "The prune completed, but Docker's disk usage couldn't be re-read — figures may be stale. Click “Re-analyze”.")));
  // One card per artifact category Docker reported (order: cache, images,
  // containers, volumes — volumes last since it's the risky one).
  const order = ["build_cache", "images", "containers", "volumes"];
  const byKind = Object.fromEntries(r.artifacts.map((a) => [a.kind, a]));
  for (const kind of order) {
    const a = byKind[kind], card = DOCKER_CARDS[kind];
    if (!a || !card) continue;
    wrap.append(dockerCard(a, card));
  }
  return wrap;
}

function dockerCard(a, card) {
  const reclaimable = Number(a.reclaimable_bytes);
  const has = reclaimable > 0;
  return h("div", { class: "brew-card" },
    h("div", { class: "bc-icon" }, icon(card.icon)),
    h("div", { style: "flex:1;min-width:0" },
      h("div", { style: "font-weight:600" }, `${card.title} — ${has ? `${fmtBytes(reclaimable)} reclaimable` : "nothing to reclaim"}`),
      h("div", { class: "dim", style: "font-size:11px" }, `${a.total_count} total · ${a.active_count} active · ${card.desc}`)),
    has ? h("button", { class: card.danger ? "danger" : "primary", onClick: () => (card.open ? card.open() : runDockerAction(card)) }, card.label) : null);
}

// ---- Unused volumes: reviewed and removed one by one (each is someone's data) ----
const volLabel = (v) => (v.anonymous ? `${v.name.slice(0, 12)}… (anonymous)` : v.name);

async function openDockerVolumes() {
  const d = dockerState;
  d.phase = "working"; d.working = "Listing unused volumes…"; render();
  let err = null;
  try { d.volumes = await invoke("docker_unused_volumes"); }
  catch (e) { d.volumes = []; err = e; }
  // Nothing pre-ticked: removal is permanent, and even an anonymous volume can
  // be a database's only copy (an image `VOLUME` with no named mount).
  d.volSel = new Set();
  d.phase = d.volumes.length ? "volumes" : "ready";
  if (!d.volumes.length) uiToast(err ? `Couldn't list Docker volumes: ${err}` : "No unused volumes to remove.", { danger: !!err });
  render();
}

function renderDockerVolumes() {
  const d = dockerState;
  const count = h("div", {});
  const removeBtn = h("button", { class: "danger", style: "margin-left:8px", onClick: removeDockerVolumes }, "Remove selected");
  // Ticking updates the footer IN PLACE — a full re-render would rebuild the
  // list and throw its scroll position back to the top.
  const sync = () => {
    const sel = d.volumes.filter((v) => d.volSel.has(v.name));
    count.textContent = sel.length
      ? `${sel.length} selected · ${fmtBytes(sel.reduce((a, v) => a + Number(v.size_bytes), 0))}`
      : "Nothing selected.";
    count.className = sel.length ? "" : "dim";
    removeBtn.disabled = !sel.length;
  };
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "notice", style: "margin:16px 24px 0;align-items:center" },
    icon("package"),
    h("div", { class: "body", style: "margin:0" },
      h("h3", {}, "Unused Docker volumes"),
      h("p", { style: "margin:0" }, "No container uses these, but a volume can hold a database or other persistent data. Removing one is permanent — it is not moved to the Trash. Tick only what you no longer need."))));
  const list = h("div", { class: "list" });
  for (const v of d.volumes) {
    list.append(selectableRow({
      checked: d.volSel.has(v.name),
      content: [
        icon("package", "ficon"),
        h("div", { class: "path" },
          h("div", { class: "nm", title: v.name }, volLabel(v)),
          h("div", { class: "reason" }, v.anonymous ? "Created without a name — often disposable, but it can still hold data" : "Named volume — may hold a database or app data")),
        h("span", { class: "isize" }, fmtBytes(v.size_bytes)),
        h("span", { class: `badge ${v.anonymous ? "Safe" : "Review"}` }, v.anonymous ? "anon" : "named"),
      ],
      onToggle: (on) => { if (on) d.volSel.add(v.name); else d.volSel.delete(v.name); sync(); },
    }));
  }
  wrap.append(list);
  wrap.append(h("div", { class: "reclaim-bar" }, count, h("div", { style: "flex:1" }),
    h("button", { onClick: () => { d.phase = "ready"; render(); } }, "Back"), removeBtn));
  sync();
  return wrap;
}

async function removeDockerVolumes() {
  const d = dockerState;
  const sel = d.volumes.filter((v) => d.volSel.has(v.name));
  if (!sel.length) return;
  if (!(await uiConfirm(
    `Permanently delete ${sel.length} Docker volume${sel.length === 1 ? "" : "s"}?\n\n${sel.map((v) => `• ${volLabel(v)}`).join("\n")}\n\n⚠ This runs “docker volume rm”. Whatever is inside (databases, uploads) is gone for good — it is NOT moved to the Trash.`,
    { danger: true, okLabel: "Delete volumes" }))) return;
  d.phase = "working"; d.working = "Removing volumes…"; render();
  try { d.outcome = await invoke("docker_remove_volumes", { names: sel.map((v) => v.name) }); }
  catch (e) { d.outcome = { ok: false, freed_bytes: 0, message: String(e) }; }
  await refreshDockerAfterAction();
}

// =====================================================================
// Startup
// =====================================================================
async function startupView() {
  setTitle("Startup Items", []);
  let rep;
  try { rep = await invoke("startup_items"); }
  catch (e) { return setView(centered("circle-alert", "Something went wrong", String(e), "Try Again", render)); }
  if (state.current !== "startup") return; // navigated away mid-call
  const wrap = h("div", {});
  wrap.append(h("div", { class: "row", style: "padding:16px 24px" },
    h("span", { style: "font-weight:600" }, `${rep.items.length} startup item${rep.items.length === 1 ? "" : "s"}`),
    h("div", { class: "spacer" }),
    h("button", { onClick: () => invoke("open_url", { url: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension" }) }, "Open Login Items Settings")));
  if (rep.partial) wrap.append(h("p", { class: "dim", style: "padding:0 24px 8px" }, "Some system startup folders need Full Disk Access to read. The list below may be incomplete."));
  if (!rep.items.length) return setView(centered("activity", "No startup items found", "Nothing is configured to launch at login in the folders Tabibu can read."));
  for (const it of rep.items) {
    wrap.append(h("div", { class: "list-row" },
      h("div", { class: "meta" }, h("div", { class: "t" }, it.label), h("div", { class: "s mono" }, it.program)),
      h("span", { class: "dim", style: "font-size:11px" }, it.scope),
      h("button", { onClick: () => invoke("reveal_in_finder", { path: it.path }) }, "Reveal")));
  }
  setView(wrap);
}

// =====================================================================
// Security (placeholder — heuristics exist in core; scan UI is M7)
// =====================================================================
const secState = { phase: "idle", items: [] };
function securityView() {
  setTitle("Security", []);
  const s = secState;
  if (s.phase === "scanning") return setView(cancellableSpinner("Checking launch agents and configuration profiles…"));
  if (s.phase === "done") {
    if (!s.items.length) return setView(centered("shield", "No threats found",
      "Tabibu's heuristics found no adware launch agents or rogue browser-policy profiles. Tabibu never runs a resident background scanner — re-scan any time."));
    return setView(securityReview());
  }
  const hero = heroLanding("shield", "Security scan",
    "On-demand check for macOS adware launch agents and rogue managed-browser profiles. Detections go to a locked quarantine vault — never deleted. No resident background scanner.",
    ["Adware launch-agent heuristics", "Rogue browser-policy profiles", "Quarantine vault (move + lock, never delete)"],
    runSecurityScan);
  return setView(hero);
}
async function runSecurityScan() {
  secState.phase = "scanning"; render();
  try { secState.items = await invoke("scan_malware"); secState.phase = "done"; }
  // On failure, return to the hero (not the "no threats" all-clear, which
  // would be a false clean bill of health) and surface the error.
  catch (e) { secState.items = []; secState.phase = "idle"; uiToast(`Security scan failed: ${e}`, { danger: true }); }
  render();
}
function securityReview() {
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "row", style: "padding:16px 24px" },
    h("span", { style: "font-weight:600" }, `${secState.items.length} item(s) to review`),
    h("div", { class: "spacer" }),
    h("button", { onClick: () => { secState.phase = "idle"; render(); } }, "Rescan")));
  wrap.append(h("p", { class: "dim", style: "padding:0 24px 8px" }, "These are heuristic matches — review each before quarantining. Quarantine moves the file to a locked vault; it is never deleted and can be restored."));
  const list = h("div", { class: "list" });
  for (const it of secState.items) {
    list.append(h("div", { class: "item" },
      h("div", { class: "path" }, h("div", { class: "p", title: it.path }, displayPath(it.path)), h("div", { class: "reason" }, it.reason)),
      h("span", { class: `badge ${it.tier}` }, it.tier),
      h("button", { onClick: () => invoke("reveal_in_finder", { path: it.path }) }, "Reveal"),
      h("button", { class: "danger", onClick: () => quarantineItem(it) }, "Quarantine")));
  }
  wrap.append(list);
  return wrap;
}
async function quarantineItem(it) {
  if (!(await uiConfirm(`Move this to the quarantine vault?\n\n${it.path}\n\nIt will be locked (not deleted) and can be restored.`, { danger: true, okLabel: "Quarantine" }))) return;
  invoke("quarantine", { path: it.path })
    .then(() => { secState.items = secState.items.filter((x) => x.path !== it.path); render(); })
    .catch((e) => uiToast(String(e), { danger: true }));
}

// =====================================================================
// Dashboard (Mac Health) — real, measured cards + live colorful line graphs.
// No invented metrics: every number comes straight from the OS.
// =====================================================================
const dashHist = { cpu: [], mem: [] }; // rolling live series (last ~40 samples)
function pushDashHist(sample) {
  dashHist.cpu.push(Math.min(sample.cpu_percent, 100));
  dashHist.mem.push(sample.used_memory_bytes / Math.max(sample.total_memory_bytes, 1) * 100);
  for (const k of ["cpu", "mem"]) if (dashHist[k].length > 40) dashHist[k].shift();
}
let dashSeq = 0;
async function dashboardView() {
  // Supersede any dashboardView still awaiting: without this, re-entering the
  // Dashboard while the first entry's awaits are pending lets both register a
  // 2s interval (double polling), since cancelTimers() already ran for both.
  const mySeq = ++dashSeq;
  setTitle("Dashboard", []);
  setView(centeredSpinner("Reading system health…"));
  // Slow-moving metrics fetched ONCE on entry — battery/thermal/disk each shell
  // out to subprocesses and change on minute scales, so they don't belong on
  // the 2s tick. record_free_space is called once here (backend throttles to
  // ≤1/hour regardless).
  const [disk, sample, battery, thermal] = await Promise.all([
    invoke("disk_space").catch(() => null),
    invoke("monitor_sample", { topN: 1, byCpu: true }).catch(() => null),
    invoke("battery_info").catch(() => null),
    invoke("thermal_info").catch(() => null),
  ]);
  if (state.current !== "dashboard" || mySeq !== dashSeq) return;
  if (sample) pushDashHist(sample);
  let trend = [];
  if (disk) {
    trend = await invoke("record_free_space", {
      tsUnix: Math.floor(Date.now() / 1000), freeBytes: disk.available_bytes,
    }).catch(() => []);
  }
  if (state.current !== "dashboard" || mySeq !== dashSeq) return;
  setView(buildDashboard({ disk, sample, battery, thermal, trend }));

  // Live updater: ONLY monitor_sample (cheap, in-process), updating the two
  // graphs and the CPU/Memory cards in place — no subprocess spawns, no full
  // grid rebuild.
  const t = setInterval(async () => {
    if (state.current !== "dashboard") return;
    const s = await invoke("monitor_sample", { topN: 1, byCpu: true }).catch(() => null);
    if (!s || state.current !== "dashboard") return;
    pushDashHist(s);
    replaceNode("dash-mem-card", memCard(s));
    replaceNode("dash-cpu-card", cpuCard(s));
    replaceNode("dash-cpu-graph", graphCard("CPU", "cpu", "#f97316", "%", "dash-cpu-graph"));
    replaceNode("dash-mem-graph", graphCard("Memory", "mem", "#3b82f6", "%", "dash-mem-graph"));
  }, 2000);
  if (mySeq !== dashSeq) { clearInterval(t); return; } // superseded before we registered
  activeTimers.push(t);
}
function replaceNode(id, node) {
  const el = document.getElementById(id);
  if (el) el.replaceWith(node);
}
// ---- Dashboard accent palette (matches the redesign: violet + lime) ----
const DASH_PRP = "#8b5cf6", DASH_GRN = "#a8d44f", DASH_ORG = "#f97316";

// A metric card: small label, big value, an inline indicator, optional sub.
function metricCard(label, big, indicator, variant, sub, id) {
  const props = { class: "m-card" + (variant ? " " + variant : "") };
  if (id) props.id = id;
  return h("div", props,
    h("div", { class: "m-label" }, label),
    h("div", { class: "m-big" }, big),
    indicator || h("div", {}),
    sub ? h("div", { class: "m-sub" }, sub) : null);
}
// A row of small vertical bars filled to `frac` (the webview's "consistency" look).
function barRow(frac, color) {
  const n = 22, on = Math.round(Math.min(Math.max(frac, 0), 1) * n), bars = [];
  for (let i = 0; i < n; i++) bars.push(h("span", { class: "vbar" + (i < on ? " on" : ""), style: i < on ? `background:${color}` : "" }));
  return h("div", { class: "barrow" }, ...bars);
}
// A row of dots filled to `frac`.
function dotRow(frac, color) {
  const n = 16, on = Math.round(Math.min(Math.max(frac, 0), 1) * n), dots = [];
  for (let i = 0; i < n; i++) dots.push(h("span", { class: "pdot" + (i < on ? " on" : ""), style: i < on ? `background:${color}` : "" }));
  return h("div", { class: "dotrow" }, ...dots);
}
function miniSpark(key, color) {
  const s = dashHist[key];
  return s.length > 1 ? lineChart(s, color, null, 240, 40) : h("div", { class: "m-sub", style: "margin-top:8px" }, "collecting…");
}

function memCard(sample) {
  const f = sample ? sample.used_memory_bytes / Math.max(sample.total_memory_bytes, 1) : 0;
  return metricCard("Memory", `${Math.round(f * 100)}%`, miniSpark("mem", DASH_PRP), "",
    sample ? `${fmtRam(sample.used_memory_bytes)} / ${fmtRam(sample.total_memory_bytes)}` : "—", "dash-mem-card");
}
function cpuCard(sample) {
  const f = sample ? Math.min(sample.cpu_percent, 100) / 100 : 0;
  return metricCard("CPU", `${sample ? Math.round(sample.cpu_percent) : 0}%`, dotRow(f, DASH_PRP), "violet",
    "across all cores", "dash-cpu-card");
}

function buildDashboard({ disk, sample, battery, thermal, trend }) {
  const grid = h("div", { class: "dash2" });
  const freeFrac = disk && disk.total_bytes ? disk.available_bytes / disk.total_bytes : 1;
  const usedFrac = 1 - freeFrac;
  const memFrac = sample && sample.total_memory_bytes ? sample.used_memory_bytes / sample.total_memory_bytes : 0;

  // Honest Mac Health score (0–100) from free-space + memory headroom.
  const score = Math.round(Math.max(0, Math.min(100, (freeFrac * 0.6 + (1 - memFrac) * 0.4) * 100)));
  const verdict = score >= 70 ? "Good" : score >= 40 ? "Fair" : "Low";

  // Big health ring (tall, violet, glowing) — the hero.
  grid.append(h("div", { class: "m-card ring-card" },
    h("div", { class: "ringwrap", html: ringGaugeSvg(score / 100, String(score), DASH_PRP, 176) }),
    h("div", { class: "ring-title" }, "Mac Health"),
    h("div", { class: "m-sub" }, disk ? `${verdict} · ${fmtBytes(disk.available_bytes)} free` : verdict)));

  // Three metric cards (CPU violet + dots, Memory + spark, Storage + bars).
  grid.append(cpuCard(sample));
  grid.append(memCard(sample));
  grid.append(metricCard("Storage", `${Math.round(usedFrac * 100)}%`, barRow(usedFrac, DASH_GRN), "",
    disk ? `${fmtBytes(disk.available_bytes)} free` : "—"));

  // Disk free — semicircle arc gauge (the "80%" look).
  if (disk) {
    grid.append(h("div", { class: "m-card" },
      h("div", { class: "arc-row" },
        h("div", {}, h("div", { class: "m-big" }, fmtBytes(disk.available_bytes)),
          h("div", { class: "m-sub" }, `free of ${fmtBytes(disk.total_bytes)}`)),
        h("div", { class: "arcwrap", html: arcGaugeSvg(usedFrac, DASH_GRN) }))));
  }

  // Battery — gradient bar card.
  if (battery && battery.has_battery) {
    const bf = (battery.charge_percent ?? 0) / 100;
    grid.append(h("div", { class: "m-card violet" },
      h("div", { class: "m-label" }, "Battery"),
      h("div", { class: "m-big" }, battery.charge_percent != null ? `${battery.charge_percent}%` : "—"),
      h("div", { class: "gbar" }, h("i", { style: `width:${Math.max(bf * 100, 3)}%` })),
      h("div", { class: "m-sub" }, [battery.state, battery.cycle_count != null ? `${battery.cycle_count} cycles` : null].filter(Boolean).join(" · "))));
  }

  // Live CPU + Memory graphs.
  grid.append(graphCard("CPU", "cpu", DASH_ORG, "%", "dash-cpu-graph"));
  grid.append(graphCard("Memory", "mem", DASH_PRP, "%", "dash-mem-graph"));

  // Smart Scan CTA (wide, glassy).
  grid.append(h("div", { class: "m-card cta-card" },
    h("div", { class: "m-label" }, "Smart Scan"),
    h("div", { class: "cta-text" }, "Find reclaimable space across caches, logs and large files."),
    h("button", { class: "cta-btn", onClick: () => navigate("smart") }, "Run Smart Scan")));
  return grid;
}

function graphCard(title, key, color, unit, id) {
  const series = dashHist[key];
  const last = series.length ? series[series.length - 1] : 0;
  return h("div", { class: "m-card", id },
    h("div", { class: "m-label" }, title),
    h("div", { class: "m-big", style: `color:${color}` }, `${Math.round(last)}${unit}`),
    series.length > 1 ? lineChart(series, color, null, 280, 56) : h("div", { class: "m-sub", style: "margin-top:8px" }, "collecting…"));
}
// Big ring gauge: a glowing violet arc with the value centred + faint dots around.
function ringGaugeSvg(frac, label, color, size) {
  const cx = size / 2, r = size * 0.36, c = 2 * Math.PI * r, off = c * (1 - Math.min(Math.max(frac, 0), 1));
  let dots = ""; const dn = 44, dr = r + 16;
  for (let i = 0; i < dn; i++) { const a = (i / dn) * 2 * Math.PI; dots += `<circle cx="${(cx + dr * Math.cos(a)).toFixed(1)}" cy="${(cx + dr * Math.sin(a)).toFixed(1)}" r="1" fill="rgba(255,255,255,0.16)"/>`; }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs><filter id="rgl" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
    ${dots}
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="5"/>
    <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 ${cx} ${cx})" filter="url(#rgl)"/>
    <text x="${cx}" y="${cx}" text-anchor="middle" dominant-baseline="central" font-size="${(size * 0.28).toFixed(0)}" font-weight="700" fill="#fff">${label}</text>
  </svg>`;
}
// Semicircle gauge drawn as a fan of small bars filled to `frac`, with a % label.
function arcGaugeSvg(frac, color) {
  const w = 130, hgt = 74, n = 24, on = Math.round(Math.min(Math.max(frac, 0), 1) * n), cx = w / 2, cy = hgt - 8, R = 54;
  let bars = "";
  for (let i = 0; i < n; i++) {
    const a = Math.PI - (i / (n - 1)) * Math.PI;
    const x1 = cx + (R - 11) * Math.cos(a), y1 = cy - (R - 11) * Math.sin(a);
    const x2 = cx + R * Math.cos(a), y2 = cy - R * Math.sin(a);
    const col = i < on ? color : "rgba(255,255,255,0.12)";
    bars += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="3" stroke-linecap="round"/>`;
  }
  return `<svg width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">${bars}<text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="15" font-weight="700" fill="#fff">${Math.round(frac * 100)}%</text></svg>`;
}
// Monotonic id source so each chart's gradient <def> is unique — two charts
// on screen (CPU + Memory) must not collide, or both fills resolve to the
// first matching gradient and render the wrong color.
let gradSeq = 0;
// Colorful SVG line chart with a soft gradient fill. Pure DOM, no deps.
function lineChart(series, color, fmt, w, hgt) {
  const max = Math.max(...series, 1), min = Math.min(...series, 0);
  const range = max - min || 1;
  const n = series.length;
  const pts = series.map((v, i) => [i / (n - 1) * w, hgt - ((v - min) / range) * (hgt - 8) - 4]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
  const area = `${line} L${w} ${hgt} L0 ${hgt} Z`;
  const gid = "grad" + (gradSeq++);
  const label = fmt ? `<text x="2" y="12" font-size="10" fill="var(--text-dim)">${fmt(max)}</text>` : "";
  return h("div", { style: "margin-top:8px", html:
    `<svg width="100%" viewBox="0 0 ${w} ${hgt}" preserveAspectRatio="none" style="display:block">
       <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0" stop-color="${color}" stop-opacity="0.35"/>
         <stop offset="1" stop-color="${color}" stop-opacity="0"/>
       </linearGradient></defs>
       <path d="${area}" fill="url(#${gid})"/>
       <path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
       ${label}
     </svg>` });
}
function ringSvg(value, label, color, size) {
  const r = size * 0.4, c = 2 * Math.PI * r, off = c * (1 - Math.min(Math.max(value, 0), 1)), cx = size / 2;
  return h("div", { html: `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="rgba(255,255,255,0.15)" stroke-width="9"/><circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 ${cx} ${cx})"/><text x="${cx}" y="${cx + 6}" text-anchor="middle" font-size="20" font-weight="700" fill="#fff">${label}</text></svg>` });
}

// =====================================================================
// Settings — telemetry opt-in (default OFF), with an honest explanation.
// =====================================================================
async function settingsView() {
  setTitle("Settings", []);
  const enabled = await invoke("telemetry_enabled").catch(() => false);
  const cb = h("input", { type: "checkbox" });
  cb.checked = enabled;
  cb.addEventListener("change", () => {
    invoke("set_telemetry_enabled", { on: cb.checked }).catch((e) => { uiToast(String(e), { danger: true }); cb.checked = !cb.checked; });
  });
  const sw = h("label", { class: "switch" }, cb, h("span", { class: "track" }));

  // Launch at login (menu bar app — starts hidden in the menu bar).
  const loginOn = await invoke("launch_at_login").catch(() => false);
  if (state.current !== "settings") return; // navigated away mid-call
  const loginCb = h("input", { type: "checkbox" });
  loginCb.checked = loginOn;
  loginCb.addEventListener("change", () => {
    invoke("set_launch_at_login", { on: loginCb.checked })
      .catch((e) => { uiToast(String(e), { danger: true }); loginCb.checked = !loginCb.checked; });
  });
  const loginSw = h("label", { class: "switch" }, loginCb, h("span", { class: "track" }));

  // Full Disk Access lives here — the one place to grant whole-disk access.
  const on = state.fda;
  const fda = h("div", { class: "setting" },
    h("div", { class: "body" },
      h("h3", {}, h("span", { class: "dot", style: `display:inline-block;margin-right:8px;background:${on ? "var(--tier-safe)" : "var(--tier-review)"}` }),
        on ? "Full Disk Access — granted" : "Full Disk Access — not granted"),
      h("p", {}, "macOS gates other apps' containers, Safari/Mail data, and many caches behind Full Disk Access. This one toggle is the universal grant — Tabibu can't enable it for you (Apple security), and there's no per-folder shortcut. Turn Tabibu on in System Settings → Privacy & Security → Full Disk Access, then Relaunch — macOS only applies it when the app restarts."),
      on ? null : h("div", { class: "row", style: "gap:8px;margin-top:10px;flex-wrap:wrap" },
        h("button", { class: "primary", onClick: openFdaSettings }, "Open Privacy Settings"),
        h("button", { onClick: relaunchApp }, "Relaunch Tabibu"),
        h("button", { onClick: recheckFDA }, "Re-check"))));

  // Proactive alerts (Trash large / memory pressure) with per-alert snooze.
  const alertPrefs = await invoke("get_alert_prefs").catch(() => null);
  if (state.current !== "settings") return;
  const alertRow = (kind, title, desc) => {
    const s = (alertPrefs && alertPrefs[kind]) || { enabled: true, snooze_until: null };
    const cb = h("input", { type: "checkbox" });
    cb.checked = s.enabled;
    cb.addEventListener("change", () => {
      invoke("set_alert_enabled", { kind, enabled: cb.checked })
        .then(() => settingsView())
        .catch((e) => { uiToast(String(e), { danger: true }); cb.checked = !cb.checked; });
    });
    const isForever = s.snooze_until && s.snooze_until > 1e12; // u64::MAX sentinel
    const status = !s.enabled ? "off"
      : s.snooze_until ? (isForever ? "ignored until you re-enable it"
        : `snoozed until ${new Date(s.snooze_until * 1000).toLocaleString()}`)
      : "on";
    const snooze = (choice, label) => h("button", {
      onClick: () => invoke("snooze_alert", { kind, choice }).then(() => settingsView())
        .catch((e) => uiToast(String(e), { danger: true })),
    }, label);
    return h("div", { class: "setting" },
      h("div", { class: "body" },
        h("h3", {}, title),
        h("p", {}, `${desc} — currently ${status}.`),
        s.enabled ? h("div", { class: "row", style: "gap:6px;margin-top:8px;flex-wrap:wrap" },
          snooze("daily", "Ignore today"),
          snooze("weekly", "Ignore this week"),
          snooze("forever", "Ignore forever"),
          s.snooze_until ? snooze("clear", "Un-snooze") : null) : null),
      h("label", { class: "switch" }, cb, h("span", { class: "track" })));
  };
  const testBtn = h("button", { class: "primary", onClick: () =>
    invoke("send_test_notification")
      .then(() => uiToast("Test notification sent — check Notification Center"))
      .catch((e) => uiToast(`Couldn't send: ${e}`, { danger: true })) }, "Send test notification");

  setView(h("div", { class: "pad" },
    fda,
    h("div", { class: "setting" },
      h("div", { class: "body" },
        h("h3", {}, "Launch at login"),
        h("p", {}, "Tabibu is a menu bar app: it starts in the menu bar (no Dock icon) and keeps the health readout a click away. Closing the dashboard hides it; quit from the menu bar icon.")),
      loginSw),
    alertRow("trash", "Trash-is-large alert", "Notifies you when the Trash grows past 2 GB, so you can empty it."),
    alertRow("memory", "Memory-pressure alert", "Notifies you when RAM is nearly full, so you can quit a heavy app."),
    alertRow("process_ram", "App-using-lots-of-RAM alert", "Notifies you when a single app is using more than 2 GB of RAM, so you can review or quit it."),
    h("div", { class: "setting" },
      h("div", { class: "body" },
        h("h3", {}, "Notifications"),
        h("p", {}, "If alerts don't appear, allow Tabibu in System Settings → Notifications. Notifications only show from the installed app, not during development."),
        h("div", { class: "row", style: "gap:8px;margin-top:8px" }, testBtn))),
    h("div", { class: "setting" },
      h("div", { class: "body" },
        h("h3", {}, "Share deselection feedback"),
        h("p", {}, "Off by default. When on, Tabibu records only which CATEGORY of suggestion you unchecked (e.g. \"developer caches\"), the safety tier, and a rough size range — never file names, paths, or contents. It helps us learn which suggestions to trust less. Stored locally; turning this off deletes what was collected.")),
      sw)));
}

// =====================================================================
// Universal Binaries — READ-ONLY report (detect + report; user decides)
// =====================================================================
const uniState = { phase: "idle", report: null, error: null, filter: "all", minSize: 0 };
async function universalView() {
  setTitle("Universal Binaries", []);
  const u = uniState;
  if (u.phase === "scanning") return setView(cancellableSpinner("Scanning apps for Intel + Apple Silicon binaries…"));
  if (u.phase === "error") return setView(centered("circle-alert", "Something went wrong", u.error, "Try Again", () => { u.phase = "idle"; render(); }));
  if (u.phase === "done") return setView(universalReport(u.report));
  const hero = heroLanding("layers", "Universal Binaries",
    "Find apps shipping both Intel (x86_64) and Apple Silicon (arm64) code. Your Mac runs only one slice — the other is reclaimable weight. Strip an app to free it (ad-hoc re-signed so it still launches); signed apps are flagged first.",
    ["Scans /Applications & ~/Applications", "Measures the reclaimable (non-native) slice per app", "One-click Strip — with a warning before touching signed apps"],
    runUniversalScan);
  return setView(hero);
}
async function runUniversalScan() {
  const u = uniState;
  u.phase = "scanning"; u.filter = "all"; u.minSize = 0; render();
  try {
    u.report = await invoke("scan_universal");
    u.phase = "done";
  } catch (e) {
    u.phase = "error"; u.error = String(e);
  }
  if (state.current === "universal") render();
}
function signingBadge(sig) {
  // Only ad-hoc / unsigned binaries re-sign cleanly after a strip; anything
  // signed or notarized is likely to break, so flag it Review-colored.
  const strippable = sig === "ad-hoc" || sig === "unsigned";
  return h("span", {
    class: "btag " + (strippable ? "safe" : "review"),
    title: strippable
      ? "Ad-hoc/unsigned — thinning + re-sign is reliable."
      : "Modifying this binary invalidates its signature; the app may refuse to launch.",
  }, strippable ? `${sig} · strippable` : `${sig} · strip may break`);
}
// Thin one app to the native arch (ad-hoc re-sign). Confirms first; warns hard
// for signed/unknown apps whose signature this voids.
async function stripApp(a, native) {
  const freed = fmtBytes(a.reclaimable_bytes);
  const safe = a.category === "safe";
  const msg = safe
    ? `Thin “${a.name}” to ${native}?\n\nFrees ${freed} by removing the other-architecture code, then re-signs it ad-hoc so it still launches. This can't be undone — reinstall the app to restore both architectures.`
    : `⚠️ “${a.name}” is ${a.signing}-signed. Thinning changes its executable and VOIDS that signature — macOS may refuse to launch it (Gatekeeper) until you reinstall.\n\nFrees ${freed}. Continue anyway?`;
  if (!(await uiConfirm(msg, { danger: !safe, okLabel: safe ? "Thin" : "Thin anyway" }))) return;
  let res;
  try { res = await invoke("strip_universal", { path: a.path }); }
  catch (e) { return uiToast(`Strip failed: ${e}`, { danger: true }); }
  if (res.reclaimed_bytes > 0) {
    a.stripped = true; a.freed = res.reclaimed_bytes;
    const warn = res.resigned ? "" : " — re-sign failed, it may not launch";
    uiToast(`Freed ${fmtBytes(res.reclaimed_bytes)} from ${a.name}${warn}`, { danger: !res.resigned });
    render();
  } else {
    uiToast(`Nothing thinned${res.errors && res.errors.length ? ": " + res.errors[0] : ""}`, { danger: true });
  }
}
function universalReport(rep) {
  const wrap = h("div", { class: "review" });
  wrap.append(h("div", { class: "notice", style: "margin:16px 24px" },
    icon("info"),
    h("div", { class: "body" },
      h("h3", {}, `${fmtBytes(rep.safe_reclaimable_bytes)} safe to reclaim · ${fmtBytes(rep.total_reclaimable_bytes)} total across ${rep.apps.length} app${rep.apps.length === 1 ? "" : "s"}`),
      h("p", {}, `This Mac runs ${rep.native_arch}. These apps also carry other-architecture code it never executes. "Safe" apps are ad-hoc/unsigned — Strip thins them to ${rep.native_arch} and re-signs ad-hoc, freeing the space without breaking launch. "Risky" apps are signed/notarized — thinning voids their signature and they may refuse to open, so Strip warns first. Reinstall to restore both architectures.`),
      h("button", { style: "margin-top:8px", onClick: () => { uniState.phase = "idle"; render(); } }, "Rescan"))));
  if (!rep.apps.length) {
    wrap.append(centered("layers", "No universal binaries found",
      `Every app scanned already ships ${rep.native_arch}-only, or none were found in /Applications.`));
    return wrap;
  }
  // Safety filter — the axis the user cares about: what can I strip safely.
  const counts = { all: rep.apps.length, safe: 0, risky: 0, unknown: 0 };
  for (const a of rep.apps) counts[a.category] = (counts[a.category] || 0) + 1;
  const CATS = [["all", "All"], ["safe", "Safe"], ["risky", "Risky"], ["unknown", "Unknown"]];
  const seg = h("div", { class: "seg" });
  for (const [id, label] of CATS) {
    if (id !== "all" && !counts[id]) continue; // hide empty buckets
    seg.append(h("button", { class: uniState.filter === id ? "on" : "",
      onClick: () => { uniState.filter = id; render(); } },
      id === "all" ? label : `${label} (${counts[id]})`));
  }
  // Size filter — big binaries are the ones worth stripping; hide the small fry.
  const THRESHOLDS = [["All sizes", 0], ["≥ 10 MB", 1e7], ["≥ 50 MB", 5e7], ["≥ 100 MB", 1e8], ["≥ 500 MB", 5e8]];
  const sizeSel = h("select", { style: "font-size:12px;padding:3px 6px" });
  for (const [label, v] of THRESHOLDS) {
    const opt = h("option", { value: String(v) }, label);
    if (v === uniState.minSize) opt.selected = "selected";
    sizeSel.append(opt);
  }
  sizeSel.addEventListener("change", () => { uniState.minSize = Number(sizeSel.value); render(); });
  wrap.append(h("div", { class: "filter-row" },
    h("span", { class: "flabel" }, "Safety"), seg,
    h("span", { class: "flabel", style: "margin-left:16px" }, "Size"), sizeSel));

  const shown = rep.apps.filter((a) =>
    (uniState.filter === "all" || a.category === uniState.filter)
    && Number(a.reclaimable_bytes) >= uniState.minSize);
  const list = h("div", { class: "list" });
  if (!shown.length) list.append(h("div", { class: "dim", style: "padding:20px 24px;font-size:12px" }, "No apps match these filters."));
  for (const a of shown) {
    const chips = a.arches.map((x) => h("span", { class: "btag" + (x === rep.native_arch ? " safe" : "") }, x));
    const actions = a.stripped
      ? [h("span", { class: "isize", style: "color:#10b981" }, `✓ Freed ${fmtBytes(a.freed || a.reclaimable_bytes)}`)]
      : [h("span", { class: "isize" }, fmtBytes(a.reclaimable_bytes)),
         h("button", { class: a.category === "safe" ? "primary" : "danger",
           onClick: () => stripApp(a, rep.native_arch) }, "Strip"),
         h("button", { onClick: () => invoke("reveal_in_finder", { path: a.path }) }, "Reveal")];
    list.append(h("div", { class: "item" },
      h("div", { class: "path" },
        h("div", { class: "p", title: a.path }, a.name),
        h("div", { class: "reason" }, `${a.fat_file_count} universal file${a.fat_file_count === 1 ? "" : "s"} · ${displayPath(a.path)}`)),
      h("div", { class: "btags" }, ...chips, signingBadge(a.signing)),
      ...actions));
  }
  wrap.append(list);
  return wrap;
}

// =====================================================================
// Build artifacts (Developer) — rebuildable dev dirs, review → Trash
// =====================================================================
const daState = { phase: "idle", items: [], selection: new Set(), minSize: 0, report: null, error: null };

async function devArtifactsView() {
  setTitle("Build artifacts", []);
  const d = daState;
  if (d.phase === "idle") return setView(heroLanding("package", "Rebuildable build artifacts",
    "Find build & dependency folders that regenerate from source — Rust target/, node_modules, dist/build, C/C++ build trees from CMake, Meson, autotools, waf or plain make (build, build_*, asan…), PyInstaller build/, Lean .lake, graphify-out, __pycache__/.venv, .gradle, Pods, DerivedData, .terraform and more — across your home. Review, then move what you don't need to the Trash (reversible).",
    ["Scans your whole home", "Only flags dirs a project can rebuild", "You choose what to remove"],
    scanDevArtifacts));
  if (d.phase === "scanning") return setView(cancellableSpinner("Scanning for build artifacts…"));
  if (d.phase === "reclaiming") return setView(centeredSpinner("Moving to the Trash…"));
  if (d.phase === "error") return setView(centered("circle-alert", "Something went wrong", d.error, "Back", () => { d.phase = "idle"; render(); }));
  if (d.phase === "done") return setView(daResult());
  return setView(daReview());
}

async function scanDevArtifacts() {
  const d = daState;
  d.phase = "scanning"; d.report = null; render();
  try {
    d.items = await invoke("scan_dev_artifacts", {});
    // Nothing pre-selected: the scan can't tell an abandoned project's output
    // from one being built — or run — right now; the user picks.
    d.selection = new Set();
    d.phase = "review";
  } catch (e) { d.phase = "error"; d.error = String(e); }
  render();
}

function daReview() {
  const d = daState;
  if (!d.items.length) {
    return centered("package", "No rebuildable artifacts found",
      "Nothing under your home matched a known build/dependency directory.", "Scan again", () => { d.phase = "idle"; render(); });
  }
  const minSize = d.minSize || 0;
  const visible = d.items.filter((i) => Number(i.size_bytes) >= minSize);
  const selectedVisible = visible.filter((i) => d.selection.has(i.path));
  const selBytes = selectedVisible.reduce((s, i) => s + Number(i.size_bytes), 0);
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;
  const wrap = h("div", { class: "review" });

  // Size filter — hide small artifacts so you can focus on the big wins.
  const THRESHOLDS = [["All sizes", 0], ["≥ 1 MB", 1e6], ["≥ 10 MB", 1e7], ["≥ 100 MB", 1e8], ["≥ 1 GB", 1e9]];
  const sizeSel = h("select", { style: "font-size:12px;padding:3px 6px" });
  for (const [label, v] of THRESHOLDS) {
    const opt = h("option", { value: String(v) }, label);
    if (v === minSize) opt.selected = "selected";
    sizeSel.append(opt);
  }
  sizeSel.addEventListener("change", () => { d.minSize = Number(sizeSel.value); render(); });

  wrap.append(h("div", { class: "row", style: "padding:16px 24px;gap:12px;flex-wrap:wrap;align-items:flex-end" },
    h("div", { style: "min-width:0;flex:1 1 220px" },
      h("div", { style: "font-weight:600" }, `${visible.length} of ${d.items.length} artifact dir(s) · ${fmtBytes(selBytes)} selected`),
      h("div", { class: "dim", style: "font-size:11px" }, "Rebuildable from source. Tick what you no longer need — nothing is pre-selected, since a project you're building right now looks the same as an abandoned one. Reveal to inspect a folder first.")),
    h("div", { class: "row", style: "gap:8px;flex-wrap:wrap;justify-content:flex-end" },
      h("label", { class: "dim", style: "font-size:11px;display:flex;align-items:center;gap:5px;white-space:nowrap" }, "Show", sizeSel),
      h("button", { style: "white-space:nowrap", onClick: () => {
          if (allVisibleSelected) { for (const i of visible) d.selection.delete(i.path); }
          else { for (const i of visible) d.selection.add(i.path); }
          render();
        } }, allVisibleSelected ? "Deselect all" : "Select all"),
      h("button", { class: "danger", style: "white-space:nowrap", disabled: selectedVisible.length ? null : "", onClick: doReclaimDevArtifacts },
        `Move ${selectedVisible.length} to Trash`))));

  const list = h("div", { class: "list", "data-keep-scroll": "dev-artifacts" });
  for (const i of visible) {
    const on = d.selection.has(i.path);
    list.append(h("div", { class: "item selectable" + (on ? "" : " off"), style: "cursor:pointer",
      onClick: () => { if (on) d.selection.delete(i.path); else d.selection.add(i.path); render(); } },
      h("input", { type: "checkbox", checked: on ? "" : null, tabindex: "-1" }),
      h("div", { class: "path", style: "flex:1;min-width:0" },
        h("div", { class: "p", title: i.path }, displayPath(i.path)),
        h("div", { class: "reason" }, i.reason)),
      h("span", { class: "isize" }, fmtBytes(i.size_bytes)),
      revealBtn(i.path)));
  }
  if (!visible.length) {
    list.append(h("div", { class: "dim", style: "padding:24px;text-align:center" },
      "No artifacts at this size threshold — lower the filter to see smaller ones."));
  }
  wrap.append(list);
  return wrap;
}

async function doReclaimDevArtifacts() {
  const d = daState;
  const minSize = d.minSize || 0;
  // Only trash what's both selected AND currently visible under the size filter,
  // so a hidden-by-filter selection can never be removed by surprise.
  const items = d.items.filter((i) => d.selection.has(i.path) && Number(i.size_bytes) >= minSize);
  if (!items.length) return uiToast("Select at least one folder to remove.");
  const total = items.reduce((s, i) => s + Number(i.size_bytes), 0);
  if (!(await uiConfirm(
    `Move ${items.length} build-artifact folder(s) (${fmtBytes(total)}) to the Trash?\n\nThey rebuild from source when you next build. Reversible — restore from the Trash.`,
    { danger: true, okLabel: "Move to Trash" }))) return;
  d.phase = "reclaiming"; render();
  try { d.report = await invoke("reclaim", { items, extraRoots: [state.home] }); d.phase = "done"; }
  catch (e) { d.phase = "error"; d.error = String(e); }
  render();
}

function daResult() {
  const r = daState.report;
  const freed = r ? fmtBytes(r.reclaimed_bytes) : "0 MB";
  return centered("package", "Build artifacts cleaned",
    `Moved ${freed} to the Trash (${r ? r.succeeded : 0} folder(s)${r && r.failed ? `, ${r.failed} failed` : ""}). Rebuild from source when needed.`,
    "Scan again", () => { daState.phase = "idle"; daState.items = []; render(); });
}

// =====================================================================
// router
// =====================================================================
function render() {
  cancelTimers(); // every full re-render reaps old intervals — no stacking
  const id = state.current;
  if (id === "dashboard") return dashboardView();
  if (["smart", "junk", "large"].includes(id)) return scanView(id);
  if (id === "dupes") return duplicatesView();
  if (id === "disk") return diskView();
  if (id === "space") return spaceView();
  if (id === "memory") return memoryView();
  if (id === "battery") return batteryView();
  if (id === "network") return networkView();
  if (id === "uninstall") return uninstallerView();
  if (id === "brew") return brewView();
  if (id === "devartifacts") return devArtifactsView();
  if (id === "docker") return dockerView();
  if (id === "universal") return universalView();
  if (id === "startup") return startupView();
  if (id === "security") return securityView();
  if (id === "settings") return settingsView();
}

// ---------- boot ----------
async function boot() {
  buildShell();
  try { const info = await invoke("system_info"); state.home = info.home; state.fda = info.full_disk_access; }
  catch (e) { console.error("system_info failed", e); }
  updateFooter();
  // The tray menu and popover steer the dashboard through this event.
  TAURI.event.listen("navigate", (e) => {
    if (typeof e.payload === "string" && e.payload) navigate(e.payload);
  });
  navigate("dashboard");
}
boot();
