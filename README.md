# claude-in-herdr

The Claude Code desktop app experience in the terminal: a layout and two mods for [Herdr](https://herdr.dev) that run the `claude` CLI.

Unofficial: not made by or affiliated with Anthropic or Herdr. An early preview, for macOS.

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
- **Accounts**: switch between Claude accounts (work and personal) from the sidebar. Every account sees the same sessions, an open session can continue on another account, and a session that hits its usage limit can move to another account by itself.
- **Stays in sync**: follows `/clear` and `/resume`, and reopens your tabs after a restart.

## Setup

Needs macOS, [Herdr](https://herdr.dev), [Claude Code](https://claude.com/claude-code) and Python 3.

```bash
git clone https://github.com/waqar2403/claude-in-herdr
cd claude-in-herdr && ./install.sh
```

Optional: `herdr-claude setup` opens your recent sessions as tabs.

The installer adds a status line to `~/.claude/settings.json` (skipped if you have one) and a hook that runs when a turn ends on a usage limit. Remove everything with `./install.sh --uninstall`.

## Multiple accounts

The desktop app loses your chats when you switch accounts. Here every account sees the same sessions.

1. Click your name at the bottom of the sidebar, then **Add another account**, and sign in with `/login` in the tab that opens.
2. Click an account to switch. New sessions start on it, and the usage ring shows its limits.
3. An open session keeps the account it runs on. To move it, use **Continue on <account>** above its message box (it shows when the session isn't on the checked account, or its account is out of usage), or in its ⋯ menu. A session belongs to the account that started it, so Claude Code asks before copying it to another account: answer in the chat.
4. To have this happen by itself, turn on **Switch when one runs out** in the account menu (off by default). When a session hits its usage limit, mid-task or not, Claude closes and the same session opens on the account with the most usage left. `herdr-claude` agrees to Claude Code's questions about copying it there, and tells Claude to carry on from where it stopped. The conversation and your files carry over. Commands that were running in the background stop, and Claude is told to start them again if needed. If the folder isn't trusted on that account yet, Claude asks you first. What happened is logged in `~/.claude/herdr-usage/moves/moves.log`. It only uses accounts you signed in to yourself. Anthropic's plan limits assume ordinary, individual use, so decide for yourself whether to turn it on.

Each account is its own config folder in `~/.claude-accounts` with its own login. Sessions, settings, CLAUDE.md, skills and history are shared through links to `~/.claude`. Plugins and MCP servers stay per account. Your organization may block continuing a work session on a personal account.

From a terminal: `herdr-claude account list`, `herdr-claude launch --account <name>`, `herdr-claude account remove <name>`.

## Known limits

Tested with Herdr 0.1.21 and Claude Code 2.1.345. The chat view works by reading Claude Code's terminal screen, so a Claude Code update can break parts of it until this repo catches up. Please open an issue when that happens.
