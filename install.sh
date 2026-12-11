#!/bin/sh
# Installs claude-in-herdr: the helper, two mods, the "claude" layout and the
# Claude Code status line. Run it again to update. `./install.sh --uninstall` removes it.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
bin="$HOME/.local/bin"
app="$HOME/.config/herdr-app"
settings="$HOME/.claude/settings.json"
backup="$app/data/claude-in-herdr-backup-$(date +%Y%m%d-%H%M%S)"
mods="claude-sessions claude-chat"

herdr=$([ -x "$bin/herdr-app" ] && echo "$bin/herdr-app" || command -v herdr-app || true)

# Adds our status line to Claude Code's settings, or removes it. Never replaces someone else's.
statusline() {
  python3 - "$settings" "$bin/herdr-claude statusline" "$1" <<'EOF'
import json, os, shutil, sys
path, cmd, mode = sys.argv[1:]
try:
    s = json.load(open(path))
except FileNotFoundError:
    s = {}
cur = (s.get("statusLine") or {}).get("command")
if mode == "remove":
    if cur != cmd:
        sys.exit()
    del s["statusLine"]
    print("  removed the status line from ~/.claude/settings.json")
elif cur == cmd:
    sys.exit()
elif cur:
    print(f"  kept your status line ({cur}).\n  Usage in the chat needs: {cmd}")
    sys.exit()
else:
    s["statusLine"] = {"type": "command", "command": cmd, "refreshInterval": 30}
    print("  added a status line to ~/.claude/settings.json (it records usage for the chat)")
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
  statusline remove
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

statusline add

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
