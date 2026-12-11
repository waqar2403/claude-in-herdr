// Claude settings, as a window over Herdr: the settings Claude Code keeps in
// ~/.claude/settings.json (shared by every account), permission rules, environment variables,
// and the MCP servers and plugins of the account in use. Every change goes through
// `herdr-claude config`, which writes the file in place or asks Claude Code itself.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, home, props, closeOverlay, notify, run, theme } from "herdr";
import { T, icon, isz } from "./look.js";

const HELPER = () => `${home()}/.local/bin/herdr-claude`;
const ICON = (name) => icon(name, `mods/workspace-chrome/${name}.svg`);

const PAGES = [
  ["general", "General", "settings"],
  ["permissions", "Permissions", "check"],
  ["environment", "Environment", "terminal"],
  ["mcp", "MCP servers", "server"],
  ["plugins", "Plugins", "layers"],
];

const MODELS = [["Default", null], ["Opus", "opus"], ["Sonnet", "sonnet"], ["Haiku", "haiku"], ["Fable", "fable"]];
const EFFORTS = [["Default", null], ["Low", "low"], ["Medium", "medium"], ["High", "high"], ["Extra high", "xhigh"], ["Max", "max"]];
const MODES = [["Ask first", "default"], ["Accept edits", "acceptEdits"], ["Auto", "auto"], ["Plan", "plan"], ["Don't ask", "dontAsk"]];
const THEMES = [["Auto", "auto"], ["Dark", "dark"], ["Light", "light"], ["Dark, colorblind", "dark-daltonized"], ["Light, colorblind", "light-daltonized"], ["Dark, ANSI", "dark-ansi"], ["Light, ANSI", "light-ansi"]];
const RULE_KINDS = [["Allow", "allow"], ["Ask", "ask"], ["Deny", "deny"]];

export function initSettings(view) {
  const s = (view.cfg = { page: props()?.page ?? "general", data: null, plugins: null, busy: false, ruleKind: "allow" });
  const input = (placeholder, submit) => {
    const st = InputState.new({ placeholder });
    st.on("submit", (_e, cx) => submit(cx));
    return st;
  };
  s.days = input("30", (cx) => saveNumber(view, cx));
  s.language = input("Same as your messages", (cx) => saveText(view, cx, "language", s.language));
  s.rule = input("For example Bash(npm test) or WebFetch(domain:github.com)", (cx) => addRule(view, cx));
  s.envName = input("NAME", (cx) => s.envValue.focus());
  s.envValue = input("value", (cx) => addEnv(view, cx));
  s.mcpName = input("name", (cx) => s.mcpTarget.focus());
  s.mcpTarget = input("https://… or a command, e.g. npx -y @scope/server", (cx) => addMcp(view, cx));
}

function load(view, cx) {
  const s = view.cfg;
  cx.spawn(async (cx) => {
    const r = await exec(HELPER(), ["config", "get"], { timeout: 20000 });
    try {
      s.data = JSON.parse(r.stdout);
      s.days.set_value(String(s.data.settings.cleanupPeriodDays ?? ""));
      s.language.set_value(s.data.settings.language ?? "");
    } catch { s.error = (r.stderr || r.stdout || "Couldn't read the settings").trim(); }
    cx.notify();
  });
}

function loadPlugins(view, cx) {
  const s = view.cfg;
  s.plugins = "loading";
  cx.spawn(async (cx) => {
    const r = await exec(HELPER(), ["config", "plugins"], { timeout: 60000 });
    try { s.plugins = JSON.parse(r.stdout); } catch { s.plugins = { error: (r.stderr || r.stdout).trim() }; }
    cx.notify();
  });
}

// Runs one `herdr-claude config` change, then reads everything again.
function change(view, cx, args, after) {
  const s = view.cfg;
  s.busy = true;
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await exec(HELPER(), ["config", ...args], { timeout: 90000 });
    s.busy = false;
    if (r.code !== 0) notify({ title: "Couldn't save that", body: (r.stderr || r.stdout).trim().slice(0, 300), level: "error" });
    else after?.();
    load(view, cx);
  });
}

const set = (view, cx, key, value) => change(view, cx, ["set", key, JSON.stringify(value)]);

