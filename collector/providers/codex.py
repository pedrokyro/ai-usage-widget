"""
OpenAI Codex CLI.

Codex writes one "rollout" file per session to ~/.codex/sessions/YYYY/MM/DD/*.jsonl.
Every so often it adds a "token_count" event like this (trimmed):

    {"timestamp": "2026-12-06T09:31:24Z",
     "payload": {"type": "token_count",
                 "info": {"total_token_usage": {"total_tokens": 17647, ...}},
                 "rate_limits": {"secondary": {"used_percent": 16.0,
                                               "window_minutes": 10080,
                                               "resets_at": 1797134309}}}}

Tokens: total_token_usage is a RUNNING total for the session, so we count only how
        much it grew since the previous event, on the day of that event. That way
        repeated events aren't double-counted and sessions past midnight split correctly.

Weekly limit: Codex itself records your plan usage in "rate_limits". The window that
        lasts 7 days (10080 minutes) is the weekly one. This is read from your own
        local files, so no extra login or network call is needed.
"""

import time
from pathlib import Path

from .common import local_day, read_jsonl

NAME = "codex"
WEEK_MINUTES = 7 * 24 * 60


def _sessions():
    return Path.home() / ".codex" / "sessions"


def available():
    return _sessions().exists()


def _token_events(file):
    """Yield (timestamp, payload) for each token_count event in one session file."""
    for entry in read_jsonl(file):
        payload = entry.get("payload")
        if isinstance(payload, dict) and payload.get("type") == "token_count":
            yield entry.get("timestamp", ""), payload


def collect():
    per_day = {}
    for file in _sessions().rglob("*.jsonl"):
        previous = 0
        for timestamp, payload in _token_events(file):
            info = payload.get("info") or {}
            total = int((info.get("total_token_usage") or {}).get("total_tokens") or 0)
            if total <= 0:
                continue
            grew = total - previous if total >= previous else total   # a drop = counter restarted
            previous = total
            day = local_day(timestamp)
            if day and grew > 0:
                per_day[day] = per_day.get(day, 0) + grew
    return per_day


def limit(config):
    """Weekly bar from the newest rate_limits Codex recorded. Never raises."""
    try:
        newest_time, weekly = "", None
        for file in _sessions().rglob("*.jsonl"):
            for timestamp, payload in _token_events(file):
                limits = payload.get("rate_limits") or {}
                for window in (limits.get("primary"), limits.get("secondary")):
                    if (isinstance(window, dict)
                            and window.get("window_minutes") == WEEK_MINUTES
                            and timestamp > newest_time):
                        newest_time, weekly = timestamp, window
        if not weekly:
            return None
        resets = weekly.get("resets_at")
        if resets and resets < time.time():
            # That week is over and nothing newer was recorded: you've used 0% since.
            return {"percent": 0, "resets_at": ""}
        return {
            "percent": round(float(weekly.get("used_percent") or 0)),
            "resets_at": local_day(resets) if resets else "",
        }
    except Exception:
        return None
