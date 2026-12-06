# Troubleshooting

**First, look at the last automatic run:**

```bash
cat ~/.ai-usage-widget/last_run.log
python3 ~/.ai-usage-widget/collector/collector.py      # run it now and watch
```

### The widget says "not set up"
Scan the QR code again (it's saved in `~/.ai-usage-widget/phone-setup.txt`), or long-press the
widget → **Edit Widget** → **Parameter** and paste the `URL|KEY` line from that file.

### The widget says "Wrong key"
The key changed (for example after `--uninstall` and a new install). Scan the new QR code.

### The widget shows "offline"
It couldn't reach your Worker and is showing the last numbers it got. Check the phone is online
and the Worker URL opens in Safari at `<url>/health`.

### "AI Usage" isn't in Scriptable
iCloud can take a minute. If your Mac and iPhone use different Apple IDs, create a script named
exactly **AI Usage** in Scriptable and paste in `widget/ai-usage.js`.

### Deploy failed: "workers.dev subdomain"
New Cloudflare accounts must pick a free `*.workers.dev` name once. Open the Cloudflare dashboard →
**Workers & Pages**, follow the prompt, then run `./install.sh` again.

### HTTP 403 / error 1010
Cloudflare blocks some default user agents. The collector sends its own (`ai-usage-widget/…`). If you
call your Worker yourself, set a User-Agent too.

### A tool shows no tokens
- **Claude Code:** needs `~/.claude/projects`. Use Claude Code once.
- **Codex:** needs `~/.codex/sessions`. Run one Codex session.
- **Grok CLI:** needs `~/.grok/agent-host/sessions`.
Run with `--dry-run` to see what each tool found.

### The Claude limit bar doesn't update
It's opt-in (`"claude_limit_auto": true` in `~/.ai-usage-widget/config.json`) and uses an unofficial
endpoint. It also skips a run if Claude Code's saved login has expired; using Claude Code renews it.
Test it with `--dry-run`.

### Two Macs show different numbers
They shouldn't. The Worker adds their days together. Check both appear under `machines` in
`<url>/stats?key=<key>`, and that both run the same version (`./install.sh` again on each).

### Remove everything
`./install.sh --uninstall --cloud`
