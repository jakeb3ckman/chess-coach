"""Am I improving? The Progress screen (added 2026-12-10).

Every number comes from stored games and stored Stockfish output, through
insights.load_games and data/derived mistakes (for the mistake types). No new
engine work. Review data is not used: nothing here knows what was trained.

For each time control, games before the training start date (settings
[progress] training_start) against games since:
  measures   blunders per 100 moves, Win% lost per move, score against the
             rating-expected score, winning games won, winning games lost on time
  stages     blunders per 100 moves by move number
  types      blunders of each tagged type per 100 games
  months     the last months, one row each
  weeks      the last 8 calendar weeks, one row each
Same standards as the Insights lines: a comparison is made only with at least
MIN_GAMES games since the start (and MIN_MOVES moves or MIN_EVENTS winning
games where the measure is a rate of those); it is called better or worse only
when the 95% interval of the difference (resampling whole games) excludes
zero. Otherwise the counts are shown with "no clear change" or "not enough
games yet". The app turns the fields into fixed wording; nothing is written
by a model.
"""
from __future__ import annotations

import random
from collections import Counter, defaultdict
from datetime import timedelta
from zoneinfo import ZoneInfo

from . import insights as I
from .clock import game_kind

TCS = ("bullet", "blitz", "rapid")
STAGES = [("1-10", 1, 10), ("11-20", 11, 20), ("21-30", 21, 30), ("31+", 31, 10_000)]
TYPES = ["hung piece", "loses material", "missed winning capture", "mate", "allowed mate", "thrown win"]
MONTHS = 6
WEEKS = 8             # week by week: the last 8 calendar weeks (Monday to Sunday, local time)
SEED = 20261210
SCORE = {"win": 1.0, "draw": 0.5, "loss": 0.0}


def _pooled(xs: list[tuple[float, float]]) -> float:
    n = sum(x[1] for x in xs)
    return sum(x[0] for x in xs) / n if n else 0.0


def boot_diff(since: list[tuple[float, float]], before: list[tuple[float, float]]) -> tuple[float, float, float]:
    """since - before of a pooled rate (sum of x / sum of n, one (x, n) pair per
    game), with a 95% interval from resampling whole games."""
    rng = random.Random(SEED)
    d0 = _pooled(since) - _pooled(before)
    ds = sorted(_pooled(rng.choices(since, k=len(since))) - _pooled(rng.choices(before, k=len(before)))
                for _ in range(I.BOOT))
    return d0, ds[int(0.025 * I.BOOT)], ds[int(0.975 * I.BOOT) - 1]


def _side(xs: list[tuple[float, float]], scale: float, nd: int) -> dict:
    return {"v": round(scale * _pooled(xs), nd) if xs and sum(x[1] for x in xs) else None,
            "x": round(sum(x[0] for x in xs), 1), "n": int(sum(x[1] for x in xs)), "games": len(xs)}


def compare(before: list[tuple[float, float]], since: list[tuple[float, float]], *, lower_is_better: bool,
            scale: float = 100, nd: int = 1, enough: bool) -> dict:
    """One before/since comparison. `enough`: the sample rule for this measure."""
    out = {"before": _side(before, scale, nd), "since": _side(since, scale, nd), "verdict": "few"}
    if not enough or not before or not sum(x[1] for x in before) or not sum(x[1] for x in since):
        return out
    d, lo, hi = boot_diff(since, before)
    out.update(diff=round(scale * d, nd), lo=round(scale * lo, nd), hi=round(scale * hi, nd))
    # The verdict uses the numbers as shown, so "+0.0 to +0.4" is never called clear.
    if out["lo"] > 0 or out["hi"] < 0:
        up = out["lo"] > 0
        out["verdict"] = "better" if up != lower_is_better else "worse"
    else:
        out["verdict"] = "unclear"
    return out


def _moves(g: dict, lo: int = 1, hi: int = 10_000) -> list[dict]:
    return [m for m in g["mine"] if I._undecided(m) and lo <= m["n"] <= hi]


def _blunders(gs: list[dict], lo: int = 1, hi: int = 10_000) -> list[tuple[float, float]]:
    out = []
    for g in gs:
        ms = _moves(g, lo, hi)
        if ms:
            out.append((sum(m["drop"] >= 15 for m in ms), len(ms)))
    return out


def _lost(gs: list[dict]) -> list[tuple[float, float]]:
    out = []
    for g in gs:
        ms = _moves(g)
        if ms:
            out.append((sum(m["drop"] for m in ms), len(ms)))
    return out


def _resid(gs: list[dict]) -> list[tuple[float, float]]:
    return [(SCORE[g["result"]] - g["expected"], 1) for g in gs if g["expected"] is not None]


def _winning(gs: list[dict], kind: str) -> list[tuple[float, float]]:
    return [(1 if g["_kind"] == kind else 0, 1) for g in gs if g["_peak"]]


