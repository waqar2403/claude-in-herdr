// A sidebar laid out like the Claude desktop app's: sessions grouped under collapsible folders,
// newest first, with Pinned on top and Archived at the bottom. A session open in a tab shows its
// agent status and clicking it jumps there; a closed one resumes in a new tab with
// `claude --resume <id>`. The list comes from ~/.local/bin/herdr-claude, which reads the
// transcripts the desktop app and the CLI share in ~/.claude/projects.
//
// One mod, four copies, told apart by props: the list (no props), the top bar ({bar}),
// a row's ⋯ menu ({menu}) and the rename dialog ({rename}). The list copy also:
// - reopens Claude sessions after Herdr's terminals restart (reboot, core crash): Herdr gives
//   such tabs back as plain shells, so it remembers which session each tab held and runs
//   `claude --resume <id>` in it;
// - posts a macOS notification when a session needs you or finishes while Herdr isn't in
//   front, and keeps the count of waiting sessions on the Dock icon;
// - filters by title as you type in the search box, and on Enter searches what was said.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  exec, hc, home, appHome, spaces, terminals, agents, panes, focused, run, theme, settings, layout, checking, window as appWindow,
  props, openOverlay, closeOverlay, nextCommand, shared, setShared, notify, setBadge,
} from "herdr";
import * as fs from "fs/promises";
import { initSettings, renderSettings } from "./settings.js";
import { T, uiFont, loadIcons, icon, isz } from "./look.js";

const HELPER = () => `${home()}/.local/bin/herdr-claude`;
const REFRESH_MS = 20000;
const WATCH_MS = 2000; // agent status for alerts and restarted terminals
const RESTORE_FILE = () => `${appHome()}/data/claude-sessions-restore.json`;
const LOG_FILE = () => `${appHome()}/data/claude-sessions.log`;
// A line per alert sent and session reopened, to answer "why didn't I get a notification?".
// (Mods have no appendFile: read, add, keep the last 200 lines, write.)
async function log(line) {
  try {
    let old = "";
    try { old = await fs.readFile(LOG_FILE(), "utf8"); } catch {}
    const lines = (old + `${new Date().toISOString()} ${line}\n`).split("\n").filter(Boolean).slice(-200);
    await fs.writeFile(LOG_FILE(), lines.join("\n") + "\n");
  } catch {}
}
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh", "nu", "pwsh"]);
const TAB_NAME_MAX = 40; // the same cut as herdr-claude, so both find each other's tabs
const WIDTH = 320;
const ICON = (name) => icon(name, `mods/workspace-chrome/${name}.svg`);
const OWN = (name) => icon(name, `mods/claude-sessions/${name}.svg`);
const sleep = (cx, ms) => new Promise((r) => cx.timer.after(ms, () => r()));

// Measured from the Claude desktop sidebar (dark); light uses the app's own light values.
const PALETTE = {
  dark: { bg: "#262627", text: "#efefef", dim: "#939292", faint: "#6f6f70", hover: "#333334", selected: "#464647", popover: "#303030", line: "#3b3b3c", track: "#3b3b3c", warn: "#d99f38", low: "#f49090" },
  light: { bg: "#fafafa", text: "#1a1a1a", dim: "#666666", faint: "#8a8a8a", hover: "#efefef", selected: "#e3e3e3", popover: "#ffffff", line: "#e3e3e3", track: "#e3e3e3", warn: "#895902", low: "#a42528" },
};
const pal = () => PALETTE[settings()?.dark === false ? "light" : "dark"];

// Sizes (px), measured from the desktop sidebar: 41 px rows 4 px apart, 11 px from the
// sidebar's edges, text 13 px inside the row, groups 24 px apart.
const ROW = 41, GAP = 4, EDGE = 11, INSET = 13, RADIUS = 12, TEXT = T.body, HEAD = T.foot;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? WIDTH) : appWindow()?.platform === "macos" ? 76 : 44 });
}

const trim = (p) => (p ?? "").replace(/\/+$/, "");
const tabName = (s) => (s.length <= TAB_NAME_MAX ? s : s.slice(0, TAB_NAME_MAX - 1).trimEnd() + "…");
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
function folderLabel(folder) {
  if (folder.includes("/Application Support/Claude/scratch-workspaces/")) return "Scratch";
  if (folder === trim(home())) return "Home";
  return folder.split("/").pop();
}

// Which session each terminal's Claude runs, as its status line last said: { t9: { session_id,
// pid } }. It follows /clear and /resume, and it knows plain `claude` tabs.
let LIVE = {};

// The session a terminal runs: what its status line says when that came from the same Claude
// process; else its command names the id (`claude --resume <id>`); else, for one started with
// plain `claude`, its title.
function sessionOf(term) {
  const argv = term.foreground?.argv ?? term.argv ?? [];
  const live = LIVE[term.address];
  if (live?.session_id && live.pid && live.pid === term.foreground?.pid && argv[1] !== "agents") return { id: live.session_id };
  const i = argv.findIndex((a) => a === "--resume" || a === "-r" || a === "--session-id");
  if (i >= 0 && argv[i + 1]) return { id: argv[i + 1] };
  const eq = argv.find((a) => a.startsWith("--resume=") || a.startsWith("--session-id="));
  if (eq) return { id: eq.slice(eq.indexOf("=") + 1) };
  return progOf(term) === "claude" ? { title: clean(term.title) } : null;
}
const progOf = (term) => ((term.foreground?.argv ?? term.argv ?? [])[0] ?? "").split("/").pop().replace(/^-/, "");

// Which live terminal runs which session.
function openSessions() {
  const byId = new Map(), byTitle = new Map();
  for (const term of terminals()) {
    if (term.state && term.state !== "live") continue;
    const s = sessionOf(term);
    if (s?.id) byId.set(s.id, term);
    else if (s?.title) byTitle.set(s.title, term);
  }
  return { byId, byTitle };
}

// A macOS notification. Text goes in as arguments, never into the script itself.
function systemNotify(title, body) {
  exec("osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]).catch(() => {});
}

// Claude starts through `herdr-claude launch`, which picks the account: the one in use, or the
// one named. It then becomes claude itself, so Herdr sees claude in the tab.
const launch = (account, ...args) => [HELPER(), "launch", ...(account ? ["--account", account] : []), ...args];

// A new session gets its id up front (`claude --session-id`), so the sidebar knows which tab
// holds it from the first message and can reopen it after a restart.
function newSessionArgv(account) {
  const hex = () => Math.floor(Math.random() * 16).toString(16);
  const id = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => (c === "x" ? hex() : "89ab"[Math.floor(Math.random() * 4)]));
  return launch(account, "--session-id", id);
}

