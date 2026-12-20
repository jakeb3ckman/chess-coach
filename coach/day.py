"""The Today screen: the latest day with games (added 2026-12-14, version 2.8.0).

Every number comes from stored games and stored Stockfish output, through
insights.load_games and data/derived mistakes. No new engine work. Review data
is not used. Nothing is written by a model: the app turns the fields into fixed
wording, and the tips are the fixed texts of the Insights screen, shown when a
fixed count rule is met (TIP_RULES below).

The day is a calendar day in the configured time zone, the same as the Progress
weeks. For each time control played that day:
  results and rating      start of the day, lowest, highest, now (rated games)
  vs_expected             score minus the score the two ratings predict
  rows                    blunders per 100 moves, winning games won, winning games
                          lost on time: the day against the COMPARE_DAYS days before it
  stages, clock           blunders per 100 moves by move number and by clock left
  types                   deep-checked blunders of each tagged kind
  sittings                one row per session (games 15 minutes apart or less)
  moments                 the day's biggest deep-checked blunders: the position, my
                          move, Stockfish's move and line, and the reply that punishes
One day is a small sample, so nothing here is called better or worse; the
tested comparisons are on the Progress screen.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import timedelta
from zoneinfo import ZoneInfo

import chess

from . import clock as C
from . import insights as I
from .explain import explain
from .trends import STAGES, TYPES

COMPARE_DAYS = 28     # the day is set against the 28 days before it
MOMENTS = 8           # biggest blunders shown
MOMENTS_PER_GAME = 2
LINE_PLIES = 6        # plies of Stockfish's stored line shown per moment
SCORE = {"win": 1.0, "draw": 0.5, "loss": 0.0}

# When a fixed tip is shown. The texts are the Insights tips, unchanged.
TIP_RULES = {
    "danger": {"min_moves": 30, "ratio": 2.0},   # moves 11-20 at least twice the blunder rate of moves 1-10
    "thrown": {"min_lost_on_time": 2},           # winning games lost on time
    "rushing": {"min_blunders": 3},              # blunders when clearly winning with under 10% of the clock
    "tilt": {"min_run": 3},                      # losses in a row in one sitting
}
TIPS = {"danger": I.TIPS["danger"], "thrown": I.TIPS["thrown"], "rushing": C.TIPS["rushing"], "tilt": I.TIPS["tilt"]}

# Patterns among the day's deep-checked blunders (2.9.0): counted by coach/explain.py
# from Stockfish's stored moves and board rules. A pattern's fixed tip is shown
# when the pattern has at least PATTERN_MIN blunders that day.
PATTERN_MIN = 3
PATTERNS = ("into_capture", "bad_capture", "left_hanging", "free_piece", "fork", "missed_mate", "allowed_mate")
PATTERN_TIPS = {
    "into_capture_queen": "Before every queen move, look at the square it lands on: can anything take it there?",
    "into_capture": "Before you let go of a piece, look at the square it lands on: can anything take it there?",
    "bad_capture": "Before you capture, look at what takes back. Don't take a defended piece with a piece worth more.",
    "left_hanging": "When one of your pieces is attacked, deal with that first: move it, defend it, or take the attacker.",
    "free_piece": "Before each move, look for enemy pieces that nothing defends. If you can take one safely, take it.",
    "fork": "Before you move, look at your opponent's checks: does one of them also attack a piece of yours?",
    "missed_mate": "When their king is short of squares, look at every check you have before anything else.",
    "allowed_mate": "Before you move, look at your opponent's checks: is one of them mate, or close to it?",
}


def _und(g: dict, lo: int = 1, hi: int = 10_000) -> list[dict]:
    return [m for m in g["mine"] if I._undecided(m) and lo <= m["n"] <= hi]


def _xn(ms: list[dict]) -> dict:
    return {"x": sum(m["drop"] >= 15 for m in ms), "n": len(ms)}


def _rows(gs: list[dict]) -> dict:
    peak = [g for g in gs if g["_peak"]]
    return {
        "blunders": _xn([m for g in gs for m in _und(g)]),
        "converted": {"x": sum(g["_kind"] == "won" for g in peak), "n": len(peak)},
        "lost_on_time": {"x": sum(g["_kind"] == "lot" for g in peak), "n": len(peak)},
    }


def _band(g: dict, lo: float, hi: float) -> list[dict]:
    return [m for m in _und(g) if m["clk"] is not None and g["base"] and lo <= m["clk"] / g["base"] < hi]


def _san_line(fen: str, uci_line: str | None, plies: int) -> list[str]:
    """SAN of the first plies of a stored engine line (stops at the first move that doesn't fit)."""
    b, out = chess.Board(fen), []
    for u in (uci_line or "").split()[:plies]:
        try:
            mv = chess.Move.from_uci(u)
        except ValueError:
            break
        if mv not in b.legal_moves:
            break
        out.append(b.san(mv))
        b.push(mv)
    return out


def _moment(m: dict) -> dict:
    fen = m["fen_before"]
    ex = explain(m)
    out = {"url": m["url"], "color": m["my_color"], "move": m["move_number"], "fen": fen,
           "played": m["my_move"], "played_san": m["my_move_san"], "best": m["best_move"],
           "line": _san_line(fen, m["best_line"], LINE_PLIES),
           "wb": round(m["win_before"]), "wa": round(m["win_after"]), "drop": round(m["drop"]),
           "tags": [t for t in m["tags"] if t in TYPES], "clk": m["clock_before_s"], "t": int(I._dt(m["ended_at"]).timestamp())}
    for k in ("happened", "better"):
        if ex[k]:
            out[k] = ex[k]
    if m.get("refutation_line"):
        after = chess.Board(fen)
        after.push(chess.Move.from_uci(m["my_move"]))
        out["reply"] = _san_line(after.fen(), m["refutation_line"], 1)
        first = m["refutation_line"].split()[0] if isinstance(m["refutation_line"], str) else m["refutation_line"][0]
        out["reply_uci"] = first  # 2.12.0: for the third arrow on the board
    return out


def build_day(games: list[dict], mistakes: list[dict], settings: dict, aside: frozenset[str] = frozenset()) -> dict | None:
    """`games`: insights.load_games records (analyzed games only), oldest first.
    `aside`: local dates set aside (coach/aside.py). Such a day is still shown, marked;
    it is never among the days before that another day is compared with."""
    if not games:
        return None
    tz = ZoneInfo(settings["insights"]["timezone"])
    I.assign_sessions(games)
    local = lambda g: g["end"].astimezone(tz).date()  # noqa: E731
    date = max(local(g) for g in games)
    first_prev = date - timedelta(days=COMPARE_DAYS)
    for g in games:
        g["_kind"] = C.game_kind(g)
        g["_peak"] = any(m["wa"] >= I.WON for m in g["mine"])
    tagged = defaultdict(Counter)
    by_game = defaultdict(list)
    for m in mistakes:
        if m["label"] == "blunder" and m["source_pass"] == 2:
            for t in m["tags"]:
                tagged[m["game_id"]][t] += 1
            by_game[m["game_id"]].append(m)
    out = {"date": date.isoformat(), "compare_days": COMPARE_DAYS, "tcs": [],
           "rules": {**TIP_RULES, "pattern_min": PATTERN_MIN}, "from": None, "to": None}
    if date.isoformat() in aside:
        out["set_aside"] = True
    todays = [g for g in games if local(g) == date]
    out["from"] = int(min(g["end"] for g in todays).timestamp())
    out["to"] = int(max(g["end"] for g in todays).timestamp())
    for tc in ("bullet", "blitz", "rapid"):
        day = [g for g in todays if g["tc"] == tc]
        if not day:
            continue
        prev = [g for g in games if g["tc"] == tc and first_prev <= local(g) < date and local(g).isoformat() not in aside]
        res = Counter(g["result"] for g in day)
        exp = [g for g in day if g["expected"] is not None]
        ratings = []
        for site in ("chesscom", "lichess"):
            rated = [g for g in day if g["site"] == site and g.get("rated") and g.get("rating")]
            if not rated:
                continue
            # Chess.com stores the rating after each game, Lichess before it (coach/ratings.py).
            earlier = [g for g in games if g["site"] == site and g["tc"] == tc and g.get("rated") and g.get("rating") and g["end"] < rated[0]["end"]]
            start = earlier[-1]["rating"] if site == "chesscom" and earlier else (rated[0]["rating"] if site == "lichess" else None)
            low, high = min(rated, key=lambda g: g["rating"]), max(rated, key=lambda g: g["rating"])
            ratings.append({"site": site, "start": start, "now": rated[-1]["rating"], "games": len(rated),
                            "low": low["rating"], "low_t": int(low["end"].timestamp()),
                            "high": high["rating"], "high_t": int(high["end"].timestamp())})
        rows_d, rows_p = _rows(day), _rows(prev)
        rows = [{"id": k, "day": rows_d[k], "prev": rows_p[k]} for k in ("blunders", "converted", "lost_on_time")]
        stages = [{"id": name, "day": _xn([m for g in day for m in _und(g, lo, hi)]),
                   "prev": _xn([m for g in prev for m in _und(g, lo, hi)])} for name, lo, hi in STAGES]
        bands = [{"id": name, "day": _xn([m for g in day for m in _band(g, lo, hi)]),
                  "prev": _xn([m for g in prev for m in _band(g, lo, hi)])} for name, lo, hi in C.CLOCK_BANDS]
        types = [{"id": t, "day": {"x": sum(tagged[g["id"]][t] for g in day), "n": len(day)},
                  "prev": {"x": sum(tagged[g["id"]][t] for g in prev), "n": len(prev)}} for t in TYPES]
        by_s = defaultdict(list)
        for g in day:
            by_s[g["session"]].append(g)
        sittings, run_max = [], 0
        after_loss = Counter()
        for gs in by_s.values():
            run = 0
            for a, b in zip([None] + gs, gs):
                run = run + 1 if b["result"] == "loss" else 0
                run_max = max(run_max, run)
                if a is not None and a["result"] == "loss":
                    after_loss[b["result"]] += 1
            sittings.append({"from": int(gs[0]["start"].timestamp()), "to": int(gs[-1]["end"].timestamp()), "games": len(gs),
                             "results": "".join({"win": "W", "loss": "L", "draw": "D"}[g["result"]] for g in gs),
                             "blunders": _xn([m for g in gs for m in _und(g)]),
                             "lost_on_time": sum(g["_kind"] == "lot" for g in gs)})
        rush = [m for g in day for m in g["mine"] if m["wb"] >= I.WON and m["clk"] is not None and g["base"]
                and m["clk"] / g["base"] < C.LOW_FRAC]
        rush_x = sum(m["drop"] >= 15 for m in rush)
        tips = []
        s1, s2 = stages[0]["day"], stages[1]["day"]
        r = TIP_RULES["danger"]
        if min(s1["n"], s2["n"]) >= r["min_moves"] and s2["x"] / s2["n"] >= r["ratio"] * s1["x"] / s1["n"] and s2["x"]:
            tips.append({"id": "danger", "text": TIPS["danger"]})
        if rows_d["lost_on_time"]["x"] >= TIP_RULES["thrown"]["min_lost_on_time"]:
            tips.append({"id": "thrown", "text": TIPS["thrown"]})
        if rush_x >= TIP_RULES["rushing"]["min_blunders"]:
            tips.append({"id": "rushing", "text": TIPS["rushing"]})
        if run_max >= TIP_RULES["tilt"]["min_run"]:
            tips.append({"id": "tilt", "text": TIPS["tilt"]})
        cand = sorted((m for g in day for m in by_game[g["id"]]), key=lambda m: (-m["drop"], m["ended_at"], m["ply"]))
        kinds, queens = Counter(), 0
        for m in cand:
            ex = explain(m)
            kinds.update(ex["kinds"])
            queens += "into_capture" in ex["kinds"] and ex.get("piece") == "queen"
        patterns = [{"id": k, "x": kinds[k]} for k in PATTERNS]
        patterns[0]["queen"] = queens
        patterns.append({"id": "winning", "x": sum(m["win_before"] >= I.WON for m in cand)})
        patterns.append({"id": "low_clock", "x": sum(m["clock_before_s"] is not None and m["base_s"] and m["clock_before_s"] / m["base_s"] < C.LOW_FRAC for m in cand)})
        pattern_tips = []
        for k in sorted(PATTERNS, key=lambda k: (-kinds[k], PATTERNS.index(k))):
            if kinds[k] >= PATTERN_MIN:
                tid = "into_capture_queen" if k == "into_capture" and queens >= PATTERN_MIN else k
                pattern_tips.append({"id": tid, "pattern": k, "text": PATTERN_TIPS[tid]})
        moments, per_game = [], Counter()
        for m in cand:
            if per_game[m["game_id"]] >= MOMENTS_PER_GAME:
                continue
            per_game[m["game_id"]] += 1
            moments.append(_moment(m))
            if len(moments) == MOMENTS:
                break
        out["tcs"].append({
            "tc": tc, "games": len(day), "w": res["win"], "l": res["loss"], "d": res["draw"],
            "prev_games": len(prev), "ratings": ratings,
            "vs_expected": {"x": round(sum(SCORE[g["result"]] - g["expected"] for g in exp), 1), "n": len(exp)},
            "prev_vs_expected": {"x": round(sum(SCORE[g["result"]] - g["expected"] for g in prev if g["expected"] is not None), 1),
                                 "n": sum(g["expected"] is not None for g in prev)},
            "rows": rows, "stages": stages, "clock": bands, "types": types, "sittings": sittings,
            "after_loss": {"w": after_loss["win"], "l": after_loss["loss"], "d": after_loss["draw"]},
            "loss_run": run_max, "rush": {"x": rush_x, "n": len(rush)},
            "deep_blunders": sum(len(by_game[g["id"]]) for g in day), "moments": moments, "tips": tips,
            "patterns": patterns, "pattern_tips": pattern_tips[:3],
        })
    for g in games:
        del g["_kind"], g["_peak"]
    return out
