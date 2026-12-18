"""The Patterns screen (added 2026-12-18, version 2.15.0): which kinds of blunder keep coming back.

Every deep-checked blunder is put through the fixed rules of coach/explain.py
(Stockfish's stored moves and the rules of the board). One blunder can fit
several patterns; about half fit none. Nothing here is a new engine run and
nothing is written by a model.

For each time control, and all together, per pattern:
  x        blunders that fit it, over all games
  recent   the same in the last RECENT_DAYS days (up to the latest game), with the games played
  before   the same before that
  moments  up to EXAMPLES boards: the costliest of the latest EXAMPLES_FROM, one per game
The two periods are shown side by side and are not tested against each other.

card_patterns() gives each card the patterns of its latest occurrence, for the drills.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from .day import PATTERN_TIPS, PATTERNS, _moment
from .explain import explain

RECENT_DAYS = 28
EXAMPLES = 2
EXAMPLES_FROM = 20


def _when(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _kinds(m: dict) -> tuple[list[str], bool]:
    ex = explain(m)
    kinds = [k for k in PATTERNS if k in ex["kinds"]]
    return kinds, "into_capture" in kinds and ex.get("piece") == "queen"


def card_patterns(cards: list[dict], mistakes: list[dict]) -> dict[str, list[str]]:
    """card_id -> patterns of the card's latest occurrence (only cards that fit at least one)."""
    at = {(m["game_id"], m["ply"]): m for m in mistakes if m["source_pass"] == 2}
    out = {}
    for c in cards:
        m = at.get((c["occurrences"][0]["game_id"], c["occurrences"][0]["ply"]))
        kinds = _kinds(m)[0] if m else []
        if kinds:
            out[c["card_id"]] = kinds
    return out


def build_patterns(games: list[dict], mistakes: list[dict]) -> dict | None:
    """`games`: stored analyzed games (ended_at, time_class). `mistakes`: build.derive_mistakes records."""
    if not games:
        return None
    last = max(_when(g["ended_at"]) for g in games)
    cut = last - timedelta(days=RECENT_DAYS)
    blunders = []
    for m in mistakes:
        if m["label"] == "blunder" and m["source_pass"] == 2:
            kinds, queen = _kinds(m)
            blunders.append((m, kinds, queen, _when(m["ended_at"]) > cut))
    out = {"rules": {"recent_days": RECENT_DAYS, "examples_from": EXAMPLES_FROM}, "to": last.date().isoformat(), "tcs": []}
    for tc in ("all", "bullet", "blitz", "rapid"):
        gs = [g for g in games if tc in ("all", g["time_class"])]
        bs = [b for b in blunders if tc in ("all", b[0]["time_class"])]
        if not gs:
            continue
        n_recent = sum(_when(g["ended_at"]) > cut for g in gs)
        counts, recent, queens = Counter(), Counter(), Counter()
        for _, kinds, queen, is_recent in bs:
            counts.update(kinds)
            if is_recent:
                recent.update(kinds)
            queens[is_recent] += queen
        rows = []
        for k in PATTERNS:
            fit = sorted((b[0] for b in bs if k in b[1]), key=lambda m: (m["ended_at"], m["ply"]), reverse=True)[:EXAMPLES_FROM]
            examples, seen = [], set()
            for m in sorted(fit, key=lambda m: -m["drop"]):
                if m["game_id"] not in seen and len(examples) < EXAMPLES:
                    seen.add(m["game_id"])
                    examples.append(_moment(m))
            row = {"id": k, "x": counts[k], "tip": PATTERN_TIPS[k],
                   "recent": {"x": recent[k], "n": n_recent}, "before": {"x": counts[k] - recent[k], "n": len(gs) - n_recent},
                   "moments": examples}
            if k == "into_capture":
                row["queen"] = queens[True] + queens[False]
            rows.append(row)
        rows.sort(key=lambda r: -r["x"])
        out["tcs"].append({"tc": tc, "games": len(gs), "recent_games": n_recent, "blunders": len(bs),
                           "none": sum(not b[1] for b in bs), "rows": rows})
    return out
