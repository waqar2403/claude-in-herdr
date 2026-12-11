# claude-in-herdr

The Claude Code desktop app experience in the terminal: a layout and two mods for [Herdr](https://herdr.dev) that run the `claude` CLI.

![Sessions sidebar and chat view](preview.png)

## Features

- **Sessions sidebar**: sessions grouped by folder, collapsible, with search, pin, rename and archive. Sessions from the desktop app show up too.
- **Chat view**: messages, tool steps, the task list and a live "Thinking" line next to the terminal.
- **Composer**: slash command suggestions, file and image attachments, drag and drop, stop.
- **Model menu**: model, effort and Ultracode, for the current session only.
- **Usage**: context ring and plan limits.
- **Claude settings**: default model, effort, permission mode, output style, permission rules, environment variables, MCP servers and plugins, from the account menu.
- **Accounts**: switch between Claude accounts (work and personal) from the sidebar. Every account sees the same sessions, and an open session can continue on another account.
- **Stays in sync**: follows `/clear` and `/resume`, and reopens your tabs after a restart.

## Setup

Needs macOS, [Herdr](https://herdr.dev), [Claude Code](https://claude.com/claude-code) and Python 3.

```bash
git clone https://github.com/waqar2403/claude-in-herdr
cd claude-in-herdr && ./install.sh
```

Optional: `herdr-claude setup` opens your recent sessions as tabs.

Each extra account keeps its own login, plugins and MCP servers in `~/.claude-accounts`. Remove one with `herdr-claude account remove <name>`.

The installer adds a status line to `~/.claude/settings.json` (skipped if you have one). Remove everything with `./install.sh --uninstall`.

Tested with Herdr 0.1.18 and Claude Code 2.1.345.
