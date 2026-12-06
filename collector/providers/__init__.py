"""
Providers = one small file per AI tool.

Every provider module has:

    NAME = "claude"                  # short id, also shown on the widget

    def available() -> bool          # is this tool used on this computer?
    def collect() -> {day: tokens}   # tokens per local day, e.g. {"2026-12-06": 12345}

and may also have:

    def limit(config) -> {"percent": 80, "resets_at": "2026-12-10"} or None
                                     # weekly plan-limit bar; None = "don't know"

To add a new tool (Gemini CLI, Cursor, ...): copy one of these files, change the
paths/parsing, and add the module to ALL below. That's it.
"""

from . import claude, codex, grok

ALL = [claude, codex, grok]
