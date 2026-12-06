"""
Claude Code.

Tokens: read from Claude Code's own logs in ~/.claude/projects/**/*.jsonl.
        Only the token counts are read, never your prompts or code.

Weekly limit (OPTIONAL, off by default):
    Uses an UNOFFICIAL Anthropic endpoint (the one behind Claude Code's /usage screen).
    It reads the login Claude Code already saved on this Mac (macOS Keychain item
    "Claude Code-credentials", or ~/.claude/.credentials.json) and sends it ONLY to
    api.anthropic.com. It is never sent to your Worker, never saved, never printed.
    Turn on with "claude_limit_auto": true in config.json. If anything fails, it
    returns None and the widget uses manual.json instead.
"""

import json
import subprocess
import urllib.request
from datetime import datetime
from pathlib import Path

from .common import local_day, read_jsonl

NAME = "claude"

USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
KEYCHAIN_SERVICE = "Claude Code-credentials"


def _logs():
    return Path.home() / ".claude" / "projects"


def available():
    return _logs().exists()


def collect():
    """Add up Claude Code tokens for each day."""
    per_day = {}
    seen = set()   # the same reply can be written twice, so remember what we've counted

    for file in _logs().rglob("*.jsonl"):
        for entry in read_jsonl(file):
            message = entry.get("message")
            if not isinstance(message, dict):
                continue
            usage = message.get("usage")
            if not isinstance(usage, dict):
                continue                    # only Claude's replies carry usage

            key = (message.get("id"), entry.get("requestId"))
            if key in seen:
                continue
            seen.add(key)

            day = local_day(entry.get("timestamp", ""))
            if day is None:
                continue

            tokens = sum(
                int(usage.get(field) or 0)
                for field in ("input_tokens", "output_tokens",
                              "cache_creation_input_tokens", "cache_read_input_tokens")
            )
            per_day[day] = per_day.get(day, 0) + tokens
    return per_day


# ---------- optional weekly limit ----------

def _read_token():
    """Find Claude Code's saved login token, or None."""
    raw = None
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
            capture_output=True, text=True, timeout=15,
        )
        if result.returncode == 0:
            raw = result.stdout
    except (OSError, subprocess.TimeoutExpired):
        pass

    file = Path.home() / ".claude" / ".credentials.json"
    if raw is None and file.exists():
        raw = file.read_text()
    if raw is None:
        return None

    try:
        oauth = json.loads(raw)["claudeAiOauth"]
    except (json.JSONDecodeError, KeyError, TypeError):
        return None

    # Claude Code renews this token itself whenever you use it. If it has run out
    # we don't renew it ourselves; we skip this run.
    expires_ms = oauth.get("expiresAt")
    if expires_ms and expires_ms / 1000 < datetime.now().timestamp():
        return None
    return oauth.get("accessToken")


def limit(config):
    """Weekly-limit bar from Anthropic (opt-in). Never raises."""
    if not config.get("claude_limit_auto"):
        return None
    try:
        token = _read_token()
        if not token:
            return None
        request = urllib.request.Request(USAGE_URL, headers={
            "Authorization": "Bearer " + token,
            "anthropic-beta": "oauth-2025-04-20",
            "User-Agent": "ai-usage-widget/1.0",
        })
        with urllib.request.urlopen(request, timeout=20) as response:
            data = json.loads(response.read())
        week = data.get("seven_day") or {}
        if week.get("utilization") is None:
            return None
        return {
            "percent": round(week["utilization"]),
            "resets_at": local_day(week["resets_at"]) if week.get("resets_at") else "",
        }
    except Exception:        # deliberately broad: this must never stop the collector
        return None