def build_progress(games: list[dict], mistakes: list[dict], settings: dict) -> dict:
    tz = ZoneInfo(settings["insights"]["timezone"])
    start = settings["progress"]["training_start"]
    day = lambda g: g["end"].astimezone(tz).date()  # noqa: E731
    tagged = defaultdict(Counter)  # game id -> blunders of each type (deep-checked)
    for m in mistakes:
        if m["label"] == "blunder" and m["source_pass"] == 2:
            for t in m["tags"]:
                tagged[m["game_id"]][t] += 1
    for g in games:
        g["_day"] = day(g).isoformat()
        g["_kind"] = game_kind(g)
        g["_peak"] = any(m["wa"] >= I.WON for m in g["mine"])
    latest = max((day(g) for g in games), default=None)
    week = (latest - timedelta(days=6)).isoformat() if latest else ""
    out = {"start": start, "updated": latest.isoformat() if latest else None, "games": len(games),
           "games_since": sum(g["_day"] >= start for g in games), "games_7d": sum(g["_day"] >= week for g in games),
           "min": {"games": I.MIN_GAMES, "moves": I.MIN_MOVES, "events": I.MIN_EVENTS}, "tcs": []}
    for tc in TCS:
        gs = [g for g in games if g["tc"] == tc]
        if not gs:
            continue
        b = [g for g in gs if g["_day"] < start]
        s = [g for g in gs if g["_day"] >= start]
        ok = len(s) >= I.MIN_GAMES and len(b) >= I.MIN_GAMES
        bl_b, bl_s = _blunders(b), _blunders(s)
        ok_moves = ok and sum(x[1] for x in bl_s) >= I.MIN_MOVES
        wb_, ws_ = _winning(b, "won"), _winning(s, "won")
        ok_win = ok and len(ws_) >= I.MIN_EVENTS and len(wb_) >= I.MIN_EVENTS
        measures = [
            {"id": "blunders", **compare(bl_b, bl_s, lower_is_better=True, enough=ok_moves)},
            {"id": "lost", **compare(_lost(b), _lost(s), lower_is_better=True, scale=1, nd=2, enough=ok_moves)},
            {"id": "vs_rating", **compare(_resid(b), _resid(s), lower_is_better=False, enough=ok)},
            {"id": "converted", **compare(wb_, ws_, lower_is_better=False, enough=ok_win)},
            {"id": "lost_on_time", **compare(_winning(b, "lot"), _winning(s, "lot"), lower_is_better=True, enough=ok_win)},
        ]
        stages = []
        for name, lo, hi in STAGES:
            xb, xs = _blunders(b, lo, hi), _blunders(s, lo, hi)
            stages.append({"id": name, **compare(xb, xs, lower_is_better=True,
                                                 enough=ok and sum(x[1] for x in xs) >= I.MIN_MOVES)})
        types = []
        for t in TYPES:
            xb = [(tagged[g["id"]][t], 1) for g in b]
            xs = [(tagged[g["id"]][t], 1) for g in s]
            types.append({"id": t, **compare(xb, xs, lower_is_better=True,
                                             enough=ok and sum(x[0] for x in xs) + sum(x[0] for x in xb) >= I.MIN_EVENTS)})
        by_month = defaultdict(list)
        for g in gs:
            by_month[g["_day"][:7]].append(g)
        months = []
        for mth in sorted(by_month)[-MONTHS:]:
            mg = by_month[mth]
            bl, rs = _blunders(mg), _resid(mg)
            enough = len(mg) >= I.MIN_GAMES
            months.append({"month": mth, "games": len(mg), "enough": enough,
                           "blunders": round(100 * _pooled(bl), 1) if enough else None,
                           "lost": round(_pooled(_lost(mg)), 2) if enough else None,
                           "vs_rating": round(100 * _pooled(rs), 1) if enough and rs else None})
        # Week by week: every one of the last WEEKS calendar weeks up to the latest
        # game of any time control, so a week without games shows as a gap. The
        # two move rates are filled in from MIN_MOVES moves, the score against
        # the rating from MIN_GAMES games (the Insights standards).
        by_week = defaultdict(list)
        for g in gs:
            d = day(g)
            by_week[(d - timedelta(days=d.weekday())).isoformat()].append(g)
        weeks = []
        monday = latest - timedelta(days=latest.weekday())
        for k in range(WEEKS - 1, -1, -1):
            wk = (monday - timedelta(days=7 * k)).isoformat()
            wg = by_week.get(wk, [])
            bl, rs = _blunders(wg), _resid(wg)
            n_moves = int(sum(x[1] for x in bl))
            weeks.append({"week": wk, "games": len(wg), "moves": n_moves,
                          "blunders": round(100 * _pooled(bl), 1) if n_moves >= I.MIN_MOVES else None,
                          "lost": round(_pooled(_lost(wg)), 2) if n_moves >= I.MIN_MOVES else None,
                          "vs_rating": round(100 * _pooled(rs), 1) if len(rs) >= I.MIN_GAMES else None})
        out["tcs"].append({"tc": tc, "before_games": len(b), "since_games": len(s), "enough": ok,
                           "measures": measures, "stages": stages, "types": types, "months": months, "weeks": weeks})
    for g in games:
        for k in ("_day", "_kind", "_peak"):
            del g[k]
    return out
