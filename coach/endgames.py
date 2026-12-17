"""The Endgames screen (added 2026-12-15): which endgames go well and which don't.

Everything is counted from stored games and Stockfish's stored scores. No new
engine work, and nothing is written by a model: the app turns these fields into
fixed wording.

An endgame starts when at most MAX_PIECES queens, rooks, bishops and knights are
left on the board (both sides together). Its type is which of those pieces are
left. A stretch of one type counts from MIN_PLIES half-moves, so a position that
only exists in the middle of a trade is not an endgame of its own. A game counts
once in every type it went through.

For each time control, and all together:
  result     my points per 100 games against what the positions were worth when
             the endgame started (Stockfish's Win%). Between equal players on
             equal clocks this is zero on average, so it can be compared across types.
  bands      the same games split by who stood better at the start
  moves      my blunders per 100 moves against my opponents' in the same endgames.
             Both sides are measured with pass 1 here, because opponents' moves
             never get a deep check.
  clock      the result by who had more time when the endgame started
"""
from __future__ import annotations

import random

import chess

from . import clock as C
from . import insights as I
from .classify import win_pct
from .openings import opp_move_drop

MAX_PIECES = 4
MIN_PLIES = 4
TYPES = ("pawn", "rook", "minor", "rook_minor", "queen", "queen_plus")
BANDS = (("winning", 75.0, 100.1), ("level", 25.0, 75.0), ("losing", -0.1, 25.0))
CLOCK_RATIO = 1.25      # "more time" = at least a quarter more than the other side
SEED = 20261215
EXAMPLES = 2            # boards per type ...
EXAMPLES_FROM = 20      # ... the costliest of this many latest blunders in that type
POINTS = {"win": 100.0, "draw": 50.0, "loss": 0.0}


def kind(b: chess.Board) -> str | None:
    """The endgame type on the board, or None while more than MAX_PIECES pieces are left."""
    q, r = chess.popcount(b.queens), chess.popcount(b.rooks)
    m = chess.popcount(b.bishops | b.knights)
    if q + r + m > MAX_PIECES:
        return None
    if q:
        return "queen_plus" if r or m else "queen"
    if r:
        return "rook_minor" if m else "rook"
    return "minor" if m else "pawn"


def stretches(moves: list[str]) -> list[tuple[str, int, int]]:
    """(type, first ply, last ply) for each endgame stretch; a ply is the position before that half-move."""
    b, runs = chess.Board(), []
    for i in range(len(moves) + 1):
        k = kind(b)
        if runs and runs[-1][0] == k:
            runs[-1][2] = i
        else:
            runs.append([k, i, i])
        if i < len(moves):
            b.push_uci(moves[i])
    return [(k, a, z) for k, a, z in runs if k and z - a >= MIN_PLIES]


def card_types(cards: list[dict], games) -> dict[str, str]:
    """card_id -> endgame type, for cards whose latest occurrence was inside an endgame (the drill)."""
    at: dict[str, list[dict]] = {}
    for c in cards:
        at.setdefault(c["occurrences"][0]["game_id"], []).append(c)
    out = {}
    for g in games:
        if g["id"] in at:
            runs = stretches(g["moves"].split())
            for c in at[g["id"]]:
                t = next((t for t, a, z in runs if a <= c["occurrences"][0]["ply"] <= z), None)
                if t:
                    out[c["card_id"]] = t
    return out


def _clocks(g: dict, i: int) -> tuple[float, float] | None:
    """(mine, theirs) in seconds at the position before ply i."""
    c = g.get("clocks") or []
    if i < 2 or i - 1 >= len(c) or c[i - 1] is None or c[i - 2] is None:
        return None
    my_parity = 0 if g["my_color"] == "white" else 1
    return (c[i - 1], c[i - 2]) if (i - 1) % 2 == my_parity else (c[i - 2], c[i - 1])


def _entry(g: dict, p1: list, runs: list[tuple[str, int, int]]) -> dict:
    """One game's numbers over the given stretches."""
    me = g["my_color"]
    opp = "black" if me == "white" else "white"
    par = 0 if me == "white" else 1
    moves = g["moves"].split()
    mine, theirs = [0, 0], [0, 0]
    for _, a, z in runs:
        for i in range(a, min(z + 1, len(moves))):
            who, box = (me, mine) if i % 2 == par else (opp, theirs)
            if I.UNDECIDED[0] <= win_pct(p1[i][0], who) <= I.UNDECIDED[1]:
                box[0] += opp_move_drop(i, moves[i], who, p1) >= 15
                box[1] += 1
    start = runs[0][1]
    return {"id": g["id"], "tc": g["time_class"], "result": g["my_result"], "worth": win_pct(p1[start][0], me),
            "lot": C.lost_on_time({"result": g["my_result"], "termination": g["termination"]}),
            "mine": mine, "theirs": theirs, "clocks": _clocks(g, start)}


def _interval(stat, n: int) -> tuple[float, float]:
    """95% interval of stat(indexes), resampling whole games."""
    rng = random.Random(SEED)
    vs = sorted(v for v in (stat(rng.choices(range(n), k=n)) for _ in range(I.BOOT)) if v is not None)
    return (vs[int(0.025 * len(vs))], vs[int(0.975 * len(vs)) - 1]) if vs else (0.0, 0.0)


