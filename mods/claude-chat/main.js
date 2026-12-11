// A Claude Code session drawn like the Claude desktop app's conversation: your messages in
// bubbles on the right, Claude's replies as formatted text, each run of tool calls folded into
// one line ("Ran 3 commands, edited a file") and an "Edited N files" card at the end of a turn.
//
// Claude itself keeps running in the tab's terminal pane, next to this one (zoomed away until
// you ask for it). What you type here goes to that terminal (`hc send`); the stop button and
// the answers to Claude's questions press its keys (`hc interrupt`, `hc keys`). The
// conversation is read from the transcript by `herdr-claude chat`, a little at a time.
//
// The view follows the tab: after /clear or /resume the status line reports the new session
// (`herdr-claude usage --terminal`), and the view switches to it. Model and effort are changed
// through the terminal's own controls for this session only: the /model menu's "s" key, and
// Shift+Up / Shift+Down for effort. Neither changes the default for new sessions.
//
// Props: { terminal: "t9", id: "<session id>", title: "..." }.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextView, Textarea, TextareaState, ScrollHandle } from "gpui-base";
import { exec, hc, home, terminals, agents, panes, focused, run, settings, checking, window as appWindow, props, nextCommand, notify, pickFiles } from "herdr";
import { T, uiFont, loadIcons, icon, isz } from "./look.js";

const HELPER = () => `${home()}/.local/bin/herdr-claude`;
const MONO = "Menlo";
const ICON = (n) => icon(n, `mods/workspace-chrome/${n}.svg`);
const OWN = (n) => icon(n, `mods/claude-chat/${n}.svg`);
const COLUMN = 960; // the desktop app's reading width (768 px at its 125%)
const TURNS_SHOWN = 24; // older turns load on "Show earlier messages"

// The desktop app's conversation colors: dark measured from its window, light from its own
// light values (text 90%, secondary 60%, placeholder 54% black; fills 5% black).
const PALETTE = {
  dark: {
    bg: "#191919", text: "#efefef", dim: "#9c9c9c", faint: "#828282", bubble: "#252525", line: "#353535",
    hover: "#252525", field: "#303030", fieldLine: "#3a3a3a", add: "#32d74b", rm: "#ff6159",
    send: "#efefef", sendText: "#191919", off: "#4a4a4a",
    popover: "#303030", ringTrack: "#3a3a3a", warn: "#d99f38", low: "#f49090", seg: "#3d3d3d", accent: "#d97757", ultra: "#a69aea",
  },
  light: {
    bg: "#ffffff", text: "#1a1a1a", dim: "#666666", faint: "#767676", bubble: "#f2f2f2", line: "#e0e0e0",
    hover: "#f2f2f2", field: "#ffffff", fieldLine: "#dcdcdc", add: "#1e9e3c", rm: "#ff3a30",
    send: "#1a1a1a", sendText: "#ffffff", off: "#d6d6d6",
    popover: "#ffffff", ringTrack: "#e0e0e0", warn: "#895902", low: "#a42528", seg: "#ebebeb", accent: "#ba5b3c", ultra: "#6b5bd2",
  },
};
const pal = () => PALETTE[settings()?.dark === false ? "light" : "dark"];

// How a run of tool calls is summed up, by kind: [one, many].
const VERBS = {
  command: ["ran a command", "ran N commands"],
  read: ["read a file", "read N files"],
  edit: ["edited a file", "edited N files"],
  search: ["searched once", "searched N times"],
  web: ["visited a page", "visited N pages"],
  agent: ["ran an agent", "ran N agents"],
  ask: ["asked a question", "asked N questions"],
  other: ["used a tool", "used N tools"],
};
const KIND_ICON = {
  command: ICON("terminal"), read: OWN("file"), edit: ICON("square-pen"), search: ICON("search"),
  web: OWN("globe"), agent: OWN("bot"), plan: ICON("check"), ask: ICON("square-pen"), other: ICON("settings"),
};

// The desktop app's own tools (task list, session cards) mean nothing here.
const quiet = (t) => t.group === "plan" || /^mcp__ccd_/.test(t.name ?? "");

function summary(tools) {
  const counts = new Map();
  for (const t of tools) if (!quiet(t)) counts.set(t.group, (counts.get(t.group) ?? 0) + 1);
  if (!counts.size) return "Updated the plan";
  const parts = [...counts].map(([g, n]) => { const v = VERBS[g] ?? VERBS.other; return n === 1 ? v[0] : v[1].replace("N", n); });
  const text = parts.slice(0, 3).join(", ") + (parts.length > 3 ? ", and more" : "");
  return text[0].toUpperCase() + text.slice(1);
}

// "claude-opus-5-5" → "Opus 5.5"
function modelName(id) {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?/.exec(id ?? "");
  if (!m) return id ?? "";
  return m[1][0].toUpperCase() + m[1].slice(1) + " " + m[2] + (m[3] ? "." + m[3] : "");
}

// Effort as the desktop app names it next to the model.
const EFFORT = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra", max: "Max" };

// The /model menu's choices (its "Default" row aside), with its own descriptions.
const MODELS = [
  { name: "Opus 5.5", note: "For complex work and everyday tasks" },
  { name: "Sonnet 5.5", note: "Most efficient for simpler tasks" },
  { name: "Fable 5.2", note: "For your toughest challenges" },
  { name: "Haiku 5.5", note: "Fastest for quick answers" },
];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// Shown when only "/" is typed.
const POPULAR = ["/clear", "/compact", "/context", "/usage", "/resume", "/rewind", "/btw", "/init"];
const IMAGE = /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i;

const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));

// The keys that pick `name` in the terminal's open /model menu, for this session only ("s").
function modelKeys(text, name) {
  const lines = text.split("\n");
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/Select model/.test(lines[i])) { at = i; break; }
  if (at < 0 || !lines.slice(at).some((l) => /use this session only/.test(l))) return null;
  const opts = [];
  for (let i = at + 1; i < lines.length; i++) {
    const m = /^\s*(❯)?\s*(\d+)\.\s+(.*?)\s*$/.exec(lines[i]);
    if (m) opts.push({ cur: Boolean(m[1]), label: m[3] });
  }
  const from = opts.findIndex((o) => o.cur), to = opts.findIndex((o) => o.label.startsWith(name));
  if (from < 0 || to < 0) return null;
  const n = to - from;
  return [...Array(Math.abs(n)).fill(n > 0 ? "down" : "up"), "s"];
}

// Claude's prompt is on screen and empty: nothing typed there, no menu open. Keys typed into
// the terminal are only safe then.
function promptEmpty(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.slice(-8).some((l) => l === "❯") && !lines.slice(-30).some((l) => /Select model/.test(l));
}

// Claude's reply box is on screen: a line starting with ❯ right under its top rule. A menu
// such as /config hides it, and text sent then would land in that menu instead.
function promptVisible(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i > 0 && i >= lines.length - 25; i--) {
    if (lines[i].startsWith("❯") && /^─{3,}/.test(lines[i - 1])) return true;
  }
  return false;
}

