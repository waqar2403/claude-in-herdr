#!/bin/sh
# Installs claude-in-herdr: the helper, two mods, the "claude" layout, and the
# Claude Code status line and usage limit hook. Run it again to update.
# `./install.sh --uninstall` removes it.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
bin="$HOME/.local/bin"
app="$HOME/.config/herdr-app"
settings="$HOME/.claude/settings.json"
backup="$app/data/claude-in-herdr-backup-$(date +%Y%m%d-%H%M%S)"
mods="claude-sessions claude-chat"

herdr=$([ -x "$bin/herdr-app" ] && echo "$bin/herdr-app" || command -v herdr-app || true)

# Adds our status line and our hook to Claude Code's settings, or removes them. Never replaces
# someone else's status line.
claude_settings() {
  python3 - "$settings" "$bin/herdr-claude" "$1" <<'EOF'
import json, os, shutil, sys
path, helper, mode = sys.argv[1:]
line, hook = f"{helper} statusline", f"{helper} limit-hit"
try:
    s = json.load(open(path))
except FileNotFoundError:
    s = {}
before = json.dumps(s, sort_keys=True)
cur = (s.get("statusLine") or {}).get("command")
# StopFailure, for rate limits: with "Switch when one runs out" on, a session whose account
# runs out continues on another one.
groups = (s.get("hooks") or {}).get("StopFailure") or []
ours = [g for g in groups if any(h.get("command") == hook for h in g.get("hooks") or [])]
if mode == "remove":
    if cur == line:
        del s["statusLine"]
        print("  removed the status line from ~/.claude/settings.json")
    if ours:
        rest = [g for g in groups if g not in ours]
        if rest:
            s["hooks"]["StopFailure"] = rest
        else:
            del s["hooks"]["StopFailure"]
            if not s["hooks"]:
                del s["hooks"]
        print("  removed the usage limit hook from ~/.claude/settings.json")
else:
    if cur and cur != line:
        print(f"  kept your status line ({cur}).\n  Usage in the chat needs: {line}")
    elif not cur:
        s["statusLine"] = {"type": "command", "command": line, "refreshInterval": 30}
        print("  added a status line to ~/.claude/settings.json (it records usage for the chat)")
    if not ours:
        s.setdefault("hooks", {}).setdefault("StopFailure", []).append(
            {"matcher": "rate_limit", "hooks": [{"type": "command", "command": hook, "timeout": 10}]})
        print("  added a hook to ~/.claude/settings.json (it moves a session when its account runs out,"
              " if you turn that on)")
if json.dumps(s, sort_keys=True) == before:
    sys.exit()
if os.path.exists(path):
    shutil.copy(path, path + ".bak-claude-in-herdr")
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path, "w") as f:
    json.dump(s, f, indent=2)
    f.write("\n")
EOF
}

if [ "${1:-}" = "--uninstall" ]; then
  [ -n "$herdr" ] && "$herdr" do layout.switch '{"name":"main"}' >/dev/null 2>&1 || true
  rm -f "$bin/herdr-claude" "${app:?}/layouts/claude.json" "${app:?}"/fonts/AnthropicInterface-*.ttf
  rm -rf "${app:?}/claude-icons" "$HOME/.claude/herdr-look"
  for m in $mods; do rm -rf "${app:?}/mods/$m"; done
  claude_settings remove
  echo "Removed. Your sessions and transcripts were not touched."
  exit 0
fi

[ "$(uname)" = Darwin ] || { echo "claude-in-herdr runs on macOS for now."; exit 1; }
command -v python3 >/dev/null || { echo "Needs python3."; exit 1; }
command -v claude >/dev/null || { echo "Needs Claude Code: https://claude.com/claude-code"; exit 1; }
[ -n "$herdr" ] || { echo "Needs Herdr: https://herdr.dev"; exit 1; }

echo "Installing claude-in-herdr"
mkdir -p "$bin" "$app/mods" "$app/layouts"
ln -sf "$here/bin/herdr-claude" "$bin/herdr-claude"
echo "  linked ~/.local/bin/herdr-claude"

# Earlier copies are kept aside, outside mods/, so Herdr doesn't load them twice.
for m in $mods; do
  if [ -e "$app/mods/$m" ]; then mkdir -p "$backup"; mv "$app/mods/$m" "$backup/"; fi
  cp -R "$here/mods/$m" "$app/mods/$m"
done
if [ -e "$app/layouts/claude.json" ]; then mkdir -p "$backup"; mv "$app/layouts/claude.json" "$backup/"; fi
cp "$here/layouts/claude.json" "$app/layouts/claude.json"
echo "  copied the mods and the layout"
[ -d "$backup" ] && echo "  earlier copies are in $backup"

claude_settings add

# The desktop app's font and icons, built from the Claude app on this computer (nothing of
# Anthropic's ships in this repo). Without the app the views use the system font.
if [ -d /Applications/Claude.app ] || [ -d "$HOME/Applications/Claude.app" ]; then
  "$bin/herdr-claude" look | sed 's/^/  /' || echo "  couldn't build the desktop font and icons: run herdr-claude look to retry"
fi

if "$herdr" do layout.switch '{"name":"claude"}' >/dev/null 2>&1; then
  echo "Done. Herdr now shows the claude layout."
else
  echo "Done. Open Herdr and run: herdr-app do layout.switch '{\"name\":\"claude\"}'"
fi
echo "Optional: herdr-claude setup   (opens your recent sessions as tabs, one space per folder)"