def _verdict(lo: float, hi: float, higher_is_better: bool) -> str:
    if lo <= 0 <= hi:
        return "unclear"
    return "better" if (lo > 0) == higher_is_better else "worse"


def _result(es: list[dict]) -> dict:
    """Record, score, worth and the difference; a verdict only from MIN_GAMES games."""
    n = len(es)
    out = {"n": n, "w": sum(e["result"] == "win" for e in es), "d": sum(e["result"] == "draw" for e in es),
           "l": sum(e["result"] == "loss" for e in es), "verdict": "few"}
    if not n:
        return out
    ds = [POINTS[e["result"]] - e["worth"] for e in es]
    out["score"] = round(sum(POINTS[e["result"]] for e in es) / n, 1)
    out["worth"] = round(sum(e["worth"] for e in es) / n, 1)
    out["diff"] = round(sum(ds) / n, 1)
    if n >= I.MIN_GAMES:
        lo, hi = _interval(lambda ix: sum(ds[i] for i in ix) / len(ix), n)
        out["lo"], out["hi"] = round(lo, 1), round(hi, 1)
        out["verdict"] = _verdict(out["lo"], out["hi"], True)
    return out


def _moves(es: list[dict]) -> dict:
    def pool(ix, side):
        n = sum(es[i][side][1] for i in ix)
        return 100 * sum(es[i][side][0] for i in ix) / n if n else None

    def gap(ix):
        a, b = pool(ix, "mine"), pool(ix, "theirs")
        return None if a is None or b is None else a - b

    out = {s: {"x": sum(e[s][0] for e in es), "n": sum(e[s][1] for e in es)} for s in ("mine", "theirs")}
    out["verdict"] = "few"
    if len(es) >= I.MIN_GAMES and min(out["mine"]["n"], out["theirs"]["n"]) >= I.MIN_MOVES:
        lo, hi = _interval(gap, len(es))
        out["lo"], out["hi"] = round(lo, 1), round(hi, 1)
        out["verdict"] = _verdict(out["lo"], out["hi"], False)
    return out


def _clock_split(es: list[dict]) -> list[dict]:
    groups: dict[str, list[dict]] = {"less": [], "same": [], "more": []}
    for e in es:
        if e["clocks"]:
            me, opp = e["clocks"]
            groups["more" if me >= CLOCK_RATIO * opp else "less" if opp >= CLOCK_RATIO * me else "same"].append(e)
    return [{"id": k, "lot": sum(e["lot"] for e in v), **_result(v)} for k, v in groups.items()]


def _block(es: list[dict]) -> dict:
    return {**_result(es), "lot": sum(e["lot"] for e in es), "moves": _moves(es),
            "bands": [{"id": k, **{f: v for f, v in _result([e for e in es if lo <= e["worth"] < hi]).items()
                                   if f in ("n", "w", "d", "l", "score")}} for k, lo, hi in BANDS]}


def build_endgames(games, mistakes: list[dict]) -> dict:
    """`games`: (stored game, stored analysis) pairs, analyzed games only."""
    from .day import _moment
    whole, by_type = [], {t: [] for t in TYPES}
    plies: dict[str, list] = {}
    played = {"all": 0, "bullet": 0, "blitz": 0, "rapid": 0}
    for g, a in games:
        played["all"] += 1
        if g["time_class"] in played:
            played[g["time_class"]] += 1
        runs = stretches(g["moves"].split())
        if not runs:
            continue
        plies[g["id"]] = runs
        whole.append(_entry(g, a["p1"], runs))
        for t in {r[0] for r in runs}:
            by_type[t].append(_entry(g, a["p1"], [r for r in runs if r[0] == t]))
    blunders: dict[str, list[dict]] = {t: [] for t in TYPES}
    for m in mistakes:
        if m["label"] == "blunder" and m["source_pass"] == 2:
            for t, a, z in plies.get(m["game_id"], ()):
                if a <= m["ply"] <= z:
                    blunders[t].append(m)
    out = {"rules": {"pieces": MAX_PIECES, "plies": MIN_PLIES, "min_games": I.MIN_GAMES, "min_moves": I.MIN_MOVES,
                     "clock_ratio": CLOCK_RATIO, "examples_from": EXAMPLES_FROM}, "tcs": []}
    for tc in played:
        pick = lambda es: es if tc == "all" else [e for e in es if e["tc"] == tc]  # noqa: B023, E731
        es = pick(whole)
        if not es:
            continue
        types = []
        for t in TYPES:
            ts = pick(by_type[t])
            if not ts:
                continue
            latest = sorted((m for m in blunders[t] if tc in ("all", m["time_class"])),
                            key=lambda m: (m["ended_at"], m["ply"]), reverse=True)[:EXAMPLES_FROM]
            examples, seen = [], set()
            for m in sorted(latest, key=lambda m: -m["drop"]):
                if m["game_id"] not in seen and len(examples) < EXAMPLES:
                    seen.add(m["game_id"])
                    examples.append(_moment(m))
            types.append({"id": t, **_block(ts), "moments": examples})
        out["tcs"].append({"tc": tc, "played": played[tc], **_block(es), "clock": _clock_split(es), "types": types})
    return out
