"""The coach's read: a short AI-written summary of the day (added 2026-12-14, version 2.10.0).

Approved by Jake on 2026-12-14 ("Add AI paragraphs", Claude, paid per use) as an
exception to "no AI-written text" and "free tiers only". The rule that stays:
every statement must rest on Stockfish's stored output.

How that is kept:
  - Claude is given FACTS only (facts()): the day's counts, and for the biggest
    blunders the rule-built sentences of coach/explain.py with Stockfish's
    stored moves. It is not given positions, so it has nothing to analyze on
    its own.
  - check() reads the answer back: every chess move or square and every number
    in it must appear in the facts. If not, the model gets one more try with
    the problems listed; if that fails too, no read is published.
  - The read is stored in data/reads/<date>.json with a hash of the facts. The
    build publishes it only while the day's facts still have that hash, so a
    read is never shown next to newer numbers. The same hash means no second
    API call for the same facts.
Without ANTHROPIC_API_KEY nothing is called and nothing is published.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path

MODEL = "claude-opus-5-5"
EFFORT = "medium"
MAX_TOKENS = 16000
FALLBACK_BETA = "server-side-fallback-2026-07-01"
LIMITS = {"summary": 600, "item": 220, "items": 3}

SYSTEM = """You write a short read of one day of online chess for the player, a beginner at bullet chess (one minute per game). You are given FACTS as JSON: the day's counts, and the day's biggest blunders described in sentences that were built from Stockfish's analysis.

Rules, all strict:
- Use only what is in FACTS. Do not add any chess claim of your own: no evaluations, no ideas about a position, no move that is not written in FACTS. You have not seen the positions.
- Every number you write must appear in FACTS as written there. Do not calculate new numbers.
- Write a move or a square only as it appears in FACTS.
- Say that a piece was undefended, free, already attacked, a defender, forked, or that there was a mate in one, only about a blunder whose own sentences in FACTS say exactly that. "It takes the knight" does not mean the knight was undefended. When you group blunders in one sentence, group only blunders that share the same fact; put a blunder with a different fact in its own sentence.
- Speak to the player as "you". Plain words, short sentences, no jargon, no exclamation marks, no praise for its own sake.
- One day is a small sample. Do not say the player is improving or getting worse in general; describe this day.

