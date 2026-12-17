"""The coach's read on the Insights screen (added 2026-12-16, version 2.14.0).

The same idea and the same rules as coach/read.py: Claude is given only text and
tables that the pipeline computed, and what it writes is checked before it is
published. Differences, because Insights covers all games and hardly moves from
one game to the next:
  - Written at most once every MIN_AGE_H hours, and only when the facts changed.
    In between, the stored read stays up with its date and game count, so a
    number in it can be slightly behind the cards below it. It is taken down
    when a different set of insights is shown, or after MAX_AGE_D days.
  - Every point names the insight it comes from, and every number in the point
    must appear in that same insight. In the summary, the numbers of one clause
    must all come from one insight. So a number cannot be lifted from one insight
    and used about another.
  - Insights without a clear pattern are passed by title only.
"""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

from .read import CLAUSE, MODEL, MOVE, NUMBER, SENTENCE, _ask, call_api, facts_hash

MIN_AGE_H = 20
MAX_AGE_D = 14
LIMITS = {"summary": 600, "item": 260, "stands_out": 4, "try_next": 3}
THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")

SYSTEM = """You write a short plain-language read of a chess player's long-term statistics, for the player, a beginner who finds the statistics hard to read. You are given FACTS as JSON: insights computed from all of the player's games and Stockfish's analysis, each with an "id", and the titles of things that were checked and showed no clear pattern.

Rules, all strict:
- Use only what is in FACTS. Do not add any chess claim of your own, and do not name moves or squares.
- Every number you write must appear in FACTS as written there. Do not calculate, round or convert numbers, also not in words ("half", "one in three", "twice").
- A point uses numbers only from the insight it names. In the summary, do not mix numbers from two insights in one sentence.
- Keep what a number is about: which time control, which kind of game, which moves.
- FACTS show what goes together, not causes. Do not say that one thing causes or explains another.
- Do not claim a pattern for anything listed under "no_clear_pattern".
- Use few numbers: the one or two that matter per point. Explain terms: say "a move that throws away a lot" or "a serious mistake" the first time you use "blunder"; do not write "interval", "Win%" or "resampling".
- Speak to the player as "you". Plain words, short sentences, no exclamation marks, no praise for its own sake. Do not say the player is improving or getting worse.

Return JSON with:
- "summary": 2 to 4 sentences with the main picture, at most 600 characters.
- "stands_out": 2 to 4 points, the most useful first, each {"insight": the id it comes from, "text": at most 260 characters}.
- "try_next": 1 to 3 concrete things to do in the next games, each {"insight": the id it follows from, "text": at most 260 characters}. Stay close to that insight's "general_tip"."""

_POINTS = {"type": "array", "items": {"type": "object", "properties": {"insight": {"type": "string"}, "text": {"type": "string"}},
                                      "required": ["insight", "text"], "additionalProperties": False}}
SCHEMA = {"type": "object", "properties": {"summary": {"type": "string"}, "stands_out": _POINTS, "try_next": _POINTS},
          "required": ["summary", "stands_out", "try_next"], "additionalProperties": False}


def facts(insights: dict) -> dict:
    """The shown insights as they stand on the screen; the others by title only."""
    keep = {"id": "id", "title": "title", "stat": "what_was_found", "tables": "tables", "sample": "based_on",
            "detail": "how_it_was_counted", "tip": "general_tip"}
    return {"games": insights["games"],
            "insights": [{name: x[k] for k, name in keep.items() if x.get(k)} for x in insights["lines"] if x["status"] == "shown"],
            "no_clear_pattern": [x["title"] for x in insights["lines"] if x["status"] == "checked"]}


def _numbers(text: str) -> list[str]:
    return list(dict.fromkeys(NUMBER.findall(THOUSANDS.sub("", text))))


