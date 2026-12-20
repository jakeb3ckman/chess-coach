"""2026-12-19: days set aside (coach/aside.py)."""
from datetime import datetime, timedelta, timezone

from coach.aside import days, split
from coach.day import build_day
from coach.read import run, stored_read

SETTINGS = {"insights": {"timezone": "America/New_York", "session_gap_min": 15}, "set_aside": {"days": ["2026-12-19"]}}


def test_games_are_set_aside_by_their_local_date():
    games = [{"id": "a", "ended_at": "2026-12-19T23:00:00Z"}, {"id": "b", "ended_at": "2026-12-20T03:00:00Z"},   # 10 pm on the 19th in New York
             {"id": "c", "ended_at": "2026-12-20T15:00:00Z"}, {"id": "d", "ended_at": "2026-12-19T02:00:00Z"}]   # still the 18th there
    assert split(games, SETTINGS) == ({"a", "b"}, {"days": ["2026-12-19"], "games": 2})
    assert split(games, {"insights": SETTINGS["insights"]}) == (set(), None) and days({}) == frozenset()
    assert split(games[2:], SETTINGS) == (set(), None)   # a listed day with no games: nothing to say


def _g(i, end, result="win"):
    end = datetime.fromisoformat(end).replace(tzinfo=timezone.utc)
    mine = [{"i": 2 * n, "n": n, "drop": 0.0, "src": 1, "clk": 50.0, "spent": 1.0, "wb": 50.0, "wa": 50.0} for n in range(1, 21)]
    return {"id": f"g{i}", "tc": "bullet", "base": 60, "inc": 0, "site": "chesscom", "result": result, "termination": "", "expected": 0.5,
            "rating": 400, "rated": True, "end": end, "start": end - timedelta(minutes=2), "mine": mine, "theirs": []}


def test_a_day_set_aside_is_shown_marked_and_is_never_a_day_before():
    games = [_g(1, "2026-12-18T18:00:00"), _g(2, "2026-12-19T18:00:00", "loss"), _g(3, "2026-12-19T18:05:00", "loss")]
    aside = days(SETTINGS)
    d = build_day(games, [], SETTINGS, aside)
    assert d["date"] == "2026-12-19" and d["set_aside"] is True and d["tcs"][0]["games"] == 2
    nxt = build_day(games + [_g(4, "2026-12-20T18:00:00")], [], SETTINGS, aside)
    assert "set_aside" not in nxt and nxt["tcs"][0]["prev_games"] == 1   # the 18th only
    assert build_day(games + [_g(4, "2026-12-20T18:00:00")], [], SETTINGS)["tcs"][0]["prev_games"] == 3


def test_a_day_set_aside_gets_no_read(tmp_path):
    day = {"date": "2026-12-19", "tcs": [{}], "set_aside": True}
    assert run(tmp_path, day) == "day set aside: no read" and stored_read(tmp_path, day) is None
