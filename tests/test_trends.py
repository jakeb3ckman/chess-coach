"""2026-12-10: the Progress screen's numbers (coach/trends.py) and the lists of
games that reached a card's position (build.cards_seen). Bare numbers and move
lists only, no positions with evaluations (spec 8.5)."""
from datetime import datetime, timezone

import chess

from coach.build import cards_seen
from coach.trends import build_progress, compare

SETTINGS = {"insights": {"timezone": "America/New_York"}, "progress": {"training_start": "2026-11-14"}}


def _m(n, drop=0.0, wb=50.0, wa=50.0):
    return {"i": 2 * (n - 1), "n": n, "drop": drop, "src": 1, "clk": 60.0, "spent": 1.0, "wb": wb, "wa": wa}


def _g(i, day, tc="bullet", result="win", blunders=0, moves=20, expected=0.5, term="x", peak=False):
    mine = [_m(n, drop=20.0 if n <= blunders else 0.0, wa=95.0 if peak and n == moves else 50.0) for n in range(1, moves + 1)]
    return {"id": f"g{i}", "tc": tc, "result": result, "termination": term, "expected": expected,
            "end": datetime.fromisoformat(day + "T18:00:00").replace(tzinfo=timezone.utc), "mine": mine}


def test_compare_says_better_or_worse_only_when_the_interval_leaves_out_zero():
    before = [(4, 20)] * 200                       # 20 per 100
    clearly_fewer = [(1, 20)] * 60 + [(2, 20)] * 60
    c = compare(before, clearly_fewer, lower_is_better=True, enough=True)
    assert c["before"]["v"] == 20.0 and c["since"]["v"] == 7.5 and c["verdict"] == "better" and c["hi"] < 0
    assert compare(before, clearly_fewer, lower_is_better=False, enough=True)["verdict"] == "worse"
    same = [(4, 20), (3, 20), (5, 20)] * 30
    assert compare(before + same, same, lower_is_better=True, enough=True)["verdict"] == "unclear"
    # Not enough behind it: counts only, no difference, no verdict.
    few = compare(before, clearly_fewer[:10], lower_is_better=True, enough=False)
    assert few["verdict"] == "few" and "diff" not in few and few["since"] == {"v": 5.0, "x": 10, "n": 200, "games": 10}
    assert compare(before, [], lower_is_better=True, enough=True)["verdict"] == "few"


def test_progress_splits_games_at_the_start_date_in_local_time_and_per_time_control():
    games = [_g(i, "2026-10-%02d" % (1 + i % 28), blunders=4) for i in range(120)]
    games += [_g(200 + i, "2026-11-%02d" % (15 + i % 15), blunders=1) for i in range(60)]
    # 01:00 UTC on the 14th is still the 13th in New York: a "before" game.
    late = _g(900, "2026-11-14", blunders=4)
    late["end"] = datetime(2026, 11, 14, 1, 0, tzinfo=timezone.utc)
    games += [late] + [_g(300 + i, "2026-11-20", tc="blitz") for i in range(5)]
    p = build_progress(games, [], SETTINGS)
    assert p["start"] == "2026-11-14" and p["updated"] == "2026-11-29" and p["games"] == 186 and p["games_since"] == 65
    bullet, blitz = p["tcs"]
    assert (bullet["tc"], bullet["before_games"], bullet["since_games"], bullet["enough"]) == ("bullet", 121, 60, True)
    bl = bullet["measures"][0]
    assert bl["id"] == "blunders" and bl["before"]["v"] == 20.0 and bl["since"]["v"] == 5.0 and bl["verdict"] == "better"
    assert bl["since"] == {"v": 5.0, "x": 60, "n": 1200, "games": 60}
    # Stage rows: all blunders sit in moves 1-10; moves 11-20 have none on either side.
    assert bullet["stages"][0]["verdict"] == "better" and bullet["stages"][1]["since"]["x"] == 0
    assert bullet["stages"][2]["verdict"] == "few"  # no moves 21-30 at all
    # 5 blitz games since: counts shown, nothing compared.
    assert blitz["enough"] is False and all(m["verdict"] == "few" for m in blitz["measures"] + blitz["stages"] + blitz["types"])
    assert blitz["measures"][0]["since"]["games"] == 5
    # Months: filled in only from 50 games.
    assert [(m["month"], m["games"], m["enough"]) for m in bullet["months"]] == [("2026-10", 120, True), ("2026-11", 61, True)]
    assert blitz["months"] == [{"month": "2026-11", "games": 5, "enough": False, "blunders": None, "lost": None, "vs_rating": None}]
    # Weeks: the last 8 calendar weeks (Monday first) up to the latest game, gaps included.
    wk = bullet["weeks"]
    assert [w["week"] for w in wk] == ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09",
                                       "2026-11-16", "2026-11-23"]
    assert sum(w["games"] for w in wk) == sum(1 for g in games if g["tc"] == "bullet" and "2026-10-05" <= g["end"].date().isoformat() <= "2026-11-29")
    assert wk[4] == {"week": "2026-11-02", "games": 0, "moves": 0, "blunders": None, "lost": None, "vs_rating": None}
    # 2026-11-23..29: 4 games a day = 28 games, 560 moves: the move rates are filled in (500+ moves), the rating score is not (under 50 games).
    assert (wk[7]["games"], wk[7]["moves"], wk[7]["blunders"], wk[7]["lost"], wk[7]["vs_rating"]) == (28, 560, 5.0, 1.0, None)
    assert blitz["weeks"][6]["games"] == 5 and blitz["weeks"][6]["blunders"] is None
    assert "_day" not in games[0]  # the game records are left as they were