function saveNumber(view, cx) {
  const t = view.cfg.days.value().trim();
  if (t && !/^\d+$/.test(t)) { notify({ title: "Use a whole number of days", level: "error" }); return; }
  set(view, cx, "cleanupPeriodDays", t ? Math.max(1, Number(t)) : null);
}
function saveText(view, cx, key, st) {
  const t = st.value().trim();
  set(view, cx, key, t || null);
}
function addRule(view, cx) {
  const s = view.cfg;
  const rule = s.rule.value().trim();
  if (!rule) return;
  change(view, cx, ["rule", "add", s.ruleKind, rule], () => s.rule.set_value(""));
}
function addEnv(view, cx) {
  const s = view.cfg;
  const name = s.envName.value().trim();
  if (!name) { s.envName.focus(); return; }
  change(view, cx, ["env", "set", name, s.envValue.value()], () => { s.envName.set_value(""); s.envValue.set_value(""); });
}
function addMcp(view, cx) {
  const s = view.cfg;
  const name = s.mcpName.value().trim(), target = s.mcpTarget.value().trim();
  if (!name) { s.mcpName.focus(); return; }
  if (!target) { s.mcpTarget.focus(); return; }
  change(view, cx, ["mcp", "add", name, target], () => { s.mcpName.set_value(""); s.mcpTarget.set_value(""); });
}

// ---- drawing ----------------------------------------------------------------------------------

export function renderSettings(view, p, font, cx) {
  const s = view.cfg;
  if (!s.data && !s.loading) { s.loading = true; load(view, cx); if (s.page === "plugins") loadPlugins(view, cx); }
  const nav = (id, label, icon) => h_flex().id(`set-nav-${id}`).h(34).px(10).gap(10).rounded(8).items_center().cursor_pointer()
    .text_size(T.body).text_color(s.page === id ? p.text : p.dim)
    .when(s.page === id, (el) => el.bg(p.selected)).hover((st) => st.bg(p.hover).text_color(p.text))
    .on_click((_e, cx) => { s.page = id; if (id === "plugins" && !s.plugins) loadPlugins(view, cx); cx.notify(); })
    .child(svg(ICON(icon)).size(isz(15)).flex_none())
    .child(label);
  const side = v_flex().w(200).flex_none().h_full().p(12).gap(2).border_r(1).border_color(p.line)
    .child(div().px(10).pt(6).pb(12).text_size(T.body).font_semibold().text_color(p.text).child("Claude settings"))
    .children(PAGES.map(([id, label, icon]) => nav(id, label, icon)))
    .child(div().flex_1())
    .child(h_flex().id("set-config").h(34).px(10).gap(10).rounded(8).items_center().cursor_pointer()
      .text_size(T.foot).text_color(p.dim).hover((st) => st.bg(p.hover).text_color(p.text))
      .on_click(() => { run("claude-sessions.open-config"); closeOverlay(props().overlay); })
      .child(svg(ICON("terminal")).size(isz(15)).flex_none())
      .child("More in /config"));
  let body;
  if (!s.data) body = note(p, s.error ?? "Loading…");
  else body = {
    general: () => general(view, p),
    permissions: () => permissions(view, p),
    environment: () => environment(view, p),
    mcp: () => mcp(view, p),
    plugins: () => plugins(view, p),
  }[s.page]();
  const title = PAGES.find((x) => x[0] === s.page)[1];
  const main = v_flex().flex_1().min_w(0).h_full()
    .child(h_flex().h(56).flex_none().px(24).items_center().justify_between().border_b(1).border_color(p.line)
      .child(div().text_size(T.prose).font_semibold().text_color(p.text).child(title))
      .child(h_flex().gap(12).items_center()
        .when(s.busy, (el) => el.child(svg(ICON("spinner")).size(isz(15)).text_color(p.dim).spin(900)))
        .child(h_flex().id("set-close").size(28).rounded(7).items_center().justify_center().cursor_pointer()
          .hover((st) => st.bg(p.hover)).on_click(() => closeOverlay(props().overlay))
          .child(svg(ICON("x")).size(isz(15)).text_color(p.dim)))))
    .child(v_flex().id("set-body").flex_1().min_h(0).px(24).py(16).gap(4).overflow_y_scrollbar().child(body));
  return h_flex().id("claude-settings").size_full().bg(p.popover).font_family(font).text_color(p.text)
    .child(side).child(main);
}

const note = (p, text) => div().text_size(T.foot).text_color(p.faint).child(text);
const heading = (p, text) => div().pt(16).pb(4).text_size(T.cap).font_medium().text_color(p.faint).child(text);

function row(p, id, label, desc, control) {
  return h_flex().id(id).min_h(56).py(10).gap(24).items_center().border_b(1).border_color(p.line)
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(T.body).text_color(p.text).child(label))
      .when(Boolean(desc), (el) => el.child(div().text_size(T.foot).text_color(p.faint).child(desc))))
    .child(control);
}

function toggle(p, id, on, fn) {
  return h_flex().id(id).w(32).h(18).flex_none().px(2).rounded(9).items_center().cursor_pointer()
    .bg(on ? p.text : p.track).when(on, (el) => el.justify_end())
    .on_click(fn)
    .child(div().size(14).rounded(7).bg(on ? p.popover : p.text));
}

