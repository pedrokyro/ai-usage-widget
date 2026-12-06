# AI Usage Widget

An iPhone home-screen widget that shows how much you use your AI coding tools:
**total tokens, busiest day, day streak, and how much of your weekly plan limit is left.**

Works with **Claude Code**, **OpenAI Codex CLI** and the **Grok CLI** automatically.
Anything else (Cursor, a Grok plan bar, ...) can be typed into a small file.

```
 AI USAGE                     tokens · peak · streak · week
 ✦ Claude   10.3B   900M   46d   ▓▓▓▓▓▓▓▓░░ 80%  resets in 4d
 ⌘ Codex    17.6K   17.6K   1d   ▓▓░░░░░░░░ 16%  resets in 7d
 ϟ Grok      7.7M   7.7M    1d   no limit data
```

- **Your data stays yours.** It goes to a tiny server in *your own* free Cloudflare account.
  There is no shared server, and nobody else (including us) can see it.
- **Only numbers leave your Mac.** Daily token counts and limit percentages. Never prompts,
  code, file names or logins. [Details below.](#privacy)
- **Works with your Mac off.** The phone reads from your Worker, not from your Mac.
- **Several Macs?** Their numbers are added together.

## Quick start (about 5 minutes)

You need a Mac, an iPhone, [Node.js](https://nodejs.org) (for Cloudflare's setup tool),
and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

**1. On your iPhone**, install [Scriptable](https://apps.apple.com/app/scriptable/id1405459188) (free) and open it once.

**2. On your Mac**, run:

```bash
git clone https://github.com/pedrokyro/ai-usage-widget.git
cd ai-usage-widget
./install.sh
```

or the one-liner: `curl -fsSL https://raw.githubusercontent.com/pedrokyro/ai-usage-widget/main/install.sh | bash`

A browser window opens so you can log in to Cloudflare. Then the installer puts your Worker online,
starts the collector (every 15 minutes), and shows a **QR code**.

**3. Scan the QR code** with the iPhone camera and tap the Scriptable link. That saves your
Worker address and key inside Scriptable. Then long-press the home screen → **+** →
**Scriptable** → **Medium** → **Add Widget**, tap the widget, and set **Script** to **AI Usage**.

If you use the same Apple ID on Mac and iPhone, the installer copies the script into Scriptable
through iCloud for you. If not, make a script in Scriptable called **AI Usage** and paste in
[`widget/ai-usage.js`](widget/ai-usage.js).

## What it reads

| Tool | Tokens | Weekly-limit bar |
|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` | Optional, automatic ([unofficial](#the-optional-claude-limit-bar)) or typed in |
| Codex CLI | `~/.codex/sessions/**/*.jsonl` | Automatic, from Codex's own `rate_limits` in those files |
| Grok CLI | `~/.grok/agent-host/sessions/*/usage.json` | Typed in |
| Anything else | Typed in | Typed in |

"Tokens" means everything the model processed: input, output and cache reads/writes, as the
tool itself reports it. Cache reads dominate for coding agents, so the totals get big fast.

### Typing numbers in

Edit `~/.ai-usage-widget/manual.json`. It goes up on the next run (or straight away with
`python3 ~/.ai-usage-widget/collector/collector.py`):

```json
{
  "limits": {
    "grok":   { "percent": 40, "resets_at": "2026-12-12" },
    "cursor": { "percent": 0,  "resets_at": "" }
  },
  "tools": {
    "cursor": { "total": 0, "peak": 0, "streak": 0 }
  }
}
```

Use a reset **date**; the widget counts down the days. Entries left at 0 are hidden.
Automatic numbers always win over typed ones.

### The optional Claude limit bar

The installer asks whether to fill the Claude bar automatically. If you say yes, the collector
reads the login Claude Code already saved on your Mac (macOS Keychain) and asks
`api.anthropic.com/api/oauth/usage` for your weekly usage, the same thing Claude Code's
`/usage` screen shows.

> ⚠️ **This endpoint is undocumented and unofficial.** It can change or disappear without notice.
> If it fails for any reason, the bar quietly falls back to `manual.json`.
> Your login is only ever sent to `api.anthropic.com`. It's never sent to your Worker, saved or printed.

Turn it on or off later with `"claude_limit_auto": true/false` in `~/.ai-usage-widget/config.json`.

## More Macs

On the first Mac, `~/.ai-usage-widget/phone-setup.txt` has a ready-made command. On the other Mac:

```bash
./install.sh --join "scriptable:///run?scriptName=AI%20Usage&url=...&key=..."
```

That Mac only runs the collector; there's still one Worker. Days are added up across Macs,
so streaks and peaks are right even if you switch computers.

## Privacy

**What leaves your Mac**, every 15 minutes, to your own Worker only:
- tokens per day per tool, e.g. `{"claude": {"2026-12-06": 123456}}`
- weekly-limit percent + reset date per tool
- your `manual.json`, and this Mac's name (set `AI_USAGE_MACHINE` to change it)

**What never leaves your Mac:** prompts, replies, code, file or project names, API keys, logins.
(The one exception is the optional Claude bar: your Claude login goes to Anthropic, the same place
Claude Code sends it.)

**Where it's stored:** Cloudflare KV in your own account. The Worker needs your secret key for
everything except `/health`.

**Delete everything:** `./install.sh --uninstall --cloud` removes the collector, the local files,
the Worker and its storage.

## Commands

| Command | What it does |
|---|---|
| `./install.sh` | Install, or update and redeploy (keeps your key and data) |
| `./install.sh --join "<link>"` | Add another Mac to the same Worker |
| `./install.sh --name my-widget` | Choose the Worker's name (default `ai-usage-widget`) |
| `./install.sh --claude-limit` / `--no-claude-limit` | Answer the Claude-bar question up front |
| `./install.sh --uninstall [--cloud]` | Remove it (and the Worker) |
| `python3 ~/.ai-usage-widget/collector/collector.py --dry-run` | Show what would be sent, send nothing |
| `cat ~/.ai-usage-widget/last_run.log` | See the last automatic run |

## Troubleshooting

See [docs/troubleshooting.md](docs/troubleshooting.md).

## Adding a tool

Each tool is one small file in [`collector/providers/`](collector/providers/) with `available()`,
`collect() -> {day: tokens}` and optionally `limit(config)`. Copy one, point it at the new tool's
logs, add it to `providers/__init__.py`, and add a test in `tests/test_collector.py`.
Pull requests are welcome, especially for Gemini CLI, Cursor, Aider and opencode.

## How it works

```
Mac(s)                                  Your Cloudflare account          iPhone
collector.py ──── every 15 min ────▶   Worker + KV storage   ◀── fetch ── Scriptable widget
  reads local tool logs                 adds up every Mac,
  sends tokens per day                  works out total/peak/streak
```

Run the tests with `python3 -m unittest discover -s tests` and `npm test`.

## Roadmap

- Linux / Windows collectors (systemd timer / Task Scheduler)
- More providers (Gemini CLI, Cursor, ...)
- A native WidgetKit version

## License

MIT. Not affiliated with Anthropic, OpenAI, xAI or Cursor. Tool names are used only to say what it reads.
