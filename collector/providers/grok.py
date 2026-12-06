"""
Grok CLI (xAI's "grok" terminal agent).

Each session gets a folder in ~/.grok/agent-host/sessions/<id>/ with a usage.json:

    {"session": {"totalTokens": 2071489, ...},
     "updatedAt": "2026-12-06T09:17:01Z",
     "turns": [{"endedAt": "2026-12-06T09:17:01Z", "totalTokens": 2071489, ...}]}

Each turn holds the tokens for that turn only (they add up to the session total),
so we add every turn to the day it ended.

Weekly limit: Grok doesn't keep this on your computer, so type it into manual.json.
"""

from pathlib import Path

from .common import local_day, read_json

NAME = "grok"


def _sessions():
    return Path.home() / ".grok" / "agent-host" / "sessions"


def available():
    return _sessions().exists()


def collect():
    per_day = {}
    for file in _sessions().glob("*/usage.json"):
        data = read_json(file)
        if not isinstance(data, dict):
            continue
        turns = data.get("turns")
        if isinstance(turns, list) and turns:
            for turn in turns:
                if not isinstance(turn, dict):
                    continue
                day = local_day(turn.get("endedAt", ""))
                tokens = int(turn.get("totalTokens") or 0)
                if day and tokens > 0:
                    per_day[day] = per_day.get(day, 0) + tokens
        else:
            # Older/unknown format: count the whole session on its last-updated day
            session = data.get("session") or {}
            day = local_day(data.get("updatedAt", ""))
            tokens = int(session.get("totalTokens") or 0)
            if day and tokens > 0:
                per_day[day] = per_day.get(day, 0) + tokens
    return per_day