// One choice from a few, as a row of buttons; wraps when long.
function choice(p, id, options, value, fn) {
  return h_flex().flex_wrap().justify_end().gap(4).max_w(380).children(options.map(([label, v], i) => {
    const on = (value ?? null) === v;
    return h_flex().id(`${id}-${i}`).h(28).px(10).rounded(7).items_center().cursor_pointer().text_size(T.foot)
      .border(1).border_color(on ? p.text : p.line).text_color(on ? p.text : p.dim)
      .when(on, (el) => el.bg(p.selected)).hover((st) => st.text_color(p.text))
      .on_click((_e, cx) => { if (!on) fn(cx, v); })
      .child(label);
  }));
}

function field(p, st, width) {
  return Input.new(st).w(width).h(32).px(10).rounded(8).border_1().border_color(p.line).bg(p.bg).text_size(T.foot).text_color(p.text);
}

function button(p, id, label, fn, primary) {
  return h_flex().id(id).h(32).px(14).flex_none().rounded(8).items_center().cursor_pointer().text_size(T.foot).font_medium()
    .bg(primary ? p.text : p.hover).text_color(primary ? p.popover : p.text)
    .hover((st) => st.opacity(0.88)).on_click(fn).child(label);
}

function removable(p, id, title, sub, fn) {
  return h_flex().id(id).min_h(44).py(6).gap(12).items_center().border_b(1).border_color(p.line)
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(T.body).text_color(p.text).child(title))
      .when(Boolean(sub), (el) => el.child(div().truncate().text_size(T.cap).text_color(p.faint).child(sub))))
    .child(h_flex().id(`${id}-x`).size(26).flex_none().rounded(6).items_center().justify_center().cursor_pointer()
      .hover((st) => st.bg(p.hover)).on_click(fn).tooltip("Remove")
      .child(svg(ICON("x")).size(isz(13)).text_color(p.dim)));
}

function general(view, p) {
  const s = view.cfg, v = s.data.settings;
  return v_flex()
    .child(note(p, "Shared by all your accounts. Open sessions pick up changes as they happen."))
    .child(heading(p, "Model"))
    .child(row(p, "g-model", "Default model", "New sessions start on it. /model changes one session.",
      choice(p, "g-model-c", MODELS, v.model, (cx, x) => set(view, cx, "model", x))))
    .child(row(p, "g-effort", "Default effort", "How long Claude thinks before it answers.",
      choice(p, "g-effort-c", EFFORTS, v.effortLevel, (cx, x) => set(view, cx, "effortLevel", x))))
    .child(row(p, "g-think", "Extended thinking", "Thinking on by default, where the model allows it.",
      toggle(p, "g-think-t", v.alwaysThinkingEnabled !== false, (_e, cx) => set(view, cx, "alwaysThinkingEnabled", v.alwaysThinkingEnabled === false ? null : false))))
    .child(row(p, "g-style", "Output style", "How Claude writes its answers.",
      choice(p, "g-style-c", s.data.outputStyles.map((n) => [n === "default" ? "Default" : n, n === "default" ? null : n]), v.outputStyle, (cx, x) => set(view, cx, "outputStyle", x))))
    .child(heading(p, "Permissions"))
    .child(row(p, "g-mode", "Default permission mode", "What Claude may do without asking. Shift+Tab changes it in a session.",
      choice(p, "g-mode-c", MODES, v["permissions.defaultMode"] ?? "default", (cx, x) => set(view, cx, "permissions.defaultMode", x === "default" ? null : x))))
    .child(heading(p, "Git"))
    .child(row(p, "g-coauthor", "Credit Claude in commits", "Adds a Co-Authored-By line to commits Claude makes.",
      toggle(p, "g-coauthor-t", s.data.coauthor, (_e, cx) => set(view, cx, "attribution.commit", s.data.coauthor ? "" : null))))
    .child(heading(p, "Terminal"))
    .child(row(p, "g-theme", "Theme", "Colors of Claude in the terminal. Claude reads it when a session starts: use /theme to change an open one.",
      choice(p, "g-theme-c", THEMES, v.theme ?? "dark", (cx, x) => set(view, cx, "theme", x))))
    .child(row(p, "g-tips", "Show tips", "Tips while Claude works.",
      toggle(p, "g-tips-t", v.spinnerTipsEnabled !== false, (_e, cx) => set(view, cx, "spinnerTipsEnabled", v.spinnerTipsEnabled === false ? null : false))))
    .child(row(p, "g-verbose", "Verbose output", "Full tool output in the terminal.",
      toggle(p, "g-verbose-t", v.verbose === true, (_e, cx) => set(view, cx, "verbose", v.verbose === true ? null : true))))
    .child(heading(p, "Files and history"))
    .child(row(p, "g-gitignore", "Respect .gitignore", "Ignored files stay out of the @ file picker.",
      toggle(p, "g-gitignore-t", v.respectGitignore !== false, (_e, cx) => set(view, cx, "respectGitignore", v.respectGitignore === false ? null : false))))
    .child(row(p, "g-days", "Keep conversations for", "Days before old transcripts on this Mac are deleted. Enter to save.",
      h_flex().gap(8).items_center().child(field(p, s.days, 72)).child(div().text_size(T.foot).text_color(p.dim).child("days"))))
    .child(row(p, "g-lang", "Language", "The language Claude answers in. Enter to save.", field(p, s.language, 200)));
}