// Web links in a message you typed. Your text is shown as typed: Markdown characters are escaped,
// each web address becomes a link, and line breaks and indents are kept.
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/g;
// Punctuation that ends a sentence isn't part of the address, nor an unmatched closing bracket.
function trimUrl(u) {
  for (;;) {
    const last = u[u.length - 1];
    if (/[.,;:!?'"*_]/.test(last)) u = u.slice(0, -1);
    else if (last === ")" && (u.match(/\(/g) ?? []).length < (u.match(/\)/g) ?? []).length) u = u.slice(0, -1);
    else if (last === "]" && !u.includes("[")) u = u.slice(0, -1);
    else return u;
  }
}
const escapeMd = (s) => s.replace(/[\\`*_{}\[\]()#+\-.!|<>~&]/g, (c) => "\\" + c);
function lineMd(line) {
  let out = "", at = 0;
  for (const m of line.matchAll(URL_RE)) {
    const u = trimUrl(m[0]);
    out += escapeMd(line.slice(at, m.index)) + `<${u}>`;
    at = m.index + u.length;
  }
  out += escapeMd(line.slice(at));
  return out
    .replace(/^[ \t]+/, (w) => w.replace(/\t/g, "    ").replace(/ /g, "&nbsp;"))
    .replace(/ {2,}/g, (w) => " " + "&nbsp;".repeat(w.length - 1));
}
// Lines next to each other are joined by a hard break; an empty line starts a new paragraph.
function plainMd(lines) {
  return lines.map((l, i) => {
    if (!l.trim()) return "";
    const next = lines[i + 1];
    return lineMd(l) + (next != null && next.trim() ? "\\" : "");
  }).join("\n");
}

// Opens a web link from a message in the browser. Other kinds of link are ignored.
function openLink(cx, url) {
  if (/^https?:\/\/[^/\s]/i.test(url)) cx.open_url(url);
}

// A message as Claude's rewind list shows it: one line, spaces collapsed.
const oneLine = (text) => (text ?? "").replace(/\s+/g, " ").trim();

// The highlighted entry of a list in the terminal ("❯ text"), or null.
function selectedLine(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 60); i--) {
    const m = /^\s*❯\s+(.*?)\s*$/.exec(lines[i]);
    if (m) return m[1];
  }
  return null;
}

// The effort level the terminal shows after a change ("◐ medium · /effort").
function effortOnScreen(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /\b(low|medium|high|xhigh|max) · \/effort/.exec(lines[i]);
    if (m) return m[1];
  }
  return null;
}

// What Claude is doing, from its working line: "✻ Channeling… (9s · ↓ 127 tokens · esc to interrupt)".
function readActivity(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    const m = /^\s*[^\s\w]\s+([A-Z][^()]*…)\s*\(([^)]*)\)/.exec(lines[i]);
    if (m) {
      const detail = m[2].split("·").map((x) => x.trim()).filter((x) => x && !/esc to|interrupt/i.test(x)).slice(0, 2).join(" · ");
      // The step it is on, from the line above: "⏺ Running 1 shell command…".
      let doing = null;
      for (let j = i - 1; j >= Math.max(0, i - 12); j--) {
        if (/^\s*❯/.test(lines[j])) break;
        const d = /^\s*⏺\s+(.*…)\s*$/.exec(lines[j]);
        if (d) { doing = d[1].trim(); break; }
      }
      return { verb: m[1].trim(), detail, doing };
    }
  }
  return null;
}

// "4h 49m 19s", as the desktop app counts a turn.
function elapsed(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return h ? `${h}h ${m}m ${sec}s` : m ? `${m}m ${sec}s` : `${sec}s`;
}

const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n ?? 0));
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function clock(d) {
  const h = d.getHours(), m = d.getMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
// "Resets in 2 hr 41 min", or the day and time when it is more than a day away.
function resets(at) {
  const left = at * 1000 - Date.now();
  if (left <= 0) return "Has reset since the last update";
  const mins = Math.round(left / 60000);
  if (mins < 60) return `Resets in ${mins} min`;
  if (mins < 24 * 60) return `Resets in ${Math.floor(mins / 60)} hr ${mins % 60} min`;
  const d = new Date(at * 1000);
  return `Resets ${DAYS[d.getDay()]} ${clock(d)}`;
}

const MODES = [["auto mode", "Auto"], ["plan mode", "Plan"], ["accept edits", "Accept edits"], ["bypass permissions", "Bypass"]];

// What Claude's terminal is asking, from its screen: the text above its menu and the choices.
// Claude's menus mark the current choice with ❯; the others start in the same column. A
// choice is picked by moving there with the arrow keys and pressing Enter.
function readPrompt(text) {
  const lines = text.split("\n").map((l) => l.replace(/[│╭╮╰╯┌┐└┘]/g, " ").replace(/\s+$/, ""));
  const lo = Math.max(0, lines.length - 45);
  const col = (l) => l.search(/\S/);
  const rule = (l) => /^\s*[─━▔]{3,}/.test(l ?? "");
  const near = (i, d) => { for (let j = i + d; j >= 0 && j < lines.length; j += d) if (lines[j].trim()) return lines[j]; return ""; };
  let cur = -1;
  let block = [];
  let c = -1;
  // The ❯ of a menu. Claude also shows ❯ before each message you sent (with its result under ⎿)
  // and in its reply box: those aren't menus, and a menu has at least two choices.
  for (let i = lines.length - 1; i >= lo && cur < 0; i--) {
    if (!/^\s*❯\s+\S/.test(lines[i]) || (rule(near(i, -1)) && rule(near(i, 1)))) continue;
    const at = lines[i].indexOf("❯") + 1;
    const k0 = at + lines[i].slice(at).search(/\S/);
    const b = [i];
    for (let j = i - 1; j >= lo; j--) { const k = col(lines[j]); if (k < 0) break; if (k === k0) b.unshift(j); else if (k < k0) break; }
    for (let j = i + 1; j < lines.length; j++) { const k = col(lines[j]); if (k < 0) break; if (k === k0) b.push(j); else if (k < k0) break; }
    if (b.length < 2 || b.some((j) => /^\s*⎿/.test(lines[j]))) continue;
    cur = i; block = b; c = k0;
  }
  if (cur < 0) {
    // Numbered choices without a cursor.
    for (let i = lines.length - 1; i >= lo; i--) if (/^\s*\d+[.)]\s+\S/.test(lines[i])) block.unshift(i); else if (block.length && lines[i].trim()) break;
    if (block.length) c = col(lines[block[0]]);
  }
  if (!block.length) return null;
  const options = block.map((i) => {
    const raw = lines[i].replace(/^\s*❯?\s*/, "");
    const m = /^(\d+)[.)]\s+(.*)$/.exec(raw);
    return { num: m ? m[1] : null, label: (m ? m[2] : raw).trim(), selected: i === cur };
  });
  // Up to three paragraphs above the menu (the question, and what it is about).
  const para = [];
  let gaps = 0;
  for (let i = block[0] - 1; i >= lo && para.length < 9; i--) {
    const l = lines[i];
    if (!l.trim()) { if (para.length && lines[i + 1]?.trim() && ++gaps >= 3) break; continue; }
    if (/^[\s─━═▔-]+$/.test(l)) break;
    para.unshift(l.trim());
  }
  const asks = para.length && /\?$/.test(para[para.length - 1]);
  return {
    question: asks ? para[para.length - 1] : null,
    detail: asks ? para.slice(0, -1) : [],
    text: asks ? null : para.join(" "),
    options,
  };
}

// One of Claude's own questions is on screen (folder trust, which account): they end with this.
function menuOnScreen(text) {
  const tail = text.split("\n").filter((l) => l.trim()).slice(-8).join("\n");
  return /enter to (confirm|select|continue)|esc to (cancel|exit)/i.test(tail);
}

// A reply that says the account is out of usage.
const LIMIT_RE = /^You've (hit|reached) your .*limit/i;

// The keys that pick option `n` of a menu read by readPrompt.
function pickKeys(pr, n) {
  const at = pr.options.findIndex((o) => o.selected);
  if (at < 0) return pr.options[n].num ? [pr.options[n].num] : null;
  const moves = n - at;
  return [...Array(Math.abs(moves)).fill(moves > 0 ? "down" : "up"), "enter"];
}

export default class ClaudeChat extends View {
  init(_p, cx) {
    cx.spawn(async (cx) => { await loadIcons(); cx.notify(); });
    this.events = [];
    this.offset = 0;
    this.model = null;
    this.loaded = false;
    this.error = null;
    this.expanded = new Set();
    this.turnsShown = TURNS_SHOWN;
    this.mode = null;
    this.prompt = null;
    this.pending = []; // sent, not yet in the transcript
    this.usage = null; // { session, plan } from `herdr-claude usage`
    this.usageOpen = false;
    this.followId = null; // the session the tab moved on to (/clear, /resume)
    this.menu = null; // "model" while the model menu is open
    this.override = null; // { model, effort, at }: chosen here, not yet reported by the status line
    this.commands = null; // slash commands and skills, from `herdr-claude commands`
    this.sugg = []; // the ones matching what is typed
    this.sugIdx = 0;
    this.files = []; // attached, sent as paths with the next message
    this.copied = null;
    this.hoverTurn = null;
    this.activity = null; // { verb, detail, doing } from the terminal's working line
    this.activityOpen = false;
    this.ultracode = null; // { on, note, ts }: the last /effort ultracode result in the transcript
    this.scroll = ScrollHandle.new();
    this.toEnd = true;
    this.box = TextareaState.new({ placeholder: "Type / for commands" });
    this.box.set_auto_grow(1, 10);
    this.box.on("submit", (e, cx) => { if (!e.shift) this.send(cx, true); });
    this.box.on("change", (_e, cx) => { this.changed(cx); cx.notify(); });
    this.box.on("paste_other", (_e, cx) => this.pasteImage(cx, null));
    if (checking()) { this.loaded = true; return; }
    this.ticks = 0;
    this.load(cx);
    this.readScreen(cx);
    this.loadUsage(cx);
    this.loadCommands(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.box.focus();
        if (c === "refresh") this.load(cx);
      }
    });
  }



  // ---- where this view lives ------------------------------------------------------------

  term() { return props()?.terminal; }
  sid() { return this.followId || props()?.id; }
  terminal() { return terminals().find((t) => t.address === this.term()); }
  tab() { return this.terminal()?.labels?.["herdr.tab"]; }
  myPane() { const tab = this.tab(); return panes().find((p) => p.mod === "claude-chat" && p.tab === tab); }
  status() {
    const a = agents().find((x) => x.address === this.term());
    return a?.status ?? (typeof this.terminal()?.status === "string" ? this.terminal().status : null);
  }
  shown() { return appWindow()?.visible !== false && focused()?.tab === this.tab(); }

  tick(cx) {
    this.ticks++;
    const st = this.status();
    const busy = st === "working" || st === "blocked";
    const every = !this.shown() ? 15 : busy ? 1 : 3;
    if (this.ticks % every === 0) this.load(cx);
    if (this.shown() && (busy || this.ticks % 4 === 0)) this.readScreen(cx);
    if (this.ticks % (this.shown() ? 5 : 30) === 0) this.loadUsage(cx);
    if (this.override && Date.now() - this.override.at > 45000) { this.override = null; cx.notify(); }
    if (st === "working" && this.shown()) cx.notify(); // the turn's clock
    if (st !== this.lastStatus) {
      if (this.atEnd()) this.follow(cx);
      this.lastStatus = st;
      if (st !== "blocked") this.prompt = null;
      if (st !== "working") this.activity = null;
      cx.notify();
    }
  }

  // Scroll to the end, and again over the next frames: formatted text gets its height after
  // its first layout, so one request can stop short.
  follow(cx) {
    this.toEnd = true;
    cx.notify();
    for (const ms of [50, 150, 400, 900]) cx.timer.after(ms, (cx) => { this.toEnd = true; cx.notify(); });
  }

  atEnd() {
    const o = this.scroll.offset(), v = this.scroll.viewport_size(), c = this.scroll.content_size();
    return c.height <= v.height + 1 || o.y + v.height >= c.height - 80;
  }

  load(cx) {
    if (this.loading || !this.sid()) return;
    this.loading = true;
    const sid = this.sid();
    let again = false;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["chat", sid, "--from", String(this.offset)], { timeout: 30000 });
        if (sid !== this.sid()) { again = true; return; } // the tab moved on to another session meanwhile
        const d = JSON.parse(r.stdout || "{}");
        if (d.error) throw new Error(d.error === "no transcript" ? "The conversation starts with your first message." : d.error);
        if (d.reset) { this.events = []; this.ultracode = null; }
        for (const e of d.events) if (e.k === "ultracode") this.ultracode = e;
        if (typeof d.workflows === "boolean" && d.workflows !== this.workflows) { this.workflows = d.workflows; cx.notify(); }
        if (d.events.length || d.reset) {
          const follow = !this.loaded || this.atEnd();
          this.addEvents(d.events);
          this.cache = null;
          this.taskCache = null;
          for (const e of d.events) if (e.k === "user" || e.k === "command" || e.k === "shell") this.arrived(e);
          if (follow) this.follow(cx);
        }
        this.offset = d.offset;
        this.model = d.model ?? this.model;
        this.error = null;
        this.loaded = true;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.loaded = true;
      } finally {
        this.loading = false;
        if (again) this.load(cx);
        cx.notify();
      }
    });
  }

  // Adds what the transcript says. After a rewind, Claude writes the next message as a second
  // child of the point it went back to: the first child and all after it are a dropped branch.
  addEvents(list) {
    for (const e of list) {
      if (e.uuid) {
        const at = this.events.findIndex((x) => x.uuid && x.uuid !== e.uuid && x.parent === e.parent);
        if (at >= 0) this.events.length = at;
        if (this.cut && e.parent === this.cut.parent && e.uuid !== this.cut.uuid) this.cut = null;
      }
      this.events.push(e);
    }
    this.applyCut();
  }

  // Rewound and nothing sent since: the transcript still holds the old branch, so hide it.
  applyCut() {
    if (!this.cut) return;
    const at = this.events.findIndex((x) => x.uuid === this.cut.uuid);
    if (at >= 0) this.events.length = at;
    this.cache = null;
    this.taskCache = null;
  }

  // Edit: the conversation goes back to before this message and its text returns to the box.
  // Revert: the conversation and Claude's file edits go back to before it. Both drive the
  // terminal's own /rewind, so Claude's checkpoints do the work.
  rewindTo(cx, key, e, how) {
    if (this.rewinding) return;
    this.rewinding = key;
    this.confirmRevert = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const err = await this.runRewind(cx, e, how);
        if (err) {
          notify({ title: how === "edit" ? "Couldn't edit the message" : "Couldn't revert", body: err, level: "error" });
          return;
        }
        this.cut = { uuid: e.uuid, parent: e.parent };
        this.applyCut();
        if (how === "edit") {
          this.box.set_value(e.text ?? "");
          this.files = [...(e.files ?? [])];
          this.box.focus();
        } else {
          notify({ title: "Reverted", body: "The chat and Claude's file edits are back to before that message. Changes made by shell commands are not undone.", level: "info" });
        }
      } finally {
        this.rewinding = null;
        cx.notify();
      }
    });
  }

  async runRewind(cx, e, how) {
    const term = this.term();
    const screen = async () => (await hc(["read", term])).stdout ?? "";
    const until = async (test, ms) => {
      let s = "";
      for (let t = 0; t <= ms; t += 150) { s = await screen(); if (test(s)) return s; await sleep(cx, 150); }
      return null;
    };
    if (!(await this.promptReady(cx))) return "Clear what is typed in the terminal, or close its menu, and try again.";
    const users = this.events.filter((x) => x.k === "user" && x.uuid);
    const at = users.findIndex((x) => x.uuid === e.uuid);
    if (at < 0) return "This message is no longer in the conversation.";
    const head = oneLine(e.text);
    const matches = (sel) => {
      const a = oneLine(sel).replace(/…$/, "").trim();
      return Boolean(a) && (head.startsWith(a) || a.startsWith(head));
    };
    await hc(["keys", term, "/", "r", "e", "w", "i", "n", "d", "enter"]);
    if (!(await until((s) => /\(current\)/.test(s) && /Rewind/.test(s), 3000))) {
      await hc(["keys", term, "escape"]);
      return "Claude's rewind list didn't open.";
    }
    // Jump to where it should be, then step up if the list holds entries this view doesn't show.
    const later = users.length - 1 - at;
    await hc(["keys", term, ...Array(later + 1).fill("up")]);
    let sel = selectedLine(await screen());
    for (let i = 0; i < 60 && sel !== null && !matches(sel); i++) {
      await hc(["keys", term, "up"]);
      const next = selectedLine(await screen());
      if (next === sel) { sel = null; break; } // the top of the list
      sel = next;
    }
    if (sel === null || !matches(sel)) {
      await hc(["keys", term, "escape"]);
      return "Couldn't find this message in Claude's rewind list.";
    }
    await hc(["keys", term, "enter"]);
    const s = await until((s) => /Restore conversation/.test(s), 3000);
    if (!s) {
      await hc(["keys", term, "escape", "escape"]);
      return "Claude didn't offer to restore the conversation.";
    }
    const opts = [];
    for (const line of s.split("\n")) {
      const m = /^\s*(❯)?\s*(\d+)\.\s+(.*?)\s*$/.exec(line);
      if (m) opts.push({ cur: Boolean(m[1]), label: m[3] });
    }
    const want = how === "revert" && opts.some((o) => o.label === "Restore code and conversation")
      ? "Restore code and conversation" : "Restore conversation";
    const from = opts.findIndex((o) => o.cur), to = opts.findIndex((o) => o.label === want);
    if (from < 0 || to < 0) {
      await hc(["keys", term, "escape", "escape"]);
      return "Claude's restore options weren't as expected.";
    }
    const n = to - from;
    await hc(["keys", term, ...Array(Math.abs(n)).fill(n > 0 ? "down" : "up"), "enter"]);
    if (!(await until(promptVisible, 5000))) return "Claude didn't return to its prompt.";
    // Claude puts the message back in its prompt: clear it, the box here takes it instead.
    for (let i = 0; i < 40; i++) {
      if (await this.promptReady(cx)) return null;
      await hc(["keys", term, "ctrl+u", "backspace"]);
    }
    return null;
  }

  // Under a message you sent, while pointed at: copy, edit, revert.
  userActions(p, key, e) {
    const busy = this.rewinding === key;
    const confirm = this.confirmRevert === key;
    const copied = this.copied === key;
    const st = this.status();
    const idle = st !== "working" && st !== "blocked" && !this.rewinding;
    let row = h_flex().w_full().justify_end().items_center().gap(2).pt(4)
      .when(!(busy || confirm || copied || this.hoverMsg === key), (el) => el.invisible());
    if (busy) {
      return row.child(h_flex().h(24).gap(6).items_center().text_size(T.foot).text_color(p.dim)
        .child(svg(ICON("spinner")).size(isz(13)).spin(900)).child("Going back…"));
    }
    const btn = (id, icon, tip, fn) => div().id(`${id}-${key}`).p(5).rounded(6).text_color(p.faint).cursor_pointer()
      .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip(tip)
      .on_click((_e, cx) => fn(cx)).child(svg(icon).size(isz(14)));
    row = row.child(btn("ucp", copied ? ICON("check") : OWN("copy"), copied ? "Copied" : "Copy", (cx) => {
      cx.write_to_clipboard(e.text ?? "");
      this.copied = key;
      cx.notify();
      cx.timer.after(1500, (cx) => { if (this.copied === key) { this.copied = null; cx.notify(); } });
    }));
    if (!idle || !this.term()) return row;
    row = row.child(btn("ued", OWN("pencil"), "Edit: go back to before this message and change it", (cx) => this.rewindTo(cx, key, e, "edit")));
    if (confirm) {
      return row.child(div().id(`urv-${key}`).h(24).px(10).ml(2).flex().items_center().rounded(6).text_size(T.foot)
        .bg(p.hover).text_color(p.text).cursor_pointer().hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => this.rewindTo(cx, key, e, "revert"))
        .child("Revert chat and files to here?"));
    }
    return row.child(btn("urv", OWN("undo"), "Revert: undo the chat and Claude's file edits from here on", (cx) => {
      this.confirmRevert = key;
      cx.notify();
      cx.timer.after(5000, (cx) => { if (this.confirmRevert === key) { this.confirmRevert = null; cx.notify(); } });
    }));
  }

  // A message sent from here showed up in the transcript: it is no longer pending. Matched by
  // its text, or else by time, since Claude takes messages in the order they were sent.
  arrived(e) {
    if (!this.pending.length) return;
    const text = (e.text ?? "").trim();
    let i = this.pending.findIndex((p) => p.text.trim() === text || p.text.trim() === `!${text}` || p.text.trim() === `! ${text}`);
    if (i < 0 && Date.parse(e.ts) >= this.pending[0].at - 2000) i = 0;
    if (i >= 0) this.pending.splice(i, 1);
  }

  // The tab runs another session now (/clear, /resume): show that one.
  switchTo(id, cx) {
    this.followId = id;
    this.events = [];
    this.offset = 0;
    this.cache = null;
    this.taskCache = null;
    this.pending = [];
    this.turnsShown = TURNS_SHOWN;
    this.expanded = new Set();
    this.usage = null;
    this.override = null;
    this.ultracode = null;
    this.loaded = false;
    this.error = null;
    this.load(cx);
    this.loadUsage(cx);
    cx.notify();
  }

  // What Claude Code's status line last reported: this session's context and cost, and the plan.
  // It also says which session the tab's Claude runs now, by process id, so a record left by an
  // earlier process in the same terminal is never taken for the current one.
  loadUsage(cx) {
    if (this.usageLoading || !this.sid()) return;
    this.usageLoading = true;
    const sid = this.sid();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["usage", sid, ...(this.term() ? ["--terminal", this.term()] : [])], { timeout: 10000 });
        const u = JSON.parse(r.stdout || "{}");
        const rec = u.terminal;
        delete u.terminal;
        const fg = this.terminal()?.foreground?.pid;
        this.usageLoading = false;
        if (rec?.session_id && rec.pid && rec.pid === fg && rec.session_id !== this.sid()) return this.switchTo(rec.session_id, cx);
        if (sid !== this.sid()) return;
        const o = this.override;
        if (o && o.model && o.model === u.session?.model?.display_name) delete o.model;
        if (o && o.effort && o.effort === u.session?.effort?.level) delete o.effort;
        if (o && !o.model && !o.effort) this.override = null;
        if (JSON.stringify(u) !== JSON.stringify(this.usage)) { this.usage = u; cx.notify(); }
      } catch {}
      this.usageLoading = false;
    });
  }

  loadCommands(cx) {
    if (this.commandsLoading) return;
    this.commandsLoading = true;
    cx.spawn(async (cx) => {
      try {
        const cwd = this.terminal()?.foreground?.cwd;
        const r = await exec(HELPER(), ["commands", ...(cwd ? [cwd] : [])], { timeout: 10000 });
        this.commands = JSON.parse(r.stdout || "[]");
      } catch { this.commands = []; }
      this.commandsLoading = false;
      this.changed(cx);
      cx.notify();
    });
  }

  // The model and effort shown: what was just chosen here, else what the status line reported.
  current() {
    const s = this.usage?.session;
    return {
      model: this.override?.model ?? s?.model?.display_name ?? (this.model ? modelName(this.model) : null),
      effort: this.override?.effort ?? s?.effort?.level ?? null,
      ultracode: Boolean(this.ultracode?.on),
    };
  }

  // When the current turn started: the last message sent.
  turnStart() {
    if (this.pending.length) return this.pending[0].at;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i];
      if (e.k === "user" || e.k === "command" || e.k === "shell") return Date.parse(e.ts) || null;
    }
    return null;
  }

  readScreen(cx) {
    if (this.reading || !this.term()) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["read", this.term()]);
        const text = r.stdout ?? "";
        const tail = text.split("\n").slice(-6).join("\n").toLowerCase();
        const mode = (MODES.find(([k]) => tail.includes(`${k} on`)) ?? [null, "Ask"])[1];
        const prompt = this.moving ? this.prompt : this.status() === "blocked" ? readPrompt(text) : null;
        const activity = this.status() === "working" ? readActivity(text) : null;
        if (mode !== this.mode || JSON.stringify(prompt) !== JSON.stringify(this.prompt) || JSON.stringify(activity) !== JSON.stringify(this.activity)) {
          if (prompt && !this.prompt && this.atEnd()) this.follow(cx);
          this.mode = mode;
          this.prompt = prompt;
          this.activity = activity;
          cx.notify();
        }
      } catch {}
      this.reading = false;
    });
  }

  // ---- talking to the terminal ------------------------------------------------------------

  // fromEnter: the textarea has just put a line break at the cursor; it isn't part of the message.
  send(cx, fromEnter) {
    let value = this.box.value();
    if (fromEnter) {
      const at = this.box.selected_range().start;
      const nl = value.lastIndexOf("\n", at - 1);
      if (nl >= 0 && /^[ \t]*$/.test(value.slice(nl + 1, at))) value = value.slice(0, nl) + value.slice(at);
    }
    // Enter on a half-typed command completes it from the list first.
    const pick = this.sugg[this.sugIdx] ?? this.sugg[0];
    if (pick && pick.name !== value.trim()) { this.complete(pick.name, cx); return; }
    const text = value.replace(/\s+$/, "");
    this.box.set_value("");
    this.sugg = [];
    if ((!text.trim() && !this.files.length) || !this.term()) { cx.notify(); return; }
    const files = this.files.splice(0);
    // Attached files go as paths on lines of their own; Claude reads them from there.
    const message = [text, files.join("\n")].filter((x) => x.trim()).join("\n\n");
    const item = { text, files, at: Date.now() };
    if (!/^\/(model|effort)\b/.test(text)) this.pending.push(item);
    this.follow(cx);
    cx.spawn(async (cx) => {
      if (!promptVisible((await hc(["read", this.term()])).stdout ?? "")) {
        // A menu is open in the terminal: give the message back instead of typing into the menu.
        this.pending = this.pending.filter((x) => x !== item);
        if (!this.box.value()) this.box.set_value(text);
        this.files.push(...files);
        cx.notify();
        notify({ title: "Message not sent", body: "A menu is open in the terminal. Close it with Esc, then send again.", level: "error" });
        return;
      }
      const r = await hc(["send", this.term(), message]);
      if (r.code !== 0) notify({ title: "Couldn't send the message", body: (r.stderr || r.stdout || "").trim(), level: "error" });
    });
  }

  keys(cx, ...keys) {
    cx.spawn(async (cx) => {
      await hc(["keys", this.term(), ...keys]);
      this.readScreen(cx);
    });
  }

  stop(cx) {
    cx.spawn(async () => { await hc(["interrupt", this.term()]); });
  }

  // ---- the reply box: commands, files, keys -----------------------------------------------

  // Keeps the command list in step with what is typed.
  changed(cx) {
    const v = this.box.value();
    // A Tab typed into the box completes the highlighted command.
    if (this.sugg.length && /^\/\S*\t$/.test(v)) { this.complete((this.sugg[this.sugIdx] ?? this.sugg[0]).name, cx); return; }
    if (!/^\/\S*$/.test(v)) { this.sugg = []; return; }
    if (!this.commands) { this.loadCommands(cx); return; }
    const q = v.toLowerCase();
    let list;
    if (q === "/") list = POPULAR.map((n) => this.commands.find((c) => c.name === n)).filter(Boolean);
    else {
      const starts = this.commands.filter((c) => c.name.toLowerCase().startsWith(q));
      const inner = q.length > 2 ? this.commands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q.slice(1))) : [];
      list = [...starts.filter((c) => !c.custom), ...starts.filter((c) => c.custom), ...inner].slice(0, 8);
    }
    if (list.length === 1 && list[0].name.toLowerCase() === q) list = [];
    if (list.map((c) => c.name).join() !== this.sugg.map((c) => c.name).join()) this.sugIdx = 0;
    this.sugg = list;
  }

  complete(name, cx) {
    this.sugg = [];
    this.box.set_value(`${name} `);
    this.box.focus();
    cx.notify();
  }

  // Keys while the reply box has focus: the command list's arrows, Tab and Esc; Esc also
  // closes a menu, or stops Claude, as it does in the desktop app.
  composerKey(e, cx) {
    const k = e.key;
    if (k === "v" && e.modifiers?.platform && !e.modifiers.shift && !e.modifiers.alt) {
      this.pastedAt = 0;
      this.pasteImage(cx, this.box.value());
      return;
    }
    if (this.sugg.length) {
      if (k === "down") this.sugIdx = (this.sugIdx + 1) % this.sugg.length;
      else if (k === "up") this.sugIdx = (this.sugIdx + this.sugg.length - 1) % this.sugg.length;
      else if (k === "tab") return this.complete(this.sugg[this.sugIdx].name, cx);
      else if (k === "escape") this.sugg = [];
      else return;
    } else if (k === "escape") {
      if (this.menu || this.usageOpen) { this.menu = null; this.usageOpen = false; }
      else if (this.status() === "working") this.stop(cx);
      else return;
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  attach(cx) {
    cx.spawn(async (cx) => {
      const picked = await pickFiles({ prompt: "Attach", multiple: true });
      if (picked?.length) this.addFiles(picked, cx);
    });
  }

  addFiles(paths, cx) {
    for (const f of paths) if (f && !this.files.includes(f)) this.files.push(f);
    this.box.focus();
    cx.notify();
  }

  // A paste: files copied to the clipboard (Finder, a screenshot's preview) or its image
  // (Control-Shift-Command-4) are attached. Copied files also paste their names as text: that
  // text is taken back out. `before` is the box's text just before Command-V.
  pasteImage(cx, before) {
    if (Date.now() - (this.pastedAt ?? 0) < 1500) return; // Command-V already handled this one
    this.pastedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["paste-image"], { timeout: 10000 });
        const d = JSON.parse(r.stdout || "{}");
        if (!d.paths?.length) return;
        if (d.files && before != null && this.box.value() !== before) this.box.set_value(before);
        this.addFiles(d.paths, cx);
      } catch {}
    });
  }

  // Dropped files. A screenshot's preview is a temporary file that macOS deletes right after
  // the drag, so files in temporary folders are copied first.
  dropFiles(paths, cx) {
    if (!paths.length) return;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), ["keep", ...paths], { timeout: 10000 });
        const kept = JSON.parse(r.stdout || "{}").paths ?? [];
        if (kept.length) this.addFiles(kept, cx);
        if (kept.length < paths.length) notify({ title: "Couldn't attach a file", body: "It was gone before it could be copied. Drop it again, or paste it.", level: "error" });
      } catch {}
    });
  }

  // ---- model and effort, for this session only ---------------------------------------------

  // Opens the terminal's /model menu, moves to `name` and presses "s" (this session only).
  chooseModel(cx, name) {
    this.menu = null;
    if (!this.term() || this.changing || name === this.current().model) { cx.notify(); return; }
    this.changing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await this.switchModel(cx, name); } finally { this.changing = false; cx.notify(); }
    });
  }

  async switchModel(cx, name) {
    if (!(await this.promptReady(cx))) {
      notify({ title: "Couldn't change the model", body: "Clear what is typed in the terminal, or close its menu, and try again.", level: "error" });
      return;
    }
    this.override = { ...this.override, model: name, at: Date.now() };
    cx.notify();
    {
      // Typed as keys: `hc send` waits for a turn to start, and a menu never starts one.
      await hc(["keys", this.term(), "/", "m", "o", "d", "e", "l", "enter"]);
      let keys = null;
      for (let i = 0; i < 12 && !keys; i++) {
        await sleep(cx, 250);
        keys = modelKeys((await hc(["read", this.term()])).stdout ?? "", name);
      }
      if (keys) await hc(["keys", this.term(), ...keys]);
      else {
        await hc(["keys", this.term(), "esc"]);
        this.override = null;
        notify({ title: "Couldn't change the model", body: "The model menu didn't open in the terminal.", level: "error" });
      }
      await sleep(cx, 1200);
      this.loadUsage(cx);
    }
  }

  // Steps the effort with Shift+Up / Shift+Down, checking the terminal after each step.
  chooseEffort(cx, level) {
    const want = EFFORTS.indexOf(level);
    if (!this.term() || want < 0 || this.changing) return;
    this.changing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await this.stepEffort(cx, level, want); } finally { this.changing = false; cx.notify(); }
    });
  }

  async stepEffort(cx, level, want) {
    const screen = (await hc(["read", this.term()])).stdout ?? "";
    if (!promptEmpty(screen) && /Select model/.test(screen)) return;
    // Ultracode and an effort level are one choice in the desktop app: picking a level ends it.
    if (this.current().ultracode && (await this.promptReady(cx))) await this.ultracodeCommand(cx, false);
    this.override = { ...this.override, effort: level, at: Date.now() };
    cx.notify();
    {
      let cur = EFFORTS.indexOf(effortOnScreen(screen) ?? this.usage?.session?.effort?.level);
      for (let i = 0; i < 6 && cur >= 0 && cur !== want; i++) {
        await hc(["keys", this.term(), cur < want ? "shift+up" : "shift+down"]);
        await sleep(cx, 400);
        const seen = effortOnScreen((await hc(["read", this.term()])).stdout ?? "");
        cur = seen ? EFFORTS.indexOf(seen) : cur + (cur < want ? 1 : -1);
      }
      this.loadUsage(cx);
    }
  }

  // Whether keys can be typed into Claude's prompt: nothing typed there and no menu open. An
  // empty prompt can show grey text, a placeholder or a suggested next message, which reads the
  // same as typed text on the screen. A space settles it: grey text goes away, typed text stays.
  // Backspace then takes the space out again.
  async promptReady(cx) {
    const term = this.term();
    const text = (await hc(["read", term])).stdout ?? "";
    if (promptEmpty(text)) return true;
    if (!promptVisible(text) || /Select model/.test(text)) return false;
    await hc(["keys", term, "space"]);
    await sleep(cx, 250);
    const after = (await hc(["read", term])).stdout ?? "";
    await hc(["keys", term, "backspace"]);
    await sleep(cx, 100);
    return promptEmpty(after);
  }

  // Ultracode: Claude plans the work and runs subagents in parallel, for this session only
  // (`/effort ultracode on|off`). It needs the CLI's "Dynamic workflows" setting on.
  setUltracode(cx, on) {
    if (!this.term() || this.changing) return;
    this.changing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!(await this.promptReady(cx))) {
          notify({ title: "Couldn't change Ultracode", body: "Clear what is typed in the terminal, or close its menu, and try again.", level: "error" });
          return;
        }
        const r = await this.ultracodeCommand(cx, on);
        if (r?.note) notify({ title: "Ultracode is off", body: r.note, level: "info" });
      } finally { this.changing = false; cx.notify(); }
    });
  }

  // Sends the command and waits for its result to reach the transcript. `hc send` itself waits
  // five seconds for a turn that never starts, so it isn't awaited.
  async ultracodeCommand(cx, on) {
    const sentAt = Date.now();
    hc(["send", this.term(), `/effort ultracode ${on ? "on" : "off"}`]).catch(() => {});
    for (let i = 0; i < 20; i++) {
      await sleep(cx, 400);
      this.load(cx);
      if (this.ultracode && Date.parse(this.ultracode.ts) >= sentAt - 2000) return this.ultracode;
    }
    return null;
  }

  // ---- the task list -------------------------------------------------------------------------

  // Claude's task list, rebuilt from its task tools: TaskCreate/TaskUpdate, TodoWrite, and the
  // desktop app's plan tool.
  tasks() {
    if (this.taskCache) return this.taskCache;
    let list = [];
    let intro = null;
    let last = -1, lastUser = -1, next = 1;
    this.events.forEach((e, i) => {
      if (e.k === "user") lastUser = i;
      const t = e.task;
      if (!t) return;
      last = i;
      if (t.op === "set") { list = t.items.map((x) => ({ subject: x.subject, status: x.status ?? "pending" })); intro = t.intro ?? null; }
      else if (t.op === "create") list.push({ id: String(next++), subject: t.subject, status: "pending" });
      else if (t.op === "update") {
        const x = list.find((y) => y.id === t.id);
        if (x && t.status === "deleted") list.splice(list.indexOf(x), 1);
        else if (x) { if (t.status) x.status = t.status; if (t.subject) x.subject = t.subject; }
      } else if (t.op === "advance") {
        const a = list.findIndex((x) => x.status === "in_progress");
        if (a >= 0) list[a].status = "completed";
        const b = list.findIndex((x, j) => j > a && x.status === "pending");
        if (b >= 0) list[b].status = "in_progress";
      } else if (t.op === "mark") {
        for (const n of t.done ?? []) if (list[n - 1]) list[n - 1].status = "completed";
        if (t.start && list[t.start - 1]) list[t.start - 1].status = "in_progress";
      }
    });
    this.taskCache = { list, intro, last, lastUser };
    return this.taskCache;
  }

  // Under the latest message, as in the desktop app: the plan's intro, then each step with a
  // filled check when done, a spinner while in progress, a dashed circle before.
  taskCard(p) {
    let { list, intro, last, lastUser } = this.tasks();
    // The list belongs to the turn that last changed it. Once a newer message is sent, that turn
    // is over: the list goes, so an old unfinished plan never looks like the current work.
    if (!list.length || last < lastUser) return null;
    const st = this.status();
    const working = st === "working";
    // As in the desktop app, a turn that has ended checks off the step it was on.
    if (st && st !== "working" && st !== "blocked") list = list.map((t) => (t.status === "in_progress" ? { ...t, status: "completed" } : t));
    const icon = (st) => st === "completed"
      ? div().size(18).flex_none().rounded(9).bg(p.dim).flex().items_center().justify_center()
        .child(svg(ICON("check")).size(isz(11)).text_color(p.bg))
      : st === "in_progress"
        ? svg(ICON("spinner")).size(isz(18)).flex_none().text_color(p.text).when(working, (el) => el.spin(900))
        : svg(OWN("circle-dashed")).size(isz(18)).flex_none().text_color(p.faint);
    return v_flex().pt(16).gap(14)
      .when(Boolean(intro), (el) => el.child(div().text_size(T.prose).text_color(p.text).child(intro)))
      .child(v_flex().id("cc-tasks").px(18).py(8).rounded(14).border(1).border_color(p.line)
        .children(list.map((t, i) => h_flex().id(`tk-${i}`).min_h(37).gap(12).items_center().text_size(T.prose)
          .child(icon(t.status))
          .child(div().min_w(0).truncate().text_color(t.status === "in_progress" ? p.text : p.dim).child(t.subject)))));
  }

  // Chat only (this pane zoomed) or side by side with the terminal.
  toggleTerminal() {
    const me = this.myPane();
    if (me) run("pane.zoom", { pane: me.pane });
  }

  // ---- the conversation as turns ------------------------------------------------------------

  turns() {
    if (this.cache) return this.cache;
    const turns = [];
    let cur = null;
    const begin = (key, user) => { cur = { key, user, items: [], edits: new Map() }; turns.push(cur); };
    this.events.forEach((e, i) => {
      if (e.k === "ultracode") return;
      if (e.k === "user" || e.k === "command" || e.k === "shell") return begin(`u${i}`, e);
      if (!cur) begin("start", null);
      if (e.k === "compact") cur.items.push({ kind: "note", key: `c${i}`, text: "Earlier messages were summarized to save space" });
      else if (e.k === "interrupt") cur.items.push({ kind: "note", key: `i${i}`, text: "Interrupted" });
      else if (e.k === "text") cur.items.push({ kind: "text", key: `t${i}`, text: e.text });
      else if (e.k === "tool") {
        const last = cur.items[cur.items.length - 1];
        if (last?.kind === "tools") last.tools.push(e);
        else cur.items.push({ kind: "tools", key: `g${i}`, tools: [e] });
        if (e.group === "edit" && e.path) {
          const f = cur.edits.get(e.path) ?? { path: e.path, add: 0, rm: 0 };
          f.add += e.add ?? 0;
          f.rm += e.rm ?? 0;
          cur.edits.set(e.path, f);
        }
      }
    });
    this.cache = turns;
    return turns;
  }

  // ---- drawing ------------------------------------------------------------------------------

  row(child) {
    // Every direct child of the scroll area is one full-width row, so scrolling to the last
    // child reaches the bottom; the content sits in a centered column.
    return h_flex().w_full().flex_none().justify_center().px(28).child(v_flex().w_full().max_w(COLUMN).child(child));
  }

  bubble(p, key, e, pending) {
    const files = e.files ?? [];
    const body = e.k === "shell"
      ? div().font_family(MONO).text_size(T.code).child(`! ${e.text}`)
      : e.k === "command"
        ? div().font_family(MONO).text_size(T.code).child(e.text)
        : e.text ? this.userText(p, key, e.text) : null;
    return h_flex().w_full().justify_end().pt(28).pb(6).child(
      v_flex().min_w(0).max_w(750).px(21).py(14).gap(8).rounded(20).bg(p.bubble).text_size(T.prose).text_color(p.text)
        .when(Boolean(pending), (el) => el.opacity(0.6))
        .when(Boolean(body), (el) => el.child(body))
        .when(files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).children(files.map((f, i) => this.fileChip(p, `${key}-f${i}`, f, p.field)))))
        .when(e.images > 0, (el) => el.child(div().text_size(T.foot).text_color(p.dim).child(e.images === 1 ? "1 image" : `${e.images} images`)))
        .when(Boolean(pending), (el) => el.child(div().text_size(T.cap).text_color(p.dim).child(this.status() === "working" ? "Queued" : "Sending…"))));
  }

  // A file attached to a message: its name, with a remove button while it is still in the box.
  fileChip(p, id, path, bg, remove) {
    return h_flex().id(id).h(28).max_w(260).pl(8).pr(remove ? 3 : 10).gap(6).rounded(8).items_center().bg(bg)
      .text_size(T.foot).text_color(p.text).tooltip(path)
      .child(svg(OWN(IMAGE.test(path) ? "image" : "file")).size(14).flex_none().text_color(p.dim))
      .child(div().min_w(0).truncate().child(path.split("/").pop()))
      .when(Boolean(remove), (el) => el.child(div().id(`${id}-x`).p(3).rounded(5).flex_none().text_color(p.dim).cursor_pointer()
        .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip("Remove")
        .on_click(remove).child(svg(ICON("x")).size(isz(12)))));
  }

  // A long message shows its first lines, with "Show more".
  userText(p, key, text) {
    const lines = text.split("\n");
    const long = lines.length > 12 || text.length > 900;
    const open = this.expanded.has(key);
    let shown = lines;
    if (long && !open) {
      shown = [];
      let n = 0;
      for (const l of lines) { if (shown.length >= 10 || n > 700) break; shown.push(l.length > 700 - n ? l.slice(0, Math.max(0, 700 - n)) + "\u2026" : l); n += l.length; }
    }
    return v_flex().gap(2)
      .child(TextView.markdown(`umd-${key}`, plainMd(shown)).raw_html(false).selectable(true)
        .text_size(T.prose).text_color(p.text).on_link_click((url, cx) => openLink(cx, url)))
      .when(long, (el) => el.child(div().id(`${key}-more`).pt(6).text_size(T.foot).text_color(p.dim).cursor_pointer()
        .hover((s) => s.text_color(p.text))
        .on_click((_e, cx) => { if (open) this.expanded.delete(key); else this.expanded.add(key); cx.notify(); })
        .child(open ? "Show less" : "Show more")));
  }

  tools(p, item) {
    const open = this.expanded.has(item.key);
    const head = h_flex().id(`tg-${item.key}`).gap(6).py(6).items_center().cursor_pointer().text_size(T.body).text_color(p.dim)
      .hover((s) => s.text_color(p.text))
      .on_click((_e, cx) => { if (open) this.expanded.delete(item.key); else this.expanded.add(item.key); cx.notify(); })
      .child(div().child(summary(item.tools)))
      .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(isz(13)).flex_none());
    if (!open) return v_flex().pt(4).child(head);
    return v_flex().pt(4).child(head).child(
      v_flex().ml(2).pl(14).border_l(1).border_color(p.line).gap(2).pb(4).children(item.tools.filter((t) => !quiet(t)).map((t, i) =>
        h_flex().id(`tl-${item.key}-${i}`).gap(8).py(3).items_center().text_size(T.code).text_color(p.dim)
          .child(svg(KIND_ICON[t.group] ?? KIND_ICON.other).size(isz(13)).flex_none().text_color(p.faint))
          .child(div().min_w(0).truncate().child(t.label || t.name))
          .when(t.group === "edit" && (t.add || t.rm), (el) => el
            .child(div().flex_none().text_color(p.add).child(`+${t.add ?? 0}`))
            .child(div().flex_none().text_color(p.rm).child(`−${t.rm ?? 0}`))))));
  }

  edits(p, turn) {
    const files = [...turn.edits.values()];
    const add = files.reduce((n, f) => n + f.add, 0), rm = files.reduce((n, f) => n + f.rm, 0);
    const counts = (a, r) => h_flex().gap(8).flex_none().text_size(T.body)
      .child(div().text_color(p.add).child(`+${a}`))
      .child(div().text_color(p.rm).child(`−${r}`));
    return v_flex().mt(18).rounded(14).border(1).border_color(p.line).text_color(p.text)
      .child(h_flex().h(46).px(20).items_center().border_b(1).border_color(p.line).text_size(T.prose)
        .child(files.length === 1 ? "Edited 1 file" : `Edited ${files.length} files`))
      .child(v_flex().py(6).children(files.map((f, i) =>
        h_flex().id(`ef-${turn.key}-${i}`).h(36).px(20).gap(10).items_center().text_size(T.prose)
          .child(svg(OWN("file")).size(isz(15)).flex_none().text_color(p.dim))
          .child(div().flex_1().min_w(0).truncate().tooltip(f.path).child(f.path.split("/").pop()))
          .child(counts(f.add, f.rm)))))
      .when(files.length > 1, (el) => el.child(h_flex().h(36).px(20).pb(6).gap(8).items_center().text_size(T.prose)
        .child(div().child("Total")).child(counts(add, rm))));
  }

  turn(p, t, live, last) {
    const out = [];
    if (t.user) {
      const actions = t.user.k === "user" && t.user.uuid;
      out.push(v_flex().id(`msg-${t.key}`)
        .on_hover((on, cx) => {
          if (on) this.hoverMsg = t.key; else if (this.hoverMsg === t.key) this.hoverMsg = null;
          cx.notify();
        })
        .child(this.bubble(p, t.key, t.user))
        .when(Boolean(actions), (el) => el.child(this.userActions(p, t.key, t.user))));
    }
    for (const item of t.items) {
      if (item.kind === "text") {
        out.push(v_flex().pt(14).child(TextView.markdown(`md-${item.key}`, item.text).selectable(true).raw_html(false)
          .on_link_click((url, cx) => openLink(cx, url)).text_size(T.prose).text_color(p.text).w_full()));
      } else if (item.kind === "tools" && item.tools.some((t) => !quiet(t))) out.push(this.tools(p, item));
      else if (item.kind === "note") out.push(div().pt(16).text_size(T.foot).text_color(p.faint).child(item.text));
    }
    if (t.edits.size && !live) out.push(this.edits(p, t));
    const said = t.items.filter((i) => i.kind === "text").map((i) => i.text).join("\n\n").trim();
    if (said && !live) out.push(this.turnActions(p, t, said, last));
    return v_flex().id(`turn-${t.key}`)
      .on_hover((on, cx) => {
        if (on) this.hoverTurn = t.key; else if (this.hoverTurn === t.key) this.hoverTurn = null;
        cx.notify();
      })
      .children(out);
  }

  // Under a reply: copy its text. On the last reply always, on the others while pointed at.
  turnActions(p, t, text, last) {
    const copied = this.copied === t.key;
    return h_flex().pt(10).gap(2)
      .when(!last && !copied && this.hoverTurn !== t.key, (el) => el.invisible())
      .child(div().id(`cp-${t.key}`).p(5).rounded(6).text_color(p.faint).cursor_pointer()
        .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip(copied ? "Copied" : "Copy")
        .on_click((_e, cx) => {
          cx.write_to_clipboard(text);
          this.copied = t.key;
          cx.notify();
          cx.timer.after(1500, (cx) => { if (this.copied === t.key) { this.copied = null; cx.notify(); } });
        })
        .child(svg(copied ? ICON("check") : OWN("copy")).size(isz(14))));
  }

  // Claude is asking something in the terminal: its choices as buttons.
  ask(p) {
    const pr = this.prompt;
    const card = v_flex().mt(18).p(16).gap(10).rounded(14).border(1).border_color(p.line).bg(p.field);
    if (!pr?.options?.length) {
      return card
        .child(div().text_size(T.prose).text_color(p.text).child("Claude needs your input in the terminal"))
        .child(this.textButton(p, "ask-term", "Show terminal", () => this.toggleTerminal()));
    }
    return card
      .when(Boolean(pr.text), (el) => el.child(div().text_size(T.body).text_color(p.dim).child(pr.text)))
      .when(Boolean(pr.question), (el) => el.child(div().text_size(T.prose).text_color(p.text).child(pr.question)))
      .when(pr.detail.length > 0, (el) => el.child(v_flex().px(10).py(8).rounded(8).bg(p.bubble).font_family(MONO).text_size(T.foot).text_color(p.dim)
        .children(pr.detail.map((l, i) => div().id(`pd-${i}`).truncate().child(l)))))
      .child(v_flex().gap(4).children(pr.options.map((o, n) =>
        h_flex().id(`po-${n}`).h(36).px(12).gap(10).rounded(8).items_center().cursor_pointer()
          .text_size(T.body).text_color(p.text).hover((s) => s.bg(p.hover))
          .on_click((_e, cx) => { const k = pickKeys(pr, n); if (k) this.keys(cx, ...k); })
          .child(div().flex_none().w(18).text_color(p.faint).child(String(n + 1)))
          .child(div().min_w(0).truncate().child(o.label)))))
      .child(h_flex().pt(2).child(this.textButton(p, "ask-term", "Show terminal", () => this.toggleTerminal())));
  }

  // Which account this session runs on, when it matters: it isn't the one new sessions start on,
  // or it is out of usage and another account could carry on. One button continues it there.
  accountNotice(p) {
    const u = this.usage;
    const accounts = u?.accounts ?? [];
    const mine = u?.session_account;
    if (accounts.length < 2 || !this.term()) return null;
    const label = (n) => accounts.find((a) => a.name === n)?.label ?? n;
    const bar = v_flex().id("cc-acct").px(14).py(10).gap(8).rounded(12).bg(p.bubble).text_size(T.foot);
    if (this.moving) return bar.child(div().text_color(p.dim).child(`Continuing on ${label(this.moving)}\u2026`));
    // The helper moves a session by itself when its account runs out ("Switch when one runs out").
    if (u.moving) {
      return bar.child(div().text_color(p.dim).child(`${label(u.moving.from)} is out of usage. Continuing on ${label(u.moving.to)}\u2026`));
    }
    if (!mine) return null;
    const r = u.plan?.rate_limits;
    const full = [r?.five_hour, r?.seven_day].some((w) => (w?.used_percentage ?? 0) >= 99.5);
    const last = [...this.events].reverse().find((e) => e.k === "text" || e.k === "tool");
    const limited = full && last?.k === "text" && LIMIT_RE.test((last.text ?? "").trim());
    const other = u.active !== mine ? u.active : limited ? accounts.find((a) => a.name !== mine)?.name : null;
    if (!other) return null;
    const key = `${this.sid()}:${mine}:${other}`;
    if (this.noticeHidden === key) return null;
    return bar
      .child(div().text_color(p.dim).child(limited
        ? `${label(mine)} is out of usage for now.`
        : `This session runs on ${label(mine)}. New sessions start on ${label(u.active)}.`))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().id("cc-acct-go").px(12).py(5).rounded(8).bg(p.send).text_color(p.sendText).cursor_pointer()
          .hover((s) => s.opacity(0.85)).on_click((_e, cx) => this.moveTo(cx, other)).child(`Continue on ${label(other)}`))
        .child(this.textButton(p, "cc-acct-x", "Hide", (_e, cx) => { this.noticeHidden = key; cx.notify(); })));
  }

  // "Continue on": closes Claude in this tab and starts it again on account `name`, resuming this
  // session. Claude Code keeps a session with the account that started it, so on another account
  // it asks first and continues in a copy. Its questions show here as cards, for you to answer.
  moveTo(cx, name) {
    if (this.moving || this.usage?.moving || !this.term()) return;
    if (this.status() === "working") {
      notify({ title: "Claude is working", body: "Wait for it to finish, or stop it, then try again.", level: "error" });
      return;
    }
    this.moving = name;
    cx.notify();
    cx.spawn(async (cx) => {
      let err = null;
      try { err = await this.runMove(cx, name); } catch (e) { err = String(e?.message ?? e); }
      if (err) notify({ title: "Couldn't continue on the other account", body: err, level: "error" });
      this.moving = null;
      this.prompt = null;
      this.loadUsage(cx);
      cx.notify();
    });
  }

  async runMove(cx, name) {
    const term = this.term();
    const fg = async () => {
      try { return JSON.parse((await hc(["get", term, "--json"])).stdout || "{}").foreground ?? null; } catch { return null; }
    };
    const isShell = (f) => /^-?(zsh|bash|sh|fish|dash)$/.test(f?.name ?? "");
    if (!(await this.promptReady(cx))) return "Clear what is typed in the terminal, or close its menu, and try again.";
    const plan = JSON.parse((await exec(HELPER(), ["handoff", this.sid(), name], { timeout: 15000 })).stdout || "{}");
    if (!plan.command) return "The helper couldn't work out how to start it.";
    const claude = await fg();
    await hc(["keys", term, "/", "e", "x", "i", "t", "enter"]);
    let f = null;
    for (let i = 0; i < 40; i++) {
      await sleep(cx, 250);
      f = await fg();
      if (isShell(f) && f.pid !== claude?.pid) break;
    }
    if (!isShell(f)) return "Claude didn't close. Look in the terminal: it may be asking something.";
    hc(["send", term, plan.command]).catch(() => {}); // returns once a turn starts, and none will
    // Claude may ask to trust the folder, and whether to copy the session: shown here as cards.
    let started = false;
    for (let i = 0; i < 600; i++) {
      await sleep(cx, 500);
      const text = (await hc(["read", term])).stdout ?? "";
      const pr = menuOnScreen(text) ? readPrompt(text) : null;
      if (JSON.stringify(pr) !== JSON.stringify(this.prompt)) {
        if (pr && !this.prompt && this.atEnd()) this.follow(cx);
        this.prompt = pr;
        cx.notify();
      }
      if (i % 4 === 3) {
        const now = await fg();
        if (!isShell(now)) started = true;
        else if (started) return "Claude closed before continuing the session.";
      }
      if (started && !pr && promptVisible(text)) break;
    }
    if (plan.fork) this.switchTo(plan.id, cx);
    return null;
  }

  textButton(p, id, label, fn) {
    return div().id(id).px(10).py(5).rounded(8).text_size(T.foot).text_color(p.dim).cursor_pointer()
      .hover((s) => s.bg(p.hover).text_color(p.text)).on_click(fn).child(label);
  }

  composer(p, cx) {
    const notice = this.accountNotice(p);
    const st = this.status();
    const working = st === "working";
    const empty = !this.box.value().trim() && !this.files.length;
    const zoomed = this.myPane()?.zoomed;
    const iconButton = (id, icon, tip, fn) => div().id(id).size(36).flex_none().flex().items_center().justify_center()
      .rounded(10).text_color(p.dim).cursor_pointer()
      .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip(tip).on_click(fn).child(svg(icon).size(isz(16)));
    // As in the desktop app: nothing on the right while the box is empty and Claude is idle.
    const action = working && empty
      ? div().id("cc-stop").size(36).flex_none().rounded(18).flex().items_center().justify_center().bg(p.send).text_color(p.sendText)
        .cursor_pointer().tooltip("Stop").on_click((_e, cx) => this.stop(cx)).child(svg(OWN("stop")).size(isz(13)))
      : empty ? null
      : div().id("cc-send").size(36).flex_none().rounded(18).flex().items_center().justify_center()
        .bg(p.send).text_color(p.sendText).cursor_pointer()
        .tooltip("Send").on_click((_e, cx) => this.send(cx)).child(svg(OWN("arrow-up")).size(isz(15)));
    return h_flex().id("cc-composer").w_full().flex_none().justify_center().px(28).pt(6).pb(12)
      .on_key_down((e, cx) => this.composerKey(e, cx))
      .child(v_flex().w_full().max_w(COLUMN).gap(6)
        .when(Boolean(notice), (el) => el.child(notice))
        .when(this.sugg.length > 0, (el) => el.child(this.suggestions(p)))
        // One row, as in the desktop app: + on the left, the text, then the buttons. 56 px tall,
        // 17.5 px corners (its 14 px at 125%).
        .child(v_flex().id("cc-field").px(10).py(10).gap(8).rounded(17.5).bg(p.field).border(1).border_color(p.fieldLine)
          .when(this.files.length > 0, (el) => el.child(h_flex().px(4).flex_wrap().gap(6).children(this.files.map((f, i) =>
            this.fileChip(p, `cf-${i}`, f, p.bubble, (_e, cx) => { this.files.splice(i, 1); cx.notify(); })))))
          .child(h_flex().items_end().gap(6)
            .child(iconButton("cc-attach", ICON("plus"), "Attach files", (_e, cx) => this.attach(cx)))
            .child(div().flex_1().min_w(0).py(6).child(Textarea.new(this.box).w_full().bg(p.field).border(0).p(0).text_size(T.prose).text_color(p.text)))
            .child(iconButton("cc-term", ICON("terminal"), zoomed ? "Show the terminal beside the chat" : "Chat only", () => this.toggleTerminal()))
            .when(Boolean(action), (el) => el.child(action))))
        .child(this.footer(p, cx)));
  }

  // Matching commands and skills, above the reply box.
  suggestions(p) {
    return v_flex().id("cc-sugg").p(6).gap(1).rounded(14).bg(p.popover).border(1).border_color(p.fieldLine).shadow_lg()
      .children(this.sugg.map((c, i) => h_flex().id(`sg-${i}`).h(34).px(10).gap(12).rounded(8).items_center().cursor_pointer()
        .when(i === this.sugIdx, (el) => el.bg(p.bubble))
        .hover((s) => s.bg(p.bubble))
        .on_click((_e, cx) => this.complete(c.name, cx))
        .child(div().flex_none().text_size(T.body).text_color(p.text).child(c.name))
        .child(div().flex_1().min_w(0).truncate().text_size(T.foot).text_color(p.faint).child(c.desc ?? ""))));
  }

  // Under the reply box, as in the desktop app: model and effort, mode, and the context ring.
  footer(p, cx) {
    const s = this.usage?.session;
    const cur = this.current();
    const model = cur.model;
    const effort = EFFORT[cur.effort];
    const pct = s?.context_window?.used_percentage;
    return h_flex().relative().px(6).gap(14).items_center().justify_end().text_size(T.foot).text_color(p.dim)
      .when(Boolean(model), (el) => el.child(h_flex().id("cc-model").gap(5).px(6).py(2).rounded(6).items_center().cursor_pointer()
        .hover((s) => s.bg(p.hover)).tooltip("Model and effort for this session")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.menu = this.menu === "model" ? null : "model"; this.usageOpen = false; cx.notify(); })
        .child(div().text_color(p.text).child(model))
        .when(Boolean(effort), (el) => el.child(div().child(effort)))
        // As in the desktop app: "Opus 5.5  Max · Ultracode", the last in its own color.
        .when(Boolean(cur.ultracode), (el) => el.child(div().text_color(p.ultra).child("\u00b7 Ultracode")))))
      .when(Boolean(this.mode), (el) => el.child(div().id("cc-mode").px(6).py(2).rounded(6).cursor_pointer()
        .hover((s) => s.bg(p.hover).text_color(p.text)).tooltip("Change mode (Shift+Tab)")
        .on_click((_e, cx) => this.keys(cx, "shift+tab")).child(this.mode)))
      .child(div().id("cc-usage").p(4).rounded(6).cursor_pointer().hover((s) => s.bg(p.hover))
        .tooltip(pct != null ? `${pct}% of context used` : "Usage")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.usageOpen = !this.usageOpen; this.menu = null; if (this.usageOpen) this.loadUsage(cx); cx.notify(); })
        .child(this.ring(p, pct ?? 0, 15)))
      .when(this.usageOpen, (el) => el.child(this.usageCard(p)))
      .when(this.menu === "model", (el) => el.child(this.modelMenu(p)));
  }

  // A switch under the effort levels; what blocked it last time, when something did.
  ultracodeRow(p, cur, idle) {
    const on = cur.ultracode;
    // An old "needs Dynamic workflows" result stays in the transcript after the setting is turned on.
    const note = /dynamic workflows/i.test(this.ultracode?.note ?? "") && this.workflows ? null : this.ultracode?.note;
    const knob = div().size(14).rounded(7).bg(on ? p.bg : p.text);
    return v_flex().id("cc-ultracode").mx(4).mt(4).px(6).py(7).gap(4).rounded(8)
      .when(idle, (el) => el.cursor_pointer().hover((s) => s.bg(p.bubble)).on_click((_e, cx) => this.setUltracode(cx, !on)))
      .child(h_flex().gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(T.body).text_color(idle ? p.text : p.dim).child("Ultracode"))
          .child(div().text_size(T.foot).text_color(p.faint).child("Plans and runs agents in parallel")))
        .child(h_flex().w(30).h(18).flex_none().px(2).rounded(9).items_center()
          .bg(on ? p.text : p.seg).when(on, (el) => el.justify_end()).child(knob)))
      .when(Boolean(note) && !on, (el) => el.child(div().text_size(T.cap).text_color(p.warn)
        .child(/dynamic workflows/i.test(note ?? "") ? "Needs Dynamic workflows. Turn it on in the terminal with /config." : note)));
  }

  // The model menu: the /model choices with a check on the current one, and the effort levels.
  modelMenu(p) {
    const cur = this.current();
    const st = this.status();
    const idle = st !== "working" && st !== "blocked" && !this.changing;
    const item = (m, i) => h_flex().id(`mm-${i}`).px(10).py(7).gap(10).rounded(8).items_center()
      .when(idle, (el) => el.cursor_pointer().hover((s) => s.bg(p.bubble)).on_click((_e, cx) => this.chooseModel(cx, m.name)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(T.body).text_color(idle ? p.text : p.dim).child(m.name))
        .child(div().text_size(T.foot).text_color(p.faint).truncate().child(m.note)))
      .child(div().w(16).flex_none().when(cur.model === m.name, (el) => el.child(svg(ICON("check")).size(isz(15)).text_color(p.text))));
    const levels = h_flex().p(3).gap(2).rounded(8).bg(p.bubble).children(EFFORTS.map((lv) => div().id(`me-${lv}`).flex_1().py(4).rounded(6)
      .flex().justify_center().text_size(T.foot)
      .text_color(lv === cur.effort && !cur.ultracode ? p.text : p.dim)
      .when(lv === cur.effort && !cur.ultracode, (el) => el.bg(p.seg))
      .when(idle && (lv !== cur.effort || cur.ultracode), (el) => el.cursor_pointer().hover((s) => s.text_color(p.text)).on_click((_e, cx) => this.chooseEffort(cx, lv)))
      .child(EFFORT[lv])));
    return v_flex().id("cc-model-menu").absolute().right(0).bottom(30).w(300).p(6).gap(1)
      .rounded(14).bg(p.popover).border(1).border_color(p.fieldLine).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.menu = null; cx.notify(); })
      .children(MODELS.map(item))
      .child(div().h(1).mx(4).my(4).bg(p.line))
      .child(v_flex().px(10).py(4).gap(8).child(div().text_size(T.cap).text_color(p.faint).child("Effort")).child(levels))
      .child(this.ultracodeRow(p, cur, idle))
      .child(div().px(10).pt(8).pb(4).text_size(T.cap).text_color(p.faint)
        .child(this.changing ? "Changing…" : idle ? "Applies to this session only. New sessions keep your default." : "You can change these when Claude finishes."));
  }

  // A ring filled clockwise from the top, like the desktop app's context indicator.
  ring(p, pct, size) {
    const r = size / 2 - 1.5, c = size / 2, w = 2;
    const circle = PathBuilder.stroke(w).move_to(c, c - r).arc_to(r, r, 0, false, true, c, c + r).arc_to(r, r, 0, false, true, c, c - r).build();
    const f = Math.max(0, Math.min(1, pct / 100));
    const a = f * 2 * Math.PI;
    const arc = f >= 0.999 ? circle : PathBuilder.stroke(w).move_to(c, c - r)
      .arc_to(r, r, 0, f > 0.5, true, c + r * Math.sin(a), c - r * Math.cos(a)).build();
    const fill = pct >= 90 ? p.low : pct >= 70 ? p.warn : p.text;
    return div().relative().size(size).flex_none()
      .child(window.paint_path(circle, p.ringTrack).absolute().inset_0())
      .when(f > 0.005, (el) => el.child(window.paint_path(arc, fill).absolute().inset_0()));
  }

  bar(p, pct) {
    const f = Math.max(0, Math.min(1, (pct ?? 0) / 100));
    const fill = pct >= 90 ? p.low : pct >= 70 ? p.warn : p.text;
    return div().w_full().h(6).rounded(3).bg(p.ringTrack).child(div().h_full().rounded(3).bg(fill).w(`${Math.round(f * 100)}%`));
  }

  // The usage card that opens from the ring: context, plan limits, this session's totals.
  usageCard(p) {
    const s = this.usage?.session;
    const limits = this.usage?.plan?.rate_limits;
    const ctx = s?.context_window;
    const head = (label, value) => h_flex().justify_between().text_size(T.code)
      .child(div().text_color(p.text).child(label))
      .child(div().text_color(p.dim).child(value));
    const note = (text) => div().text_size(T.foot).text_color(p.faint).child(text);
    const section = (title) => div().pt(4).text_size(T.cap).text_color(p.faint).child(title);
    const blocks = [];
    blocks.push(section("Context"));
    if (ctx?.used_percentage != null) {
      const u = ctx.current_usage ?? {};
      const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      blocks.push(head("This conversation", `${ctx.used_percentage}%`), this.bar(p, ctx.used_percentage),
        note(`${tokens(used)} of ${tokens(ctx.context_window_size)} tokens. Claude summarizes older messages near the limit.`));
    } else blocks.push(note("Shows after Claude's next reply in this tab."));
    const who = this.usage?.account_label;
    blocks.push(section(who ? `Plan usage \u00b7 ${who}` : "Plan usage"));
    const win = (key, label) => {
      const w = limits?.[key];
      if (!w) { if (limits) blocks.push(head(label, "\u2014"), note("Shows after Claude's next reply.")); return; }
      const stale = w.resets_at * 1000 <= Date.now();
      blocks.push(head(label, `${stale ? 0 : Math.round(w.used_percentage)}%`), this.bar(p, stale ? 0 : w.used_percentage),
        note(stale ? "A new window starts with your next message" : resets(w.resets_at)));
    };
    win("five_hour", "Current session");
    win("seven_day", "Weekly");
    if (!limits) blocks.push(note("Shows after Claude replies in any terminal session."));
    if (s?.cost) {
      blocks.push(section("This session"));
      blocks.push(head("Cost at API rates", `$${(s.cost.total_cost_usd ?? 0).toFixed(2)}`));
      blocks.push(head("Lines changed", `+${s.cost.total_lines_added ?? 0} \u2212${s.cost.total_lines_removed ?? 0}`));
    }
    return v_flex().id("cc-usage-card").absolute().right(0).bottom(30).w(300).p(16).gap(8)
      .rounded(14).bg(p.popover).border(1).border_color(p.fieldLine).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.usageOpen = false; cx.notify(); })
      .children(blocks);
  }

  render(cx) {
    const p = pal();
    const root = v_flex().size_full().min_h(0).bg(p.bg).font_family(uiFont()).text_color(p.text)
      .on_drop((e, cx) => this.dropFiles(e.paths ?? [], cx)); // anywhere in the chat, as in the desktop app
    if (!this.sid()) {
      return root.items_center().justify_center().child(div().text_size(T.body).text_color(p.dim).child("No session to show."));
    }
    const rows = [];
    const turns = this.turns();
    const st = this.status();
    const from = Math.max(0, turns.length - this.turnsShown);
    if (from > 0) {
      rows.push(this.row(h_flex().justify_center().pt(20).child(
        this.textButton(p, "cc-earlier", `Show earlier messages (${from})`, (_e, cx) => { this.turnsShown += TURNS_SHOWN; cx.notify(); }))));
    }
    if (!this.loaded) rows.push(this.row(div().pt(40).text_size(T.body).text_color(p.dim).child("Loading the conversation…")));
    else if (!turns.length && st !== "blocked" && st !== "working" && !this.pending.length) {
      rows.push(this.row(div().pt(40).text_size(T.body).text_color(p.dim).child(this.error ?? "The conversation starts with your first message.")));
    }
    turns.slice(from).forEach((t, i) => {
      const last = from + i === turns.length - 1;
      const live = last && (st === "working" || st === "blocked");
      rows.push(this.row(this.turn(p, t, live, last && !this.pending.length)));
    });
    this.pending.forEach((pd, i) => rows.push(this.row(this.bubble(p, `pending-${i}`, { k: "user", text: pd.text, files: pd.files }, true))));
    const tasks = this.loaded ? this.taskCard(p) : null;
    if (tasks) rows.push(this.row(tasks));
    if (st === "working") {
      // "Thinking 4h 49m 19s ›" as in the desktop app; the chevron shows the step it is on.
      const a = this.activity;
      const start = this.turnStart();
      const step = a ? [a.doing ?? a.verb, a.detail].filter(Boolean).join(" · ") : null;
      rows.push(this.row(v_flex().pt(16).gap(4)
        .child(h_flex().id("cc-working").gap(8).items_center().text_size(T.prose).text_color(p.dim).cursor_pointer()
          .hover((s) => s.text_color(p.text))
          .on_click((_e, cx) => { this.activityOpen = !this.activityOpen; cx.notify(); })
          .child(svg(OWN("thinking")).size(isz(16)).flex_none().text_color(p.accent).spin(1400))
          .child(div().child("Thinking"))
          .when(start != null, (el) => el.child(div().text_color(p.faint).child(elapsed(Date.now() - start))))
          .child(svg(ICON(this.activityOpen ? "chevron-down" : "chevron-right")).size(isz(13)).flex_none().text_color(p.faint)))
        .when(this.activityOpen && Boolean(step), (el) => el.child(div().pl(24).text_size(T.code).text_color(p.faint).child(step)))));
    } else if (st === "blocked" || (this.moving && this.prompt)) rows.push(this.row(this.ask(p)));
    rows.push(div().h(24).flex_none());
    if (this.toEnd) {
      this.toEnd = false;
      this.scroll.scroll_to_item(rows.length - 1);
    }
    return root
      .child(v_flex().id("cc-scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(rows))
      .child(this.composer(p, cx));
  }
}
