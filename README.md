# claude-in-herdr

The Claude Code desktop app experience in the terminal: a layout and two mods for [Herdr](https://herdr.dev) that run the `claude` CLI.

![Sessions sidebar with the account menu, and the chat view](preview.png)

## Features

- **Desktop look**: the Claude desktop app's font (Anthropic Interface), icons, colours and text sizes, measured from the app. `herdr-claude look` builds the font and icons from the Claude app on your computer; nothing of Anthropic's is in this repo.
- **Sessions sidebar**: sessions grouped by folder, collapsible, with search, pin, rename and archive. Sessions from the desktop app show up too.
- **Chat view**: messages, tool steps, the task list and a live "Thinking" line next to the terminal.
- **Edit and revert**: under any message you sent, edit it (the chat goes back to before it) or revert the chat and Claude's file edits to that point. Both use Claude's own `/rewind`.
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

The installer adds a status line to `~/.claude/settings.json` (skipped if you have one). Remove everything with `./install.sh --uninstall`.

## Multiple accounts

The desktop app loses your chats when you switch accounts. Here every account sees the same sessions.

1. Click your name at the bottom of the sidebar, then **Add another account**, and sign in with `/login` in the tab that opens.
2. Click an account to switch. New sessions start on it, and the usage ring shows its limits.
3. An open session keeps the account it runs on. To move it, use **Continue on <account>** above its message box (it shows when the session isn't on the checked account, or its account is out of usage), or in its ⋯ menu. A session belongs to the account that started it, so Claude Code asks before copying it to another account: answer in the chat.

Each account is its own config folder in `~/.claude-accounts` with its own login. Sessions, settings, CLAUDE.md, skills and history are shared through links to `~/.claude`. Plugins and MCP servers stay per account. Your organization may block continuing a work session on a personal account.

From a terminal: `herdr-claude account list`, `herdr-claude launch --account <name>`, `herdr-claude account remove <name>`.

Tested with Herdr 0.1.18 and Claude Code 2.1.345.
