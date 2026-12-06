"""
collector.py — counts your AI tool tokens on this computer and sends them to YOUR Worker.

What it does, step by step:
  1. Asks each provider (providers/claude.py, codex.py, grok.py) for tokens per day,
     read from that tool's own log files on this computer.
  2. Asks providers that know your weekly plan limit for the % used.
  3. Reads manual.json (numbers you type in yourself, e.g. a Grok limit bar).
  4. Sends all of that to your own Cloudflare Worker in one request.

What leaves your computer: daily token COUNTS, limit percentages, this computer's
name and your manual.json. Never prompts, code, file names or logins.

Settings live in config.json next to this folder (install.sh creates it):
    {"url": "https://....workers.dev", "secret": "...", "claude_limit_auto": false}

Run it by hand with:   python3 collector.py          (add --dry-run to send nothing)
"""

import json
import os
import socket
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from providers import ALL as PROVIDERS

VERSION = "1.0.0"

# Where config.json / manual.json live: the folder above collector/ (e.g. ~/.ai-usage-widget)
APP_DIR = Path(os.environ.get("AI_USAGE_HOME") or Path(__file__).resolve().parent.parent)
CONFIG_FILE = APP_DIR / "config.json"
MANUAL_FILE = APP_DIR / "manual.json"


def gather(config):
    """Collect everything to send. Returns the request body (a dict)."""
    tools, limits = {}, {}
    now = datetime.now(timezone.utc).isoformat()

    for provider in PROVIDERS:
        try:
            if not provider.available():
                continue
            tools[provider.NAME] = provider.collect()
            if hasattr(provider, "limit"):
                found = provider.limit(config)
                if found:
                    found["checked_at"] = now
                    limits[provider.NAME] = found
        except Exception as error:      # one broken tool must not stop the others
            print(f"{provider.NAME}: skipped ({error.__class__.__name__}: {error})")

    body = {
        "machine": os.environ.get("AI_USAGE_MACHINE") or socket.gethostname().split(".")[0],
        "version": VERSION,
        "tools": tools,
        "limits": limits,
    }

    if MANUAL_FILE.exists():
        try:
            body["manual"] = json.loads(MANUAL_FILE.read_text())
            # When you last edited it, so the newest edit wins across computers
            body["manual_updated"] = int(MANUAL_FILE.stat().st_mtime)
        except json.JSONDecodeError as error:
            print(f"manual.json has a typo, ignoring it for now: {error}")
    return body


def send(config, body):
    """POST the body to the Worker with the secret key in the header."""
    request = urllib.request.Request(
        config["url"].rstrip("/") + "/push",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + config["secret"],
            # Cloudflare blocks Python's default "Python-urllib" name, so send our own
            "User-Agent": "ai-usage-widget/" + VERSION,
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read())


def main(argv):
    dry_run = "--dry-run" in argv
    if not CONFIG_FILE.exists() and not dry_run:
        print(f"No config.json in {APP_DIR}. Run install.sh first.")
        return 1
    config = json.loads(CONFIG_FILE.read_text()) if CONFIG_FILE.exists() else {}

    body = gather(config)

    for tool, days in body["tools"].items():
        print(f"{tool}: {sum(days.values()):,} tokens over {len(days)} days")
    for tool, lim in body["limits"].items():
        print(f"{tool} weekly limit: {lim['percent']}% (resets {lim['resets_at'] or '?'})")
    if not body["tools"]:
        print("No AI tools found on this computer yet (Claude Code, Codex or Grok CLI).")

    if dry_run:
        print("Dry run: nothing sent.")
        return 0
    try:
        send(config, body)
    except Exception as error:
        print(f"Couldn't reach your Worker: {error}")
        return 1
    print(f"Sent from '{body['machine']}' at {datetime.now():%Y-%m-%d %H:%M}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