function permissions(view, p) {
  const s = view.cfg, rules = s.data.rules;
  const groups = [["allow", "Allowed without asking"], ["ask", "Always ask"], ["deny", "Never allowed"]];
  return v_flex()
    .child(note(p, "Rules for every project and account. Deny wins over ask, ask over allow."))
    .child(heading(p, "Add a rule"))
    .child(h_flex().gap(8).items_center().pb(8)
      .child(choice(p, "r-kind", RULE_KINDS, s.ruleKind, (cx, x) => { s.ruleKind = x; cx.notify(); }))
      .child(div().flex_1().min_w(0).child(field(p, s.rule, "100%")))
      .child(button(p, "r-add", "Add", (_e, cx) => addRule(view, cx), true)))
    .children(groups.map(([k, label]) => v_flex()
      .child(heading(p, `${label} (${rules[k].length})`))
      .when(!rules[k].length, (el) => el.child(note(p, "None")))
      .children(rules[k].map((r, i) => removable(p, `r-${k}-${i}`, r, null, (_e, cx) => change(view, cx, ["rule", "remove", k, r]))))));
}

function environment(view, p) {
  const s = view.cfg, env = s.data.env;
  return v_flex()
    .child(note(p, "Set for Claude and the commands it runs, in every session and account. Values of names with KEY, TOKEN or SECRET stay hidden."))
    .child(heading(p, "Add a variable"))
    .child(h_flex().gap(8).items_center().pb(8)
      .child(field(p, s.envName, 180))
      .child(div().flex_1().min_w(0).child(field(p, s.envValue, "100%")))
      .child(button(p, "e-add", "Add", (_e, cx) => addEnv(view, cx), true)))
    .child(heading(p, `Variables (${env.length})`))
    .when(!env.length, (el) => el.child(note(p, "None")))
    .children(env.map((e, i) => removable(p, `e-${i}`, e.name, e.value || "(empty)", (_e, cx) => change(view, cx, ["env", "remove", e.name]))));
}

function mcp(view, p) {
  const s = view.cfg, list = s.data.mcp;
  return v_flex()
    .child(note(p, `For ${s.data.account.label}: each account has its own MCP servers. Sessions connect when they start.`))
    .child(heading(p, "Add a server"))
    .child(h_flex().gap(8).items_center().pb(8)
      .child(field(p, s.mcpName, 150))
      .child(div().flex_1().min_w(0).child(field(p, s.mcpTarget, "100%")))
      .child(button(p, "m-add", "Add", (_e, cx) => addMcp(view, cx), true)))
    .child(note(p, "A server that needs sign-in or keys: add it here, then run /mcp in a session to sign in."))
    .child(heading(p, `Servers (${list.length})`))
    .when(!list.length, (el) => el.child(note(p, "None yet. Servers added by plugins or a project's .mcp.json aren't listed here.")))
    .children(list.map((m, i) => removable(p, `m-${i}`, m.name, `${m.type} · ${m.target}`, (_e, cx) => change(view, cx, ["mcp", "remove", m.name]))));
}

function plugins(view, p) {
  const s = view.cfg, list = s.plugins;
  if (!list || list === "loading") return note(p, "Loading plugins…");
  if (list.error) return note(p, list.error);
  return v_flex()
    .child(note(p, "Turning a plugin on or off applies to all your accounts. Sessions pick it up when they start."))
    .child(heading(p, `Installed (${list.length})`))
    .children(list.map((x, i) => row(p, `pl-${i}`, x.displayName || x.id, x.summary || x.id,
      toggle(p, `pl-${i}-t`, x.enabled, (_e, cx) => change(view, cx, ["plugin", x.enabled ? "disable" : "enable", x.id], () => { s.plugins = null; loadPlugins(view, cx); })))));
}