def test_winning_games_and_blunder_kinds_are_counted_per_game():
    def won(i, day, result, term="x"):
        return _g(i, day, result=result, term=term, peak=True)
    before = [won(i, "2026-10-05", "win") for i in range(40)] + [won(100 + i, "2026-10-06", "loss", "opp won on time") for i in range(20)]
    since = [won(200 + i, "2026-11-20", "win") for i in range(54)] + [won(300 + i, "2026-11-21", "loss", "opp won on time") for i in range(6)]
    mistakes = [{"game_id": f"g{i}", "label": "blunder", "source_pass": 2, "tags": ["hung piece"]} for i in range(40)]
    mistakes += [{"game_id": "g200", "label": "blunder", "source_pass": 2, "tags": ["hung piece", "loses material"]},
                 {"game_id": "g201", "label": "mistake", "source_pass": 2, "tags": ["hung piece"]},   # not a blunder
                 {"game_id": "g202", "label": "blunder", "source_pass": 1, "tags": ["hung piece"]}]   # not deep-checked
    p = build_progress(before + since, mistakes, SETTINGS)["tcs"][0]
    by = {m["id"]: m for m in p["measures"]}
    assert by["converted"]["before"] == {"v": 66.7, "x": 40, "n": 60, "games": 60} and by["converted"]["since"]["v"] == 90.0
    assert by["converted"]["verdict"] == "better" and by["lost_on_time"]["since"]["v"] == 10.0 and by["lost_on_time"]["verdict"] == "better"
    hung = next(t for t in p["types"] if t["id"] == "hung piece")
    assert hung["before"]["x"] == 40 and hung["since"]["x"] == 1 and hung["since"]["v"] == 1.7 and hung["verdict"] == "better"


def test_cards_seen_lists_every_game_that_reached_the_position():
    # A real position reached by real moves (1.e4 e5 2.Nf3), no evaluation attached.
    b = chess.Board()
    for u in ("e2e4", "e7e5", "g1f3"):
        b.push_uci(u)
    card = {"card_id": "c1", "fen": b.fen(), "solution_uci": "b8c6", "occurrences": [{"my_move": "f7f6"}]}
    d4 = chess.Board()
    d4.push_uci("d2d4")
    other = {"card_id": "c2", "fen": d4.fen(), "solution_uci": "d7d5", "occurrences": [{"my_move": "g8h6"}]}

    def game(day, moves, color="black"):
        return {"my_color": color, "moves": moves, "ended_at": day + "T20:00:00Z"}
    games = [game("2026-10-02", "e2e4 e7e5 g1f3 f7f6"), game("2026-11-20", "e2e4 e7e5 g1f3 b8c6 f1b5"),
             game("2026-12-01", "e2e4 e7e5 g1f3 d7d6"),
             game("2026-12-02", "d2d4 d7d5"),                            # c2's position, reached once: not listed
             game("2026-12-04", "e2e4 e7e5 g1f3 b8c6", color="white")]  # I'm White: not my move there
    # 03:00 UTC is the evening before in New York.
    games[2]["ended_at"] = "2026-12-02T03:00:00Z"
    seen = cards_seen([card, other], games, SETTINGS)
    assert seen == {"c1": [["2026-10-02", "o"], ["2026-11-20", "r"], ["2026-12-01", "x"]]}


def test_latest_session_and_game_times_for_the_recent_games_sets():
    from coach.build import epoch, latest_session
    from coach.insights import assign_sessions
    assert epoch("1970-01-02T00:00:00Z") == 86400

    def g(start, end):
        s = datetime.fromisoformat(start).replace(tzinfo=timezone.utc)
        e = datetime.fromisoformat(end).replace(tzinfo=timezone.utc)
        return {"start": s, "end": e}
    games = [g("2026-12-11T20:00:00", "2026-12-11T20:05:00"),
             g("2026-12-12T16:00:00", "2026-12-12T16:03:00"),   # the latest session starts here ...
             g("2026-12-12T16:10:00", "2026-12-12T16:14:00"),   # ... 7 minutes after the previous game ended
             g("2026-12-12T16:20:00", "2026-12-12T16:22:00")]
    assign_sessions(games)
    s = latest_session(games)
    assert s == {"from": epoch("2026-12-12T16:03:00Z"), "to": epoch("2026-12-12T16:22:00Z"), "games": 3}
    assert latest_session([]) is None
    # A game more than 15 minutes after the last one is a session of its own.
    games.append(g("2026-12-12T17:00:00", "2026-12-12T17:02:00"))
    assign_sessions(games)
    assert latest_session(games)["games"] == 1