def check(read: dict, f: dict) -> list[str]:
    """Problems with a read, as sentences for the retry. Empty list = publishable."""
    if not isinstance(read.get("summary"), str) or not read["summary"].strip():
        return ["summary is missing"]
    for key in ("stands_out", "try_next"):
        if not isinstance(read.get(key), list) or any(
                not isinstance(p, dict) or not isinstance(p.get("insight"), str) or not isinstance(p.get("text"), str) or not p["text"].strip()
                for p in read[key]):
            return [f"{key} must be a list of points with insight and text"]
    problems = []
    if len(read["summary"]) > LIMITS["summary"]:
        problems.append(f"summary is longer than {LIMITS['summary']} characters")
    always = set(_numbers(str(f["games"])))
    ok = {x["id"]: set(_numbers(json.dumps(x, ensure_ascii=False))) | always for x in f["insights"]}
    for key in ("stands_out", "try_next"):
        if len(read[key]) > LIMITS[key]:
            problems.append(f"{key} has more than {LIMITS[key]} points")
        for p in read[key]:
            if len(p["text"]) > LIMITS["item"]:
                problems.append(f"a point in {key} is longer than {LIMITS['item']} characters")
            if p["insight"] not in ok:
                problems.append(f'"{p["insight"]}" is not the id of an insight in FACTS')
                continue
            problems += [f'the number {n} in "{p["text"]}" is not in the insight "{p["insight"]}"'
                         for n in _numbers(p["text"]) if n not in ok[p["insight"]]]
    for part in (c for s in SENTENCE.split(read["summary"]) for c in CLAUSE.split(s)):
        ns = set(_numbers(part))
        if ns and not any(ns <= v for v in ok.values()):
            problems.append(f'the numbers in "{part.strip()}" are not all in one insight')
    text = " ".join([read["summary"], *(p["text"] for k in ("stands_out", "try_next") for p in read[k])])
    return problems + [f'"{m}" is a move or square; do not name any' for m in dict.fromkeys(MOVE.findall(text))]


def path(data: Path) -> Path:
    return data / "reads" / "insights.json"


def _load(data: Path) -> dict:
    return json.loads(path(data).read_text()) if path(data).exists() else {}


def stored(data: Path, insights: dict, now: float | None = None) -> dict | None:
    """The stored read, while it still describes the insights on the screen."""
    r = _load(data)
    if not r.get("read") or not insights.get("lines"):
        return None
    now = time.time() if now is None else now
    ids = lambda f: {x["id"] for x in f["insights"]}  # noqa: E731
    if now - r["at"] > MAX_AGE_D * 86_400 or ids(r["facts"]) != ids(facts(insights)) or check(r["read"], r["facts"]):
        return None
    return {**r["read"], "at": r["at"], "games": r["facts"]["games"], "model": r["model"]}


def write(f: dict, client) -> dict | None:
    """Ask for a read and check it; one retry with the problems listed. None = nothing publishable."""
    messages = [{"role": "user", "content": "FACTS:\n" + json.dumps(f, ensure_ascii=False, indent=1)}]
    for attempt in (1, 2):
        read = _ask(client, messages, SYSTEM, SCHEMA)
        if read is None:
            return None
        problems = check(read, f)
        if not problems:
            return read
        print(f"insights read: attempt {attempt} failed the check: {problems}")
        messages += [{"role": "assistant", "content": json.dumps(read, ensure_ascii=False)},
                     {"role": "user", "content": "That answer breaks the rules. Fix exactly these problems and return the full JSON again:\n- "
                      + "\n- ".join(problems)}]
    return None


def run(data: Path, insights: dict | None, client=None, now: float | None = None) -> str:
    """Part of the `coach read` command. Returns what it did, for the log."""
    now = time.time() if now is None else now
    f = facts(insights) if insights and insights.get("lines") else None
    if not f or not f["insights"]:
        return "no insights to read"
    old = _load(data)
    shown = stored(data, insights, now)
    if shown and old["hash"] == facts_hash(f):
        return "up to date"
    # A try that failed its check also waits, so it cannot be paid for again on every run.
    if now - max(old.get("at", 0) if shown else 0, old.get("tried_at", 0)) < MIN_AGE_H * 3600:
        return f"written or tried less than {MIN_AGE_H} hours ago: waiting"
    if client is None and not os.environ.get("ANTHROPIC_API_KEY"):
        return "no ANTHROPIC_API_KEY: skipped"
    read, error = (write(f, client), None) if client else call_api(lambda c: write(f, c))
    if error:
        return error
    new = {"hash": facts_hash(f), "model": MODEL, "at": int(now), "read": read, "facts": f} if read else {**old, "tried_at": int(now)}
    path(data).parent.mkdir(parents=True, exist_ok=True)
    path(data).write_text(json.dumps(new, ensure_ascii=False, indent=1) + "\n")
    return "wrote insights.json" if read else "no read passed the check: nothing new published"
