"""
Tests for the collector and its providers, using fake log folders.

Run:  python3 -m unittest discover -s tests -v
"""

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "collector"))

os.environ["TZ"] = "UTC"            # make "local day" the same everywhere
time.tzset()

from providers import claude, codex, grok   # noqa: E402
import collector                            # noqa: E402


def write_jsonl(path, items):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        for item in items:
            f.write(item if isinstance(item, str) else json.dumps(item))
            f.write("\n")


class FakeHome(unittest.TestCase):
    """Each test gets an empty fake home folder."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.old_home = os.environ.get("HOME")
        os.environ["HOME"] = str(self.home)

    def tearDown(self):
        os.environ["HOME"] = self.old_home
        self.tmp.cleanup()


class ClaudeTests(FakeHome):
    def reply(self, msg_id, ts, inp=10, out=5, cache_w=0, cache_r=0):
        return {"timestamp": ts, "requestId": "r" + msg_id,
                "message": {"id": msg_id, "usage": {
                    "input_tokens": inp, "output_tokens": out,
                    "cache_creation_input_tokens": cache_w, "cache_read_input_tokens": cache_r}}}

    def test_counts_per_day_skips_duplicates_and_junk(self):
        logs = self.home / ".claude" / "projects" / "proj"
        write_jsonl(logs / "a.jsonl", [
            self.reply("m1", "2026-12-05T10:00:00Z", 100, 50, 10, 1000),
            self.reply("m1", "2026-12-05T10:00:00Z", 100, 50, 10, 1000),   # duplicate line
            "{not json",                                                    # junk line
            {"type": "user", "message": {"content": "my secret prompt"}},   # no usage
            self.reply("m2", "2026-12-06T01:00:00Z", 1, 2),
        ])
        write_jsonl(logs / "sub" / "b.jsonl", [self.reply("m3", "2026-12-06T02:00:00Z", 3, 4)])
        self.assertTrue(claude.available())
        self.assertEqual(claude.collect(), {"2026-12-05": 1160, "2026-12-06": 10})

    def test_not_available_without_logs(self):
        self.assertFalse(claude.available())

    def test_limit_is_off_unless_opted_in(self):
        self.assertIsNone(claude.limit({}))
        self.assertIsNone(claude.limit({"claude_limit_auto": False}))


class CodexTests(FakeHome):
    def event(self, ts, total, weekly=None):
        payload = {"type": "token_count",
                   "info": {"total_token_usage": {"total_tokens": total}}}
        if weekly:
            payload["rate_limits"] = {
                "primary": {"used_percent": 50.0, "window_minutes": 300, "resets_at": weekly[1]},
                "secondary": {"used_percent": weekly[0], "window_minutes": 10080, "resets_at": weekly[1]}}
        return {"timestamp": ts, "type": "event_msg", "payload": payload}

    def test_running_totals_are_not_double_counted(self):
        sessions = self.home / ".codex" / "sessions" / "2026" / "12" / "05"
        write_jsonl(sessions / "rollout-1.jsonl", [
            {"timestamp": "2026-12-05T23:00:00Z", "payload": {"type": "user_message", "message": "hi"}},
            self.event("2026-12-05T23:00:00Z", 100),
            self.event("2026-12-05T23:30:00Z", 100),      # same total repeated: adds 0
            self.event("2026-12-05T23:50:00Z", 250),      # +150
            self.event("2026-12-06T00:10:00Z", 400),      # +150 on the next day
            "garbage",
        ])
        write_jsonl(sessions / "rollout-2.jsonl", [self.event("2026-12-06T05:00:00Z", 30)])
        self.assertEqual(codex.collect(), {"2026-12-05": 250, "2026-12-06": 180})

    def test_weekly_limit_uses_newest_seven_day_window(self):
        future = int(time.time()) + 3 * 86400
        sessions = self.home / ".codex" / "sessions"
        write_jsonl(sessions / "old.jsonl", [self.event("2026-12-01T00:00:00Z", 5, (90.0, future))])
        write_jsonl(sessions / "new.jsonl", [self.event("2026-12-06T00:00:00Z", 5, (16.4, future))])
        result = codex.limit({})
        self.assertEqual(result["percent"], 16)
        self.assertRegex(result["resets_at"], r"^\d{4}-\d{2}-\d{2}$")

    def test_weekly_limit_after_reset_is_zero(self):
        past = int(time.time()) - 3600
        write_jsonl(self.home / ".codex" / "sessions" / "a.jsonl",
                    [self.event("2026-12-01T00:00:00Z", 5, (70.0, past))])
        self.assertEqual(codex.limit({}), {"percent": 0, "resets_at": ""})

    def test_no_limit_data(self):
        write_jsonl(self.home / ".codex" / "sessions" / "a.jsonl", [self.event("2026-12-01T00:00:00Z", 5)])
        self.assertIsNone(codex.limit({}))


class GrokTests(FakeHome):
    def session(self, sid, data):
        folder = self.home / ".grok" / "agent-host" / "sessions" / sid
        folder.mkdir(parents=True)
        (folder / "usage.json").write_text(data if isinstance(data, str) else json.dumps(data))

    def test_turns_are_added_to_the_day_they_ended(self):
        self.session("a", {"session": {"totalTokens": 300}, "turns": [
            {"endedAt": "2026-12-05T22:00:00Z", "totalTokens": 100},
            {"endedAt": "2026-12-06T01:00:00Z", "totalTokens": 200},
        ]})
        self.session("b", {"session": {"totalTokens": 7}, "updatedAt": "2026-12-06T03:00:00Z"})
        self.session("c", "{broken")
        self.assertEqual(grok.collect(), {"2026-12-05": 100, "2026-12-06": 207})


class CollectorTests(FakeHome):
    def test_gather_builds_the_push_body(self):
        write_jsonl(self.home / ".claude" / "projects" / "p" / "a.jsonl", [
            {"timestamp": "2026-12-06T01:00:00Z", "requestId": "r",
             "message": {"id": "m", "usage": {"input_tokens": 1, "output_tokens": 1}}}])
        app = self.home / "app"
        app.mkdir()
        (app / "manual.json").write_text(json.dumps({"limits": {"grok": {"percent": 40, "resets_at": "2026-12-09"}}}))
        collector.MANUAL_FILE = app / "manual.json"
        os.environ["AI_USAGE_MACHINE"] = "test-mac"
        try:
            body = collector.gather({})
        finally:
            del os.environ["AI_USAGE_MACHINE"]
        self.assertEqual(body["machine"], "test-mac")
        self.assertEqual(body["tools"], {"claude": {"2026-12-06": 2}})
        self.assertEqual(body["manual"]["limits"]["grok"]["percent"], 40)
        self.assertIsInstance(body["manual_updated"], int)
        # nothing but counts: no prompts, paths or logins in the body
        self.assertNotIn("secret", json.dumps(body))

    def test_a_broken_provider_does_not_stop_the_others(self):
        class Broken:
            NAME = "broken"
            def available(self): return True
            def collect(self): raise ValueError("boom")
        old = collector.PROVIDERS
        collector.PROVIDERS = [Broken(), grok]
        try:
            body = collector.gather({})
        finally:
            collector.PROVIDERS = old
        self.assertNotIn("broken", body["tools"])


if __name__ == "__main__":
    unittest.main()