// The account a terminal's Claude runs, as its status line said, when that came from the
// process running there now.
function accountOf(term) {
  const live = term && LIVE[term.address];
  return live?.pid && live.pid === term.foreground?.pid ? live.account ?? "default" : null;
}

// Local spaces by folder.
function spaceByFolder() {
  const m = new Map();
  for (const s of spaces()) if (!s.machine && s.folder) m.set(trim(s.folder), s);
  return m;
}

// Opens a Claude session in a folder: a new tab in its space, or a new space for the folder.
function openIn(folder, argv, name) {
  const space = spaceByFolder().get(trim(folder));
  if (space) run("tab.new", { space: space.id, folder, argv, focus: true, ...(name ? { name } : {}) });
  else run("space.new", { name: folderLabel(folder), folder, argv, focus: true, ...(name ? { tab: name } : {}) });
}

// ---- the chat view ---------------------------------------------------------------------------
// A session opens as a tab whose terminal runs Claude, with the claude-chat pane beside it,
// zoomed so the tab shows the conversation like the desktop app. `run` returns nothing, so
// the commands that make things go through `herdr-app do`, which prints what it made.

const APP = () => `${home()}/.local/bin/herdr-app`;
async function doCmd(name, args) {
  const r = await exec(APP(), ["do", name, JSON.stringify(args)], { timeout: 15000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${name} failed`).trim());
  try { return JSON.parse(r.stdout); } catch { return {}; }
}
const sessionIdIn = (argv) => {
  const i = argv.findIndex((a) => a === "--resume" || a === "--session-id");
  return i >= 0 ? argv[i + 1] : null;
};

async function addChat(terminal, id, title) {
  const ls = await exec(APP(), ["ls"], { timeout: 15000 });
  let pane = null;
  for (const s of JSON.parse(ls.stdout).spaces ?? []) for (const t of s.tabs ?? []) for (const x of t.terminals ?? []) {
    if (x.terminal === terminal) pane = x.pane;
  }
  if (!pane) throw new Error(`no pane for ${terminal}`);
  const made = await doCmd("pane.split", { direction: "right", pane, mod: "claude-chat", props: { terminal, id, title } });
  if (!made?.pane) return;
  await doCmd("pane.rename", { pane: made.pane, name: tabName(title) });
  await doCmd("pane.zoom", { pane: made.pane });
}

async function openChat(folder, argv, name, title) {
  const space = spaceByFolder().get(trim(folder));
  const made = space
    ? await doCmd("tab.new", { space: space.id, folder, argv, focus: true, ...(name ? { name } : {}) })
    : await doCmd("space.new", { name: folderLabel(folder), folder, argv, focus: true, ...(name ? { tab: name } : {}) });
  if (made?.terminal) await addChat(made.terminal, sessionIdIn(argv), title ?? name ?? "New session");
}

// An open session: show its chat pane, adding one if the tab has none yet.
async function showChat(term, id, title) {
  const tab = term.labels?.["herdr.tab"];
  const chat = panes().find((p) => p.mod === "claude-chat" && p.tab === tab);
  if (chat) {
    run("tab.select", { id: tab });
    run("pane.focus", { pane: chat.pane });
    return;
  }
  run("pane.focus", { terminal: term.address });
  if (id) await addChat(term.address, id, title);
}

const failed = (what) => (e) => notify({ title: what, body: String(e?.message ?? e), level: "error" });
const newSession = (folder, account) => {
  const argv = newSessionArgv(account);
  openChat(folder, argv, null, "New session").catch(failed("Couldn't open a new session"));
};

// ---- usage drawing, the same as the chat view's ------------------------------------------

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function clock(d) {
  const h = d.getHours(), m = d.getMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
function resets(at) {
  const left = at * 1000 - Date.now();
  if (left <= 0) return "Has reset since the last update";
  const mins = Math.round(left / 60000);
  if (mins < 60) return `Resets in ${mins} min`;
  if (mins < 24 * 60) return `Resets in ${Math.floor(mins / 60)} hr ${mins % 60} min`;
  const d = new Date(at * 1000);
  return `Resets ${DAYS[d.getDay()]} ${clock(d)}`;
}
const ago = (mins) => (mins < 60 ? `${mins} min` : mins < 48 * 60 ? `${Math.round(mins / 60)} hr` : `${Math.round(mins / 1440)} days`);
const fillFor = (p, pct) => (pct >= 90 ? p.low : pct >= 70 ? p.warn : p.text);
// A ring filled clockwise from the top.
function ring(p, pct, size) {
  const r = size / 2 - 1.5, c = size / 2, w = 2;
  const circle = PathBuilder.stroke(w).move_to(c, c - r).arc_to(r, r, 0, false, true, c, c + r).arc_to(r, r, 0, false, true, c, c - r).build();
  const f = Math.max(0, Math.min(1, pct / 100));
  const a = f * 2 * Math.PI;
  const arc = f >= 0.999 ? circle : PathBuilder.stroke(w).move_to(c, c - r)
    .arc_to(r, r, 0, f > 0.5, true, c + r * Math.sin(a), c - r * Math.cos(a)).build();
  return div().relative().size(size).flex_none()
    .child(window.paint_path(circle, p.track).absolute().inset_0())
    .when(f > 0.005, (el) => el.child(window.paint_path(arc, fillFor(p, pct)).absolute().inset_0()));
}
function bar(p, pct) {
  const f = Math.max(0, Math.min(1, (pct ?? 0) / 100));
  return div().w_full().h(6).rounded(3).bg(p.track).child(div().h_full().rounded(3).bg(fillFor(p, pct)).w(`${Math.round(f * 100)}%`));
}

const openSettings = (page) => openOverlay({ mod: "claude-sessions", kind: "dialog", width: 820, height: 620, props: { settings: true, page } });

// Claude waits at an empty prompt, with no dialog over it.
function promptReady(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-8);
  return lines.some((l) => l === "❯") && !/trust this folder|Select login method|Press Enter to continue/i.test(text);
}

// An account as the desktop app shows it: its name, else its email.
const accountLabel = (a) => a?.displayName || a?.email || (a?.loggedIn ? "Signed in" : "New account");
function avatar(p, a, size) {
  const letter = (accountLabel(a).match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
  return div().size(size).flex_none().rounded(size / 2).bg(a?.loggedIn ? p.hover : p.bg).border(1).border_color(p.line)
    .flex().items_center().justify_center().text_size(size * 0.43).font_semibold().text_color(a?.loggedIn ? p.text : p.faint)
    .child(letter);
}
const dots = (color) => h_flex().gap(2.5).items_center().children([0, 1, 2].map(() => div().size(3.5).rounded(2).bg(color)));

export default class ClaudeSessions extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => { await loadIcons(); cx.notify(); });
    const p = props() ?? {};
    this.mode = p.bar ? "bar" : p.menu ? "menu" : p.rename ? "rename" : p.settings ? "settings" : "list";
    if (this.mode === "rename") return this.initRename(p.rename);
    if (this.mode === "settings") return initSettings(this);
    if (this.mode !== "list") return;
    this.rows = null; // null until the first read: the loading state
    this.error = null;
    this.busy = false;
    this.hovered = null;
    try { this.collapsed = JSON.parse(localStorage.getItem("collapsed") ?? "{}"); } catch { this.collapsed = {}; }
    this.query = "";
    this.found = null; // { q, ids } from the last search inside conversations
    this.searching = null;
    this.search = InputState.new({ placeholder: "Search sessions" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); cx.notify(); });
    this.search.on("submit", (_e, cx) => this.searchSaid(cx));
    if (checking()) { this.rows = []; return; }
    this.startedAt = Date.now();
    this.restore = null;
    this.prevStatus = null;
    this.badge = 0;
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => { if (appWindow()?.visible !== false) { this.refresh(cx); this.loadPlan(cx); } });
    this.plan = null; // plan limits from `herdr-claude usage`, kept by Claude Code's status line
    this.planOpen = false;
    this.accounts = null; // { active, accounts: [{ name, loggedIn, email, displayName, plan }] }
    this.accountsOpen = false;
    this.loadPlan(cx);
    cx.spawn(async () => {
      try { this.restore = JSON.parse(await fs.readFile(RESTORE_FILE(), "utf8")); } catch { this.restore = {}; }
    });
    cx.timer.every(WATCH_MS, () => {
      try { this.watchAgents(); } catch (e) { console.log(`claude-sessions alerts: ${e}`); }
      try { this.checkRestore(); } catch (e) { console.log(`claude-sessions restore: ${e}`); }
    });
    // The menu and the rename dialog ask for a fresh list when they change something.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") this.refresh(cx);
        if (c === "settings") openSettings();
        if (c === "open-config") this.openInClaude(cx, null, "/config", "Config");
        if (c === "continue") { const m = shared("claude-sessions.continue"); if (m) this.continueOn(cx, m); }
        if (c === "restore-reload") {
          try { this.restore = JSON.parse(await fs.readFile(RESTORE_FILE(), "utf8")); } catch { this.restore = {}; }
          this.checkRestore();
        }
      }
    });
  }

  async close() {
    setBadge(null);
  }

  // ---- reopening sessions after a terminal restart ---------------------------------------

  checkRestore() {
    if (!this.restore || this.rows === null) return;
    const titles = new Map(this.rows.map((r) => [r.title, r.id]));
    const present = new Set();
    const reopened = [];
    let changed = false;
    for (const term of terminals()) {
      const tab = term.labels?.["herdr.tab"];
      if (term.state !== "live" || !tab) continue;
      present.add(term.address);
      if (!term.foreground?.argv?.length) continue; // not reported yet
      const s = sessionOf(term);
      const id = s?.id ?? (s?.title ? titles.get(s.title) : null);
      const entry = this.restore[term.address];
      const same = entry && entry.created === term.created_ms && entry.pid === term.pid;
      if (id) {
        const account = accountOf(term) ?? entry?.account ?? null;
        if (!same || entry.id !== id || entry.tab !== tab || (entry.account ?? null) !== account) {
          this.restore[term.address] = { id, tab, created: term.created_ms, pid: term.pid, ...(account ? { account } : {}) };
          changed = true;
        }
        continue;
      }
      if (!entry || !SHELLS.has(progOf(term))) continue;
      if (same || entry.tab !== tab) {
        // Claude was quit in this tab (same terminal, now a shell), or the address went to
        // another tab: nothing to reopen.
        delete this.restore[term.address];
        changed = true;
        continue;
      }
      // Same tab, new terminal, back at a shell: the core lost it and Herdr gave a shell back.
      this.restore[term.address] = { ...entry, created: term.created_ms, pid: term.pid };
      changed = true;
      hc(["send", term.address, `'${HELPER()}' launch${entry.account ? ` --account ${entry.account}` : ""} --resume ${entry.id}`]).catch(() => {});
      log(`reopened ${entry.id} in ${term.address}`);
      reopened.push(entry.id);
    }
    // Tabs that are gone, once the core has had a minute to report every terminal.
    if (Date.now() - this.startedAt > 60000) {
      for (const a of Object.keys(this.restore)) if (!present.has(a)) { delete this.restore[a]; changed = true; }
    }
    if (changed) fs.writeFile(RESTORE_FILE(), JSON.stringify(this.restore)).catch(() => {});
    if (reopened.length) {
      notify({ title: `Reopened ${reopened.length} Claude session${reopened.length > 1 ? "s" : ""}`, body: "They were open when Herdr's terminals restarted.", level: "info" });
    }
  }

  // ---- alerts -----------------------------------------------------------------------------

  watchAgents() {
    const list = agents();
    const waiting = list.filter((a) => a.status === "blocked" || a.status === "done").length;
    if (waiting !== this.badge) {
      this.badge = waiting;
      setBadge(waiting ? String(waiting) : null);
    }
    const first = this.prevStatus === null;
    if (first) this.prevStatus = new Map();
    const titles = new Map((this.rows ?? []).map((r) => [r.id, r.title]));
    for (const a of list) {
      const was = this.prevStatus.get(a.address);
      this.prevStatus.set(a.address, a.status);
      if (first || was === undefined || was === a.status) continue;
      const news = a.status === "blocked" ? "Needs your input" : a.status === "done" && was === "working" ? "Finished" : null;
      if (!news || appWindow()?.active !== false) continue; // Herdr in front: its own marks are enough
      const term = terminals().find((t) => t.address === a.address);
      const s = term ? sessionOf(term) : null;
      const title = (s?.id && titles.get(s.id)) || s?.title || a.tab_name || a.title || "Claude";
      systemNotify(title, `${news} · ${a.space_name}`);
      log(`alert ${a.address} ${was}->${a.status} "${title}"`);
    }
  }

  // ---- search -----------------------------------------------------------------------------

  searchSaid(cx) {
    const q = this.query.trim();
    if (q.length < 2 || this.searching === q) return;
    this.searching = q;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["search", ...q.split(/\s+/), "--json"], { timeout: 60000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop());
        this.found = { q, ids: new Set(JSON.parse(r.stdout)) };
      } catch (e) {
        this.found = { q, ids: new Set(), error: String(e?.message ?? e) };
      }
      if (this.searching === q) this.searching = null;
      cx.notify();
    });
  }

  clearSearch(cx) {
    this.search.set_value("");
    this.query = "";
    this.found = null;
    cx.notify();
  }

  searchBox(p) {
    return h_flex()
      .id("cs-search")
      .h(36)
      .flex_none()
      .px(INSET)
      .gap(8)
      .rounded(RADIUS)
      .items_center()
      .bg(p.hover)
      .child(svg(ICON("search")).size(isz(14)).flex_none().text_color(p.dim))
      .child(Input.new(this.search).flex_1().h(30).bg(p.hover).text_size(T.body).text_color(p.text))
      .when(this.query.length > 0, (el) => el.child(
        div().id("cs-search-clear").flex_none().p(3).rounded(5).text_color(p.dim)
          .hover((s) => s.bg(p.selected).text_color(p.text))
          .tooltip("Clear")
          .on_click((_e, cx) => this.clearSearch(cx))
          .child(svg(ICON("x")).size(isz(12)))));
  }

  loadPlan(cx) {
    if (this.planLoading) return;
    this.planLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["usage"], { timeout: 10000 });
        const plan = JSON.parse(r.stdout || "{}").plan ?? null;
        if (JSON.stringify(plan) !== JSON.stringify(this.plan)) { this.plan = plan; cx.notify(); }
        const t = await exec(HELPER(), ["terminals"], { timeout: 10000 });
        const live = JSON.parse(t.stdout || "{}");
        if (JSON.stringify(live) !== JSON.stringify(LIVE)) { LIVE = live; cx.notify(); }
      } catch {}
      this.planLoading = false;
      this.loadAccounts(cx, false);
    });
  }

  // ---- accounts ---------------------------------------------------------------------------
  // Each account is its own Claude config folder with its own login, sharing the sessions.
  // New sessions start on the one in use; an open tab keeps its own until it is continued on
  // another, which reopens the same conversation there.

  loadAccounts(cx, refresh) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["account", "list", ...(refresh ? ["--refresh"] : [])], { timeout: 60000 });
        const list = JSON.parse(r.stdout);
        if (JSON.stringify(list) !== JSON.stringify(this.accounts)) { this.accounts = list; cx.notify(); }
      } catch {}
    });
  }

  // "Switch accounts when one runs out": read by each chat view from the helper.
  setAutoSwitch(cx, on) {
    if (this.accounts) { this.accounts = { ...this.accounts, auto: on }; cx.notify(); }
    cx.spawn(async (cx) => {
      await exec(HELPER(), ["account", "auto", on ? "on" : "off"], { timeout: 15000 });
      this.loadAccounts(cx);
    });
  }

  activeAccount() {
    return this.accounts?.accounts.find((a) => a.active) ?? null;
  }

  useAccount(cx, a) {
    this.accountsOpen = false;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(HELPER(), ["account", "use", a.name], { timeout: 15000 });
      if (r.code !== 0) { notify({ title: "Couldn't switch accounts", body: (r.stderr || r.stdout).trim(), level: "error" }); return; }
      if (!a.loggedIn) {
        this.signIn(cx, a.name);
      } else {
        notify({ title: `Using ${accountLabel(a)}`, body: "New sessions start on this account. An open session keeps its own: its chat has a button to continue it on this one.", level: "info" });
      }
      this.loadAccounts(cx, false);
      this.planLoading = false;
      this.loadPlan(cx);
    });
  }

  addAccount(cx) {
    this.accountsOpen = false;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(HELPER(), ["account", "add"], { timeout: 15000 });
      let made = null;
      try { made = JSON.parse(r.stdout); } catch {}
      if (r.code !== 0 || !made?.name) { notify({ title: "Couldn't add an account", body: (r.stderr || r.stdout).trim(), level: "error" }); return; }
      this.signIn(cx, made.name);
      this.loadAccounts(cx, true);
    });
  }

  // Signing in happens in Claude itself: a terminal tab in the folder in front (which the new
  // account already trusts) starts Claude on that account, and once its prompt is ready this
  // types /login, which asks how to sign in and opens the browser.
  signIn(cx, account) {
    this.openInClaude(cx, account, "/login", "Sign in",
      { title: "Sign in to your other account", body: "Choose how to sign in in the new tab. Every account sees the same sessions." });
  }

  // A terminal tab in the folder in front with Claude on that account (null: the one in use);
  // once its prompt is ready, this types the command.
  openInClaude(cx, account, command, name, toast) {
    cx.spawn(async (cx) => {
      try {
        const folder = spaces().find((s) => s.active && !s.machine && s.folder)?.folder ?? home();
        const space = spaceByFolder().get(trim(folder));
        const argv = launch(account);
        const made = space
          ? await doCmd("tab.new", { space: space.id, folder, argv, focus: true, name })
          : await doCmd("space.new", { name: folderLabel(folder), folder, argv, focus: true, tab: name });
        if (toast) notify({ ...toast, level: "info" });
        for (let i = 0; i < 150 && made?.terminal; i++) { // up to a minute, for a trust prompt to be answered
          await sleep(cx, 400);
          const screen = (await hc(["read", made.terminal])).stdout ?? "";
          if (promptReady(screen)) { await hc(["keys", made.terminal, ...command.split(""), "enter"]); break; }
        }
      } catch (e) {
        notify({ title: `Couldn't open ${command}`, body: String(e?.message ?? e), level: "error" });
      }
      this.loadAccounts(cx, true);
    });
  }

  // Reopens an open session on another account: its tab closes, the same conversation opens
  // in a new one with that account's login.
  continueOn(cx, m) {
    cx.spawn(async (cx) => {
      try {
        await doCmd("tab.close", { id: m.tab, confirmed: true });
        for (let i = 0; i < 30 && terminals().some((t) => t.address === m.terminal && t.state === "live"); i++) await sleep(cx, 200);
        await openChat(m.cwd, launch(m.to, "--resume", m.id), tabName(m.title), m.title);
        notify({ title: `Continued on ${m.label}`, body: "If Claude asks whether to copy the session to this account, answer in the chat.", level: "info" });
      } catch (e) {
        notify({ title: "Couldn't continue the session there", body: String(e?.message ?? e), level: "error" });
      }
    });
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["list", "--json"], { timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `exit ${r.code}`);
        this.rows = JSON.parse(r.stdout);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // ---- list -------------------------------------------------------------------------------

  isCollapsed(key) {
    return this.collapsed[key] ?? key === "@archived";
  }

  toggle(key, cx) {
    this.collapsed[key] = !this.isCollapsed(key);
    localStorage.setItem("collapsed", JSON.stringify(this.collapsed));
    cx.notify();
  }

  open(row, term) {
    if (term) {
      showChat(term, row.id, row.title).catch(failed("Couldn't show the chat"));
      return;
    }
    const argv = launch(null, "--resume", row.id);
    if (row.live) {
      // One warning per session: clicking again while it shows adds no more.
      if (this.warned?.id === row.id && Date.now() - this.warned.at < 8000) return;
      this.warned = { id: row.id, at: Date.now() };
      const space = spaceByFolder().get(trim(row.cwd));
      const where = row.where === "desktop" ? "the Claude desktop app" : row.where === "terminal" ? "another terminal" : "the desktop app or another terminal";
      notify({
        title: row.where === "desktop" ? "Open in the desktop app" : "Open in another window",
        body: `"${row.title}" is open in ${where}. Two windows writing to one chat can mix up its history, so close it there first. Click here to open it anyway.`,
        level: "warning",
        action: space
          ? { name: "tab.new", args: { space: space.id, name: tabName(row.title), folder: row.cwd, argv, focus: true } }
          : { name: "space.new", args: { name: folderLabel(trim(row.cwd)), folder: row.cwd, tab: tabName(row.title), argv, focus: true } },
      });
      return;
    }
    openChat(row.cwd, argv, tabName(row.title), row.title).catch(failed("Couldn't open the session"));
  }

  menu(row, term) {
    const tab = term?.labels?.["herdr.tab"] ?? null;
    const active = this.activeAccount();
    const runs = accountOf(term);
    const move = tab && active?.loggedIn && runs && runs !== active.name
      ? { id: row.id, title: row.title, cwd: row.cwd, tab, terminal: term.address, to: active.name, label: accountLabel(active) }
      : null;
    const items = 3 + (tab ? 1 : 0) + (move ? 1 : 0);
    openOverlay({
      mod: "claude-sessions", kind: "popup", at: "pointer", width: move ? 248 : 196, height: items * 32 + 12,
      props: { menu: { id: row.id, title: row.title, pinned: row.pinned, archived: row.archived, tab, move } },
    });
  }

  status(t, p, st, id) {
    if (st === "working") return svg(ICON("spinner")).size(isz(13)).flex_none().text_color(p.dim).spin(900);
    if (st === "blocked") return div().id(`st-${id}`).size(8).mx(2).flex_none().rounded(4).bg(t.blocked).tooltip("Needs you");
    if (st === "done") return div().id(`st-${id}`).size(8).mx(2).flex_none().rounded(4).bg(t.done ?? p.text).tooltip("Finished");
    return div().id(`st-${id}`).size(7).mx(2).flex_none().rounded(4).border(1.5).border_color(p.faint).tooltip("Open in a tab");
  }

  row(t, p, r, ctx, depth) {
    const term = ctx.byId.get(r.id) ?? ctx.byTitle.get(r.title);
    const st = term ? ctx.status.get(term.address) ?? (typeof term.status === "string" ? term.status : null) ?? "idle" : null;
    const selected = Boolean(term) && (term.address === ctx.shown || (Boolean(ctx.chatTab) && term.labels?.["herdr.tab"] === ctx.chatTab));
    const hovered = this.hovered === r.id;
    const elsewhere = !term && r.live;
    const right = hovered || selected
      ? div().id(`more-${r.id}`).flex_none().h(24).px(5).rounded(6).flex().items_center()
        .hover((s) => s.bg(p.hover))
        .tooltip("More")
        .on_click((_e, cx) => { cx.stop_propagation(); this.menu(r, term); })
        .child(dots(p.text))
      : term
        ? this.status(t, p, st, r.id)
        : elsewhere
          ? div().id(`away-${r.id}`).flex_none().text_color(p.faint).tooltip("Open in the desktop app or another terminal").child(svg(ICON("monitor")).size(isz(14)))
          : null;
    return h_flex()
      .id(`cs-${r.id}`)
      .h(ROW)
      .flex_none()
      .pl(INSET + depth * 16)
      .pr(8)
      .gap(8)
      .rounded(RADIUS)
      .items_center()
      .cursor_pointer()
      .when(selected, (el) => el.bg(p.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(p.hover)))
      .on_hover((on, cx) => {
        if (on) this.hovered = r.id;
        else if (this.hovered === r.id) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(r, term); })
      .on_click(() => this.open(r, term))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT).text_color(selected || this.hovered === r.id ? p.text : p.dim).child(r.title))
      .when(Boolean(right), (el) => el.child(right));
  }

  header(t, p, g) {
    const closed = !g.open && this.isCollapsed(g.key);
    const hovered = this.hovered === `g:${g.key}`;
    return h_flex()
      .id(`g-${g.key}`)
      .h(ROW)
      .mt(g.first ? 4 : 24 - GAP)
      .flex_none()
      .pl(INSET)
      .pr(8)
      .gap(6)
      .items_center()
      .cursor_pointer()
      .on_hover((on, cx) => {
        if (on) this.hovered = `g:${g.key}`;
        else if (this.hovered === `g:${g.key}`) this.hovered = null;
        cx.notify();
      })
      .on_click((_e, cx) => { if (!g.open) this.toggle(g.key, cx); })
      .child(div().min_w(0).truncate().text_size(HEAD).text_color(hovered ? p.text : p.dim).child(g.label))
      .when(!g.open, (el) => el.child(svg(ICON(closed ? "chevron-right" : "chevron-down")).size(isz(12)).flex_none().text_color(hovered ? p.text : p.dim)))
      .when(Boolean(g.open), (el) => el.child(div().text_size(T.cap).text_color(p.faint).child(String(g.count))))
      .when(closed && g.count > 0, (el) => el.child(div().text_size(T.cap).text_color(p.faint).child(String(g.count))))
      .child(div().flex_1())
      .when(hovered && Boolean(g.folder), (el) => el.child(
        div().id(`g-new-${g.key}`).flex_none().p(4).rounded(6).text_color(p.dim)
          .hover((s) => s.bg(p.hover).text_color(p.text))
          .tooltip(`New session in ${g.label}`)
          .on_click((_e, cx) => { cx.stop_propagation(); newSession(g.folder); })
          .child(svg(ICON("plus")).size(isz(14)))));
  }

  groups(rows, shownFolder) {
    const visible = rows.filter((r) => r.resumable && !r.side && r.cwd);
    const archived = visible.filter((r) => r.archived);
    const live = visible.filter((r) => !r.archived);
    const pinned = live.filter((r) => r.pinned);
    const byFolder = new Map();
    for (const r of live.filter((r) => !r.pinned)) {
      const f = trim(r.cwd);
      if (!byFolder.has(f)) byFolder.set(f, []);
      byFolder.get(f).push(r);
    }
    // The shown space's folder is listed even before its first session.
    if (shownFolder && !byFolder.has(shownFolder)) byFolder.set(shownFolder, []);
    const folders = [...byFolder.keys()].sort((a, b) => folderLabel(a).localeCompare(folderLabel(b), undefined, { sensitivity: "base" }));
    const out = [];
    if (pinned.length) out.push({ key: "@pinned", label: "Pinned", rows: pinned });
    for (const f of folders) out.push({ key: f, label: folderLabel(f), folder: f, rows: byFolder.get(f) });
    if (archived.length) out.push({ key: "@archived", label: "Archived", rows: archived });
    out.forEach((g, i) => { g.first = i === 0; g.count = g.rows.length; });
    return out;
  }

  // Rows of a group, each nested session right under the one that started it.
  ordered(rows) {
    const ids = new Set(rows.map((r) => r.id));
    const kids = new Map();
    for (const r of rows) if (r.parent && ids.has(r.parent)) {
      if (!kids.has(r.parent)) kids.set(r.parent, []);
      kids.get(r.parent).push(r);
    }
    const out = [];
    const add = (r, depth) => { out.push([r, depth]); for (const k of kids.get(r.id) ?? []) add(k, Math.min(depth + 1, 2)); };
    for (const r of rows) if (!(r.parent && ids.has(r.parent))) add(r, 0);
    return out;
  }

  newRow(p, folder) {
    return h_flex()
      .id("cs-new")
      .h(ROW)
      .flex_none()
      .px(INSET)
      .gap(10)
      .rounded(RADIUS)
      .items_center()
      .cursor_pointer()
      .text_size(TEXT)
      .text_color(p.text)
      .hover((s) => s.bg(p.hover))
      .tooltip(folder ? `New session in ${folderLabel(folder)}` : "Open a space first")
      .on_click(() => { if (folder) newSession(folder); })
      .child(svg(ICON("square-pen")).size(isz(16)).flex_none().text_color(p.text))
      .child("New session");
  }

  note(p, text, action) {
    return v_flex().gap(4)
      .child(div().px(INSET).py(6).text_size(T.foot).text_color(p.dim).child(text))
      .when(Boolean(action), (el) => el.child(
        h_flex().id("note-action").h(32).px(INSET).gap(8).rounded(8).items_center().text_size(T.body).text_color(p.text)
          .cursor_pointer().hover((s) => s.bg(p.hover)).on_click(action.run)
          .child(action.label)));
  }

  renderList(cx) {
    const t = theme();
    const p = pal();
    const root = v_flex().size_full().min_h(0).bg(p.bg).font_family(uiFont()).text_color(p.text);
    const space = spaces().find((s) => s.id === focused()?.space) ?? spaces().find((s) => s.active);
    const shownFolder = space && !space.machine ? trim(space.folder) : null;
    if (narrow()) {
      const icon = (id, name, tip, fn) => div().id(id).p(6).rounded(8).text_color(p.dim)
        .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip(tip).on_click(fn).child(svg(ICON(name)).size(isz(16)));
      return root.items_center().pt(6).gap(4)
        .child(icon("cs-side-rail", "panel-left", "Show sidebar", toggleSidebar))
        .child(icon("cs-new-rail", "square-pen", "New session", () => { if (shownFolder) newSession(shownFolder); }));
    }

    // With the chat pane focused there is no focused terminal: its tab marks the session then.
    const fpane = panes().find((x) => x.pane === focused()?.pane);
    const ctx = {
      status: new Map(agents().map((a) => [a.address, a.status])), ...openSessions(),
      shown: focused()?.terminal, chatTab: fpane?.mod === "claude-chat" ? fpane.tab : null,
    };
    const q = this.query.trim();
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hint = (text) => div().h(32).flex_none().px(INSET).flex().items_center().text_size(T.foot).text_color(p.faint).child(text);

    let body;
    if (this.error) {
      body = this.note(p, `Couldn't read sessions: ${this.error}`, { label: "Try again", run: (_e, cx) => this.refresh(cx) });
    } else if (this.rows === null) {
      body = this.note(p, "Loading sessions\u2026");
    } else if (words.length) {
      // Searching: title matches in their usual groups, all open; then what Enter found inside conversations.
      const byTitle = this.rows.filter((r) => words.every((w) => r.title.toLowerCase().includes(w)));
      const shownIds = new Set();
      const items = [];
      for (const g of this.groups(byTitle, null)) {
        if (!g.rows.length) continue;
        items.push(this.header(t, p, { ...g, open: true }));
        for (const [r, depth] of this.ordered(g.rows)) { shownIds.add(r.id); items.push(this.row(t, p, r, ctx, depth)); }
      }
      const found = this.found?.q === q ? this.found : null;
      if (this.searching === q) items.push(hint("Searching conversations\u2026"));
      else if (found?.error) items.push(hint(`Couldn't search: ${found.error}`));
      else if (found) {
        const said = this.rows.filter((r) => found.ids.has(r.id) && !shownIds.has(r.id) && r.resumable && !r.side);
        if (said.length) {
          items.push(this.header(t, p, { key: "@said", label: "In conversations", rows: said, count: said.length, first: !items.length, open: true }));
          for (const r of said) items.push(this.row(t, p, r, ctx, 0));
        } else if (!items.length) items.push(hint("No sessions match"));
        else items.push(hint("No other conversations mention this"));
      } else {
        if (!items.length) items.push(hint("No titles match"));
        items.push(hint("Press Enter to search inside conversations"));
      }
      body = v_flex().id("cs-list").flex_1().min_h(0).px(EDGE).pb(12).gap(GAP).overflow_y_scrollbar().children(items);
    } else {
      const items = [];
      for (const g of this.groups(this.rows, shownFolder)) {
        items.push(this.header(t, p, g));
        if (this.isCollapsed(g.key)) continue;
        if (!g.rows.length) items.push(div().h(ROW).flex_none().px(INSET).flex().items_center().text_size(T.foot).text_color(p.faint).child("No sessions yet"));
        for (const [r, depth] of this.ordered(g.rows)) items.push(this.row(t, p, r, ctx, depth));
      }
      body = v_flex().id("cs-list").flex_1().min_h(0).px(EDGE).pb(12).gap(GAP).overflow_y_scrollbar().children(items);
    }

    return root
      .child(v_flex().px(EDGE).pt(4).pb(8).gap(6).flex_none().child(this.newRow(p, shownFolder)).child(this.searchBox(p)))
      .child(body)
      .child(h_flex().relative().px(EDGE).py(8).gap(4).flex_none().border_t(1).border_color(p.line)
        .child(this.activeAccount()
          ? this.accountButton(p)
          : h_flex().id("cs-settings").h(34).px(INSET).gap(10).flex_1().rounded(8).items_center().cursor_pointer()
            .text_size(T.body).text_color(p.dim).hover((s) => s.bg(p.hover).text_color(p.text))
            .on_click(() => run("app.settings"))
            .child(svg(ICON("settings")).size(isz(15)).flex_none())
            .child("Settings"))
        .when(Boolean(this.plan?.rate_limits), (el) => el.child(this.planButton(p)))
        .when(this.planOpen && Boolean(this.plan?.rate_limits), (el) => el.child(this.planCard(p)))
        .when(this.accountsOpen && Boolean(this.activeAccount()), (el) => el.child(this.accountsCard(p))));
  }

  accountButton(p) {
    const a = this.activeAccount();
    return h_flex().id("cs-account").h(44).px(8).gap(10).flex_1().min_w(0).rounded(8).items_center().cursor_pointer()
      .hover((s) => s.bg(p.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        this.accountsOpen = !this.accountsOpen;
        this.planOpen = false;
        if (this.accountsOpen) this.loadAccounts(cx, true);
        cx.notify();
      })
      .child(avatar(p, a, 28))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(T.body).text_color(p.text).child(accountLabel(a)))
        .child(div().truncate().text_size(T.cap).text_color(p.faint).child(a.loggedIn ? a.plan ?? a.email ?? "Signed in" : "Not signed in")))
      .child(svg(OWN("chevrons-up-down")).size(isz(14)).flex_none().text_color(p.faint));
  }

  // Every account, the one in use checked; adding one; Herdr's settings, which the button
  // replaced.
  accountsCard(p) {
    const list = this.accounts?.accounts ?? [];
    const row = (id, left, title, sub, right, fn) => h_flex().id(id).min_h(48).px(8).gap(10).rounded(8).items_center().cursor_pointer()
      .hover((s) => s.bg(p.hover)).on_click(fn)
      .child(left)
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(T.body).text_color(p.text).child(title))
        .when(Boolean(sub), (el) => el.child(div().truncate().text_size(T.cap).text_color(p.faint).child(sub))))
      .when(Boolean(right), (el) => el.child(right));
    const sub = (a) => !a.loggedIn ? "Not signed in. Click to sign in."
      : [a.displayName && a.email ? a.email : null, a.plan].filter(Boolean).join(" · ") || null;
    return v_flex().id("cs-accounts").absolute().left(EDGE).right(EDGE).bottom(64).p(6).gap(2)
      .rounded(14).bg(p.popover).border(1).border_color(p.line).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.accountsOpen = false; cx.notify(); })
      .child(div().px(8).pt(6).pb(4).text_size(T.cap).text_color(p.faint).child("Accounts"))
      .children(list.map((a) => row(`acct-${a.name}`, avatar(p, a, 28), accountLabel(a), sub(a),
        a.active ? svg(ICON("check")).size(isz(15)).flex_none().text_color(p.text) : null,
        (_e, cx) => (a.active && a.loggedIn ? (this.accountsOpen = false, cx.notify()) : this.useAccount(cx, a)))))
      .child(row("acct-add", div().size(28).flex_none().rounded(14).border(1).border_color(p.line).flex().items_center().justify_center()
        .child(svg(OWN("user-plus")).size(isz(14)).text_color(p.dim)), "Add another account", null, null, (_e, cx) => this.addAccount(cx)))
      .when(list.length > 1, (el) => {
        const on = Boolean(this.accounts?.auto);
        return el.child(h_flex().id("acct-auto").min_h(48).px(8).gap(10).rounded(8).items_center().cursor_pointer()
          .hover((s) => s.bg(p.hover)).on_click((_e, cx) => this.setAutoSwitch(cx, !on))
          .child(div().w(28).flex_none().flex().justify_center().child(svg(OWN("arrow-right-left")).size(isz(15)).text_color(p.dim)))
          .child(v_flex().flex_1().min_w(0)
            .child(div().text_size(T.body).text_color(p.text).child("Switch when one runs out"))
            .child(div().text_size(T.cap).text_color(p.faint).child("A session that hits its limit continues on another account")))
          .child(h_flex().w(30).h(18).flex_none().px(2).rounded(9).items_center().bg(on ? p.text : p.track)
            .when(on, (el) => el.justify_end()).child(div().size(14).rounded(7).bg(on ? p.bg : p.text))));
      })
      .child(div().mx(8).my(4).h(1).bg(p.line))
      .child(h_flex().id("acct-claude-settings").h(36).px(8).gap(10).rounded(8).items_center().cursor_pointer()
        .text_size(T.body).text_color(p.text).hover((s) => s.bg(p.hover))
        .on_click((_e, cx) => { this.accountsOpen = false; cx.notify(); openSettings(); })
        .child(div().w(28).flex().justify_center().child(svg(ICON("settings")).size(isz(15)).text_color(p.dim)))
        .child("Claude settings"))
      .child(h_flex().id("acct-settings").h(36).px(8).gap(10).rounded(8).items_center().cursor_pointer()
        .text_size(T.body).text_color(p.dim).hover((s) => s.bg(p.hover).text_color(p.text))
        .on_click((_e, cx) => { this.accountsOpen = false; cx.notify(); run("app.settings"); })
        .child(div().w(28).flex().justify_center().child(svg(ICON("monitor")).size(isz(15))))
        .child("Herdr settings"))
      .child(div().px(8).pt(4).pb(6).text_size(T.cap).text_color(p.faint)
        .child("New sessions start on the checked account. An open session keeps its own, and its chat has a button to continue it on another."));
  }

  // ---- plan usage -------------------------------------------------------------------------

  // The current 5-hour session's share, as a ring and a number, beside Settings.
  planButton(p) {
    const w = this.plan.rate_limits.five_hour;
    const live = w && w.resets_at * 1000 > Date.now();
    const pct = live ? Math.round(w.used_percentage) : 0;
    return h_flex().id("cs-plan").h(34).px(10).gap(7).rounded(8).items_center().cursor_pointer()
      .text_size(T.foot).text_color(p.dim).hover((s) => s.bg(p.hover).text_color(p.text))
      .tooltip("Plan usage")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.planOpen = !this.planOpen; this.accountsOpen = false; if (this.planOpen) this.loadPlan(cx); cx.notify(); })
      .child(ring(p, pct, 14))
      .child(div().child(live ? `${pct}%` : "0%"));
  }

  planCard(p) {
    const limits = this.plan.rate_limits;
    const who = this.activeAccount();
    const rows = [div().text_size(T.cap).text_color(p.faint).truncate()
      .child(who ? `Plan usage \u00b7 ${who.email || accountLabel(who)}` : "Plan usage")];
    for (const [key, label] of [["five_hour", "Current session"], ["seven_day", "Weekly"]]) {
      const w = limits[key];
      const live = w && w.resets_at * 1000 > Date.now();
      rows.push(h_flex().justify_between().text_size(T.body)
          .child(div().text_color(p.text).child(label))
          .child(div().text_color(p.dim).child(!w ? "\u2014" : `${live ? Math.round(w.used_percentage) : 0}%`)),
        bar(p, live ? w.used_percentage : 0),
        div().text_size(T.foot).text_color(p.faint)
          .child(!w ? "Shows after Claude's next reply" : live ? resets(w.resets_at) : "A new window starts with your next message"));
    }
    const mins = Math.round((Date.now() / 1000 - (this.plan.received_at ?? 0)) / 60);
    rows.push(div().pt(2).text_size(T.cap).text_color(p.faint)
      .child(mins < 1 ? "Updated just now" : `Updated ${ago(mins)} ago, when Claude last replied`));
    return v_flex().id("cs-plan-card").absolute().left(EDGE).right(EDGE).bottom(this.activeAccount() ? 64 : 52).p(16).gap(8)
      .rounded(14).bg(p.popover).border(1).border_color(p.line).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.planOpen = false; cx.notify(); })
      .children(rows);
  }

  // ---- top bar ----------------------------------------------------------------------------

  renderBar() {
    const p = pal();
    const button = (id, icon, tip, action) => div().id(id).p(6).rounded(7).text_color(p.dim)
      .hover((s) => s.bg(p.hover).text_color(p.text))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .tooltip(tip).on_click(action).child(svg(ICON(icon)).size(isz(16)));
    // In the narrow rail the window buttons fill this bar; the list below has the toggle then.
    if (narrow()) return div().size_full().bg(p.bg);
    const mac = appWindow()?.platform === "macos";
    return h_flex().size_full().bg(p.bg).font_family(uiFont()).items_center().gap(2).pl(mac ? 84 : 12).pr(EDGE)
      .child(button("bar-side", "panel-left", "Hide sidebar", toggleSidebar))
      .child(button("bar-search", "search", "Find a space or tab", () => run("mod.open", { name: "picker" })));
  }

  // ---- ⋯ menu -----------------------------------------------------------------------------

  renderMenu() {
    const p = pal();
    const m = props().menu;
    const overlay = props().overlay;
    const act = (fn) => (_e, cx) => cx.spawn(async () => {
      try { await fn(); } catch (e) { notify({ title: "Couldn't change the session", body: String(e?.message ?? e), level: "error" }); }
      closeOverlay(overlay);
    });
    const helper = async (args) => {
      const r = await exec(HELPER(), args, { timeout: 15000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      run("claude-sessions.refresh");
    };
    const item = (id, icon, label, fn) => h_flex().id(id).h(32).px(10).gap(10).rounded(7).items_center().cursor_pointer()
      .text_size(T.body).text_color(p.text).hover((s) => s.bg(p.hover)).on_click(act(fn))
      .child(svg(ICON(icon)).size(isz(15)).flex_none().text_color(p.dim)).child(label);
    return v_flex().size_full().p(6).bg(p.popover).font_family(uiFont())
      .child(item("m-rename", "square-pen", "Rename", () => openOverlay({
        mod: "claude-sessions", kind: "dialog", width: 420, height: 152,
        props: { rename: { id: m.id, title: m.title, tab: m.tab } },
      })))
      .child(item("m-pin", m.pinned ? "pin-off" : "pin", m.pinned ? "Unpin" : "Pin", () => helper(["set", m.id, m.pinned ? "unpin" : "pin"])))
      .child(item("m-archive", "archive", m.archived ? "Unarchive" : "Archive", () => helper(["set", m.id, m.archived ? "unarchive" : "archive"])))
      .when(Boolean(m.move), (el) => el.child(h_flex().id("m-move").h(32).px(10).gap(10).rounded(7).items_center().cursor_pointer()
        .text_size(T.body).text_color(p.text).hover((s) => s.bg(p.hover))
        .on_click(act(() => { setShared("claude-sessions.continue", m.move); run("claude-sessions.continue"); }))
        .child(svg(OWN("arrow-right-left")).size(isz(15)).flex_none().text_color(p.dim))
        .child(div().min_w(0).truncate().child(`Continue on ${m.move.label}`))))
      .when(Boolean(m.tab), (el) => el.child(item("m-close", "x", "Close tab", () => run("tab.close", { id: m.tab }))));
  }

  // ---- rename dialog ----------------------------------------------------------------------

  initRename(r) {
    this.text = r.title ?? "";
    this.input = InputState.new({ value: this.text });
    this.input.set_selected_range({ start: 0, end: this.text.length });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.saveRename(cx));
    this.input.focus();
  }

  saveRename(cx) {
    const p = props();
    const r = p.rename;
    const name = this.text.trim();
    if (!name || name === r.title) { closeOverlay(p.overlay); return; }
    cx.spawn(async () => {
      const res = await exec(HELPER(), ["rename", r.id, name], { timeout: 15000 });
      if (res.code !== 0) notify({ title: "Couldn't rename the session", body: (res.stderr || res.stdout).trim(), level: "error" });
      else {
        if (r.tab) run("tab.rename", { id: r.tab, name: tabName(name) });
        run("claude-sessions.refresh");
      }
      closeOverlay(p.overlay);
    });
  }

  renderRename() {
    const p = pal();
    const t = theme();
    const button = (id, label, primary, fn) => h_flex().id(id).h(32).px(14).rounded(8).items_center().cursor_pointer()
      .text_size(T.body).font_medium()
      .bg(primary ? p.text : p.hover).text_color(primary ? p.bg : p.text)
      .hover((s) => s.opacity(0.88)).on_click(fn).child(label);
    return v_flex().id("rename").size_full().p(18).gap(14).bg(p.popover).font_family(uiFont()).text_color(p.text)
      .child(div().text_size(T.body).font_semibold().child("Rename session"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(p.bg).text_size(T.body).text_color(p.text))
      .child(h_flex().gap(8).justify_end()
        .child(button("rn-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("rn-save", "Save", true, (_e, cx) => this.saveRename(cx))));
  }

  render(cx) {
    if (this.mode === "bar") return this.renderBar();
    if (this.mode === "menu") return this.renderMenu();
    if (this.mode === "rename") return this.renderRename();
    if (this.mode === "settings") return renderSettings(this, pal(), uiFont(), cx);
    return this.renderList(cx);
  }
}
