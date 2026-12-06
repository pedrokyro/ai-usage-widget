"""Small helpers shared by the providers."""

import json
from datetime import datetime, timezone


def read_jsonl(path):
    """Yield one dictionary per line of a .jsonl file, skipping broken lines."""
    with open(path, encoding="utf-8", errors="ignore") as f:
        for line in f:
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(item, dict):
                yield item


def read_json(path):
    """Read a .json file, or return None if it's missing or broken."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None


def local_day(timestamp):
    """'2026-12-06T03:21:10Z' (or a Unix time in seconds) -> this computer's local date '2026-12-06'.

    Returns None if the timestamp can't be read.
    """
    try:
        if isinstance(timestamp, (int, float)):
            t = datetime.fromtimestamp(timestamp, tz=timezone.utc)
        else:
            t = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            if t.tzinfo is None:
                t = t.replace(tzinfo=timezone.utc)
        return t.astimezone().date().isoformat()   # converts UTC to your computer's time zone
    except (ValueError, AttributeError, TypeError, OverflowError, OSError):
        return None
