"""2026-12-14: the Today screen's numbers (coach/day.py). Bare numbers and move
lists only, no positions with evaluations (spec 8.5): the moments are built
from stored mistake records and are checked on the real data, not here."""
from datetime import datetime, timedelta, timezone

import chess

from coach.day import COMPARE_DAYS, TIPS, _san_line, build_day
from coach import insights as I
from coach import clock as C

SETTINGS = {"insights": {"timezone": "America/New_York"}}


def _m(n, drop=0.0, wb=50.0, wa=50.0, clk=50.0):
    return {"i": 2 * (n - 1), "n": n, "drop": drop, "src": 1, "clk": clk, "spent": 1.0, "wb": wb, "wa": wa}


def _g(i, end, result="win", tc="bullet", late_blunders=0, peak=False, term="x", rating=400, site="chesscom", minutes=1):
    """20 of my moves; `late_blunders` of moves 11-20 lose 20 Win%."""
    mine = [_m(n, drop=20.0 if 11 <= n < 11 + late_blunders else 0.0, wa=95.0 if peak and n == 20 else 50.0) for n in range(1, 21)]
    end = datetime.fromisoformat(end).replace(tzinfo=timezone.utc)
    return {"id": f"g{i}", "tc": tc, "base": 60, "inc": 0, "site": site, "result": result, "termination": term, "expected": 0.5,
            "rating": rating, "rated": True, "end": end, "start": end - timedelta(minutes=minutes), "mine": mine, "theirs": []}


def test_no_games_no_day():
    assert build_day([], [], SETTINGS) is None


def test_the_day_is_the_latest_local_day_and_is_set_against_the_days_before_it():
    prev = [_g(i, "2026-12-%02dT18:00:00" % (1 + i % 10), result="loss", late_blunders=2) for i in range(40)]
    old = [_g(100, "2026-10-01T18:00:00", late_blunders=10)]  # outside the 28 days: not compared
    # 03:00 UTC on the 15th is still the 14th in New York.
    day = [_g(200, "2026-12-14T15:00:00", result="loss", rating=390, late_blunders=1),
           _g(201, "2026-12-14T15:03:00", result="loss", rating=380, late_blunders=1),
           _g(202, "2026-12-14T15:06:00", result="loss", rating=370, peak=True, term="x won on time"),
           _g(203, "2026-12-14T15:09:00", result="win", rating=380, peak=True),
           _g(204, "2026-12-15T03:00:00", result="win", rating=395, peak=True),
           _g(205, "2026-12-14T20:00:00", result="win", tc="blitz")]
    games = sorted(old + prev + day, key=lambda g: g["start"])
    d = build_day(games, [], SETTINGS)
    assert d["date"] == "2026-12-14" and d["compare_days"] == COMPARE_DAYS == 28
    bullet, blitz = d["tcs"]
    assert (bullet["tc"], bullet["games"], bullet["w"], bullet["l"], bullet["prev_games"]) == ("bullet", 5, 2, 3, 40)
    assert (blitz["tc"], blitz["games"]) == ("blitz", 1)
    rows = {r["id"]: r for r in bullet["rows"]}
    assert rows["blunders"]["day"] == {"x": 2, "n": 100} and rows["blunders"]["prev"] == {"x": 80, "n": 800}
    assert rows["converted"]["day"] == {"x": 2, "n": 3} and rows["lost_on_time"]["day"] == {"x": 1, "n": 3}
    stages = {s["id"]: s["day"] for s in bullet["stages"]}
    assert stages["1-10"] == {"x": 0, "n": 50} and stages["11-20"] == {"x": 2, "n": 50}
    # Chess.com stores the rating after each game: the day starts at the rating after the game before it.
    assert bullet["ratings"] == [{"site": "chesscom", "start": 400, "now": 395, "games": 5, "low": 370,
                                  "low_t": int(day[2]["end"].timestamp()), "high": 395, "high_t": int(day[4]["end"].timestamp())}]
    # Two sittings: four games three minutes apart, then one hours later.
    assert [(s["games"], s["results"]) for s in bullet["sittings"]] == [(4, "LLLW"), (1, "W")]
    assert bullet["loss_run"] == 3 and bullet["after_loss"] == {"w": 1, "l": 2, "d": 0}
    assert bullet["vs_expected"] == {"x": -0.5, "n": 5}
    assert bullet["moments"] == [] and bullet["deep_blunders"] == 0
    # Internal marks are removed again; the games can be used by the other builders.
    assert all("_kind" not in g and "_peak" not in g for g in games)


def test_tips_are_the_fixed_insights_texts_and_appear_only_when_their_count_rule_is_met():
    assert TIPS == {"danger": I.TIPS["danger"], "thrown": I.TIPS["thrown"], "rushing": C.TIPS["rushing"], "tilt": I.TIPS["tilt"]}
    quiet = [_g(i, "2026-12-14T%02d:00:00" % (10 + i), result="win" if i % 2 else "loss") for i in range(6)]
    assert build_day(quiet, [], SETTINGS)["tcs"][0]["tips"] == []
    # Three losses in a row in one sitting, two of them won positions lost on time,
    # and every blunder after move 10 (2 games x 10 moves each side = 30+ moves per stage needs 3 games).
    rough = [_g(i, "2026-12-14T15:%02d:00" % (3 * i), result="loss", late_blunders=3, peak=True, term="x won on time") for i in range(3)]
    tips = build_day(rough, [], SETTINGS)["tcs"][0]["tips"]
    assert [t["id"] for t in tips] == ["danger", "thrown", "tilt"]
    assert all(t["text"] == TIPS[t["id"]] for t in tips)
    # "Rushing": blunders in clearly winning positions with under 10% of the clock left.
    g = _g(9, "2026-12-14T15:00:00")
    g["mine"] += [_m(21 + k, drop=30.0, wb=95.0, wa=60.0, clk=3.0) for k in range(3)]
    t = build_day([g], [], SETTINGS)["tcs"][0]
    assert t["rush"] == {"x": 3, "n": 3} and [x["id"] for x in t["tips"]] == ["rushing"]


def test_engine_lines_are_written_in_san_and_stop_at_a_move_that_does_not_fit():
    start = chess.STARTING_FEN
    assert _san_line(start, "e2e4 e7e5 g1f3 b8c6", 3) == ["e4", "e5", "Nf3"]
    assert _san_line(start, "e2e4 e2e4", 6) == ["e4"]
    assert _san_line(start, None, 6) == []