Return JSON with:
- "summary": 2 to 4 sentences on how the day went and what decided it, at most 600 characters.
- "stands_out": up to 3 short points about what the blunders have in common, each at most 220 characters. Point to specific blunders by their number ("blunder 2") where that helps. Blunders that share a "game" value come from the same game.
- "try_next": up to 3 short, concrete things to do in the next games, each at most 220 characters, each one following from a fact above."""

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "stands_out": {"type": "array", "items": {"type": "string"}},
        "try_next": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["summary", "stands_out", "try_next"],
    "additionalProperties": False,
}

# A move in SAN or a bare square. Checked case-sensitively: "a3" and "Qxa3" are chess, "A3" is not.
MOVE = re.compile(r"(?<![A-Za-z0-9])(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9])")
NUMBER = re.compile(r"(?<![A-Za-z0-9.])\d+(?:\.\d+)?")


# Claim words: (what the read may not say freely, what a blunder's own fact sentences must contain to back it).
CLAIMS = [
    ("undefended or free", re.compile(r"undefended|unprotected|not defended|nothing defend|no defender|\bfree\b|for nothing", re.I), ("nothing defended",)),
    ("already attacked", re.compile(r"already (?:under attack|attacked)|under attack", re.I), ("already attacked",)),
    ("a defender", re.compile(r"\bdefending\b|\bdefender\b", re.I), ("was defending it",)),
    ("mate in one", re.compile(r"mate in (?:one|1)\b", re.I), ("mate in one", "mate in 1")),
    ("a fork", re.compile(r"\bfork", re.I), ("and the same",)),
]
SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")
# A sentence can say different things about different blunders ("Blunder 3 missed Bf7#, and in blunders 4 and 5
# Stockfish took a piece that nothing defended"), so claims are matched per clause. Not split: ", and 7" in a number list.
CLAUSE = re.compile(r";\s+|,\s+(?:and|but|while|whereas)\s+(?!\d)")
BLUNDER_REF = re.compile(r"\bblunders?\s+((?:\d+(?:\s*,\s*and\s+|\s*,\s*|\s+and\s+)?)+)", re.I)


def _claims(parts: list[str], f: dict) -> list[str]:
    """Claim words must be backed by the fact sentences of the blunders the same sentence names;
    with no blunder named, by at least one blunder of the day."""
    backing: dict[int, list[str]] = {}
    for tc in f["time_controls"]:
        for b in tc["biggest_blunders"]:
            backing.setdefault(b["number"], []).append(
                f"{b.get('what_happened') or ''} {b.get('what_stockfish_move_does') or ''}".lower())
    problems = []
    for part in parts:
        for sentence in (c for s in SENTENCE.split(part) for c in CLAUSE.split(s)):
            nums = [int(n) for ref in BLUNDER_REF.findall(sentence) for n in re.findall(r"\d+", ref)]
            for name, pattern, needs in CLAIMS:
                if not pattern.search(sentence):
                    continue
                ok = lambda texts: any(n in t for t in texts for n in needs)  # noqa: E731
                if nums:
                    bad = [n for n in nums if not ok(backing.get(n, []))]
                    if bad:
                        problems.append(f'"{sentence.strip()}" says "{name}" about blunder {", ".join(map(str, bad))}, '
                                        f"but the sentences of that blunder in FACTS do not say so")
                elif not ok([t for ts in backing.values() for t in ts]):
                    problems.append(f'"{sentence.strip()}" says "{name}", but no blunder in FACTS says so')
    return problems


def _pct(r: dict) -> int | None:
    return round(100 * r["x"] / r["n"]) if r["n"] else None


def _per100(r: dict) -> float | None:
    return round(100 * r["x"] / r["n"], 1) if r["n"] else None


def facts(day: dict) -> dict:
    """What the model is given. No positions, no links, no account names."""
    out = {"date": day["date"], "compared_with": f"the {day['compare_days']} days before", "time_controls": []}
    for t in day["tcs"]:
        rows = {r["id"]: r for r in t["rows"]}
        games = sorted({m["url"] for m in t["moments"]})
        tc = {
            "time_control": t["tc"], "games": t["games"], "won": t["w"], "lost": t["l"], "drawn": t["d"],
            "ratings": [{k: r[k] for k in ("start", "low", "high", "now")} for r in t["ratings"]],
            "games_won_above_what_ratings_predict": t["vs_expected"]["x"],
            "blunders_per_100_moves": {"day": _per100(rows["blunders"]["day"]), "before": _per100(rows["blunders"]["prev"])},
            "winning_games": {"day": rows["converted"]["day"]["n"], "won": rows["converted"]["day"]["x"],
                              "won_percent": _pct(rows["converted"]["day"]), "won_percent_before": _pct(rows["converted"]["prev"]),
                              "lost_on_time": rows["lost_on_time"]["day"]["x"],
                              "lost_on_time_percent": _pct(rows["lost_on_time"]["day"]),
                              "lost_on_time_percent_before": _pct(rows["lost_on_time"]["prev"])},
            "blunders_per_100_moves_by_move_number": {s["id"]: _per100(s["day"]) for s in t["stages"]},
            "blunders_per_100_moves_by_clock_left": {s["id"]: _per100(s["day"]) for s in t["clock"]},
            "sittings": [{"games": s["games"], "results_in_order": s["results"]} for s in t["sittings"]],
            "longest_run_of_losses_in_one_sitting": t["loss_run"],
            "game_after_a_loss": {"won": t["after_loss"]["w"], "lost": t["after_loss"]["l"]},
            "deep_checked_blunders": t["deep_blunders"],
            "blunder_patterns": {p["id"]: ({"count": p["x"], "queen": p["queen"]} if "queen" in p else p["x"])
                                 for p in t.get("patterns", [])},
            "biggest_blunders": [{
                "number": i + 1, "game": games.index(m["url"]) + 1, "move_number": m["move"], "you_played": m["played_san"],
                "what_happened": m.get("happened"), "stockfish_move": (m["line"] or [None])[0],
                "what_stockfish_move_does": m.get("better"), "stockfish_line": " ".join(m["line"]),
                "win_percent_before": m["wb"], "win_percent_after": m["wa"],
                "seconds_on_your_clock": None if m["clk"] is None else round(m["clk"], 1), "tags": m["tags"],
            } for i, m in enumerate(t["moments"])],
        }
        out["time_controls"].append(tc)
    return out


def facts_hash(f: dict) -> str:
    return hashlib.sha256(json.dumps(f, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


def _strip(tok: str) -> str:
    return tok.rstrip("+#")


def check(read: dict, f: dict) -> list[str]:
    """Problems with a read, as sentences for the retry. Empty list = publishable."""
    problems = []
    if not isinstance(read.get("summary"), str) or not read["summary"].strip():
        return ["summary is missing"]
    if len(read["summary"]) > LIMITS["summary"]:
        problems.append(f"summary is longer than {LIMITS['summary']} characters")
    for key in ("stands_out", "try_next"):
        items = read.get(key)
        if not isinstance(items, list) or any(not isinstance(x, str) for x in items):
            return [f"{key} must be a list of strings"]
        if len(items) > LIMITS["items"]:
            problems.append(f"{key} has more than {LIMITS['items']} points")
        problems += [f"a point in {key} is longer than {LIMITS['item']} characters" for x in items if len(x) > LIMITS["item"]]
    source = json.dumps(f, ensure_ascii=False)
    moves_ok = {_strip(m) for m in MOVE.findall(source)}
    numbers_ok = set(NUMBER.findall(source))
    numbers_ok |= {n[:-2] for n in numbers_ok if n.endswith(".0")}
    text = " ".join([read["summary"], *read["stands_out"], *read["try_next"]])
    for m in dict.fromkeys(MOVE.findall(text)):
        if _strip(m) not in moves_ok:
            problems.append(f'"{m}" is a move or square that is not in FACTS')
    for n in dict.fromkeys(NUMBER.findall(MOVE.sub(" ", text))):
        if n not in numbers_ok:
            problems.append(f'the number {n} is not in FACTS')
    return problems + _claims([read["summary"], *read["stands_out"], *read["try_next"]], f)


def _ask(client, messages: list[dict], system: str = SYSTEM, schema: dict = SCHEMA) -> dict | None:
    """One request. Returns the parsed JSON, or None when the model declined or was cut off."""
    import anthropic

    common = dict(model=MODEL, max_tokens=MAX_TOKENS, system=system, messages=messages,
                  output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": schema}})
    try:
        # A declined request is re-run by the API on its default fallback model.
        resp = client.beta.messages.create(betas=[FALLBACK_BETA], fallbacks="default", **common)
    except anthropic.BadRequestError as e:
        print(f"read: request with fallbacks was rejected ({e.message}); asking again without them")
        resp = client.messages.create(**common)
    u = resp.usage
    print(f"read: model {resp.model}, stop {resp.stop_reason}, tokens in {u.input_tokens} out {u.output_tokens}")
    if resp.stop_reason != "end_turn":
        return None
    text = next((b.text for b in resp.content if b.type == "text"), None)
    try:
        return json.loads(text) if text else None
    except json.JSONDecodeError:
        return None


def write_read(day: dict, client, now: float | None = None) -> dict | None:
    """Ask for a read of `day` and check it; one retry with the problems listed. None = nothing publishable."""
    f = facts(day)
    messages = [{"role": "user", "content": "FACTS:\n" + json.dumps(f, ensure_ascii=False, indent=1)}]
    for attempt in (1, 2):
        read = _ask(client, messages)
        if read is None:
            return None
        problems = check(read, f)
        if not problems:
            return {"hash": facts_hash(f), "date": day["date"], "model": MODEL, "at": int(now if now is not None else time.time()),
                    "summary": read["summary"].strip(), "stands_out": [x.strip() for x in read["stands_out"]],
                    "try_next": [x.strip() for x in read["try_next"]]}
        print(f"read: attempt {attempt} failed the check: {problems}")
        messages += [{"role": "assistant", "content": json.dumps(read, ensure_ascii=False)},
                     {"role": "user", "content": "That answer breaks the rules. Fix exactly these problems and return the full JSON again:\n- "
                      + "\n- ".join(problems)}]
    return None


def read_path(data: Path, date: str) -> Path:
    return data / "reads" / f"{date}.json"


def stored_read(data: Path, day: dict | None) -> dict | None:
    """The stored read for this day, only if it was written from exactly these facts."""
    if not day or not day.get("tcs") or day.get("set_aside"):
        return None  # a day set aside gets no read: its numbers are not my usual play
    p = read_path(data, day["date"])
    if not p.exists():
        return None
    r = json.loads(p.read_text())
    f = facts(day)
    # Checked again on every build, so a read written under an older, looser check is not shown.
    return r if r.get("hash") == facts_hash(f) and not check(r, f) else None


def call_api(ask) -> tuple[dict | None, str | None]:
    """(result of ask(client), None), or (None, what went wrong). An API problem never fails the pipeline."""
    import anthropic

    try:
        return ask(anthropic.Anthropic()), None
    except anthropic.AuthenticationError:
        return None, "the API key was refused: skipped"
    except anthropic.RateLimitError:
        return None, "rate limited: skipped"
    except anthropic.APIStatusError as e:
        return None, f"API error {e.status_code}: skipped"
    except anthropic.APIConnectionError:
        return None, "could not reach the API: skipped"


def run(data: Path, day: dict | None) -> str:
    """The `coach read` command. Returns what it did, for the log."""
    if not day or not day.get("tcs"):
        return "no day to read"
    if day.get("set_aside"):
        return "day set aside: no read"
    if stored_read(data, day):
        return "read is up to date"
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return "no ANTHROPIC_API_KEY: skipped"
    read, error = call_api(lambda client: write_read(day, client))
    if error:
        return error
    if read is None:
        return "no read passed the check: nothing published"
    p = read_path(data, day["date"])
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(read, ensure_ascii=False, indent=1) + "\n")
    return f"wrote {p.name}"
