"""2026-12-18: the Patterns screen (coach/patterns.py). The pattern rules themselves are
tested in test_explain.py; here they are replaced by a stand-in, so no position is needed."""
import coach.patterns as P


def _m(game, ply, kinds, ended="2026-12-10T12:00:00Z", tc="bullet", drop=40.0, label="blunder", source=2):
    return {"game_id": game, "ply": ply, "kinds": kinds, "ended_at": ended, "time_class": tc, "drop": drop,
            "label": label, "source_pass": source}


def _setup(monkeypatch):
    monkeypatch.setattr(P, "explain", lambda m: {"kinds": m["kinds"], "piece": "queen" if m["ply"] == 7 else "knight"})
    monkeypatch.setattr(P, "_moment", lambda m: {"game": m["game_id"], "drop": m["drop"]})


def test_blunders_are_counted_per_pattern_and_per_period(monkeypatch):
    _setup(monkeypatch)
    games = [{"ended_at": "2026-12-10T12:00:00Z", "time_class": "bullet"}, {"ended_at": "2026-12-09T12:00:00Z", "time_class": "bullet"},
             {"ended_at": "2026-10-01T12:00:00Z", "time_class": "blitz"}]
    ms = [_m("a", 7, ["into_capture"]), _m("a", 9, ["into_capture", "fork"], drop=60.0), _m("b", 5, []),
          _m("c", 3, ["fork"], ended="2026-10-01T12:00:00Z", tc="blitz"),
          _m("a", 11, ["fork"], label="mistake"), _m("a", 13, ["fork"], source=1)]   # not deep-checked blunders: left out
    out = P.build_patterns(games, ms)
    allt = out["tcs"][0]
    assert (allt["tc"], allt["games"], allt["recent_games"], allt["blunders"], allt["none"]) == ("all", 3, 2, 4, 1)
    rows = {r["id"]: r for r in allt["rows"]}
    assert rows["into_capture"]["x"] == 2 and rows["into_capture"]["queen"] == 1
    assert rows["fork"]["recent"] == {"x": 1, "n": 2} and rows["fork"]["before"] == {"x": 1, "n": 1}
    assert [r["x"] for r in allt["rows"]] == sorted((r["x"] for r in allt["rows"]), reverse=True)
    # Examples: the costliest first, one per game.
    assert rows["into_capture"]["moments"] == [{"game": "a", "drop": 60.0}]
    assert [t["tc"] for t in out["tcs"]] == ["all", "bullet", "blitz"] and P.build_patterns([], ms) is None


def test_a_card_gets_the_patterns_of_its_latest_occurrence(monkeypatch):
    _setup(monkeypatch)
    ms = [_m("a", 9, ["fork", "into_capture"]), _m("b", 5, []), _m("c", 3, ["fork"], source=1)]
    card = lambda i, g, ply: {"card_id": i, "occurrences": [{"game_id": g, "ply": ply}]}  # noqa: E731
    got = P.card_patterns([card("x", "a", 9), card("y", "b", 5), card("z", "c", 3), card("w", "gone", 1)], ms)
    assert got == {"x": ["into_capture", "fork"]}   # in the fixed order of the patterns
