"""2026-12-15: the Endgames screen's numbers (coach/endgames.py). Positions here
carry no evaluations (spec 8.5); results and clocks are bare numbers."""
import chess
import pytest

from coach import insights as I
from coach.endgames import _block, _clock_split, _clocks, _moves, _result, kind, stretches


@pytest.mark.parametrize("fen,want", [
    ("4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1", "pawn"),
    ("r3k3/pppp4/8/8/8/8/PPPP4/R3K2R w - - 0 1", "rook"),
    ("2b1k3/pppp4/8/8/8/8/PPPP4/1N2K3 w - - 0 1", "minor"),
    ("r1b1k3/pppp4/8/8/8/8/PPPP4/RN2K3 w - - 0 1", "rook_minor"),
    ("3qk3/pppp4/8/8/8/8/PPPP4/3QK3 w - - 0 1", "queen"),
    ("r2qk3/pppp4/8/8/8/8/PPPP4/R2QK3 w - - 0 1", "queen_plus"),
    ("r1bqk3/pppp4/8/8/8/8/PPPP4/R2QK3 w - - 0 1", None),  # five pieces: not an endgame yet
])
def test_the_type_is_which_pieces_are_left(fen, want):
    assert kind(chess.Board(fen)) == want


def test_the_opening_has_no_endgame():
    assert stretches("e2e4 e7e5 g1f3 b8c6".split()) == []


def test_clock_is_read_from_my_side():
    g = {"clocks": [60, 59, 50, 40], "my_color": "white"}
    assert _clocks(g, 4) == (50, 40) and _clocks(g, 3) == (50, 59)
    assert _clocks({**g, "my_color": "black"}, 4) == (40, 50)
    assert _clocks(g, 1) is None and _clocks({"clocks": None, "my_color": "white"}, 4) is None


def _e(result, worth, mine=(0, 10), theirs=(0, 10), clocks=(30, 30), lot=False):
    return {"id": "x", "tc": "bullet", "result": result, "worth": worth, "lot": lot,
            "mine": list(mine), "theirs": list(theirs), "clocks": clocks}


def test_points_are_set_against_what_the_positions_were_worth():
    r = _result([_e("loss", 60.0)] * 40 + [_e("win", 60.0)] * 20)
    assert (r["n"], r["w"], r["l"], r["score"], r["worth"], r["diff"], r["verdict"]) == (60, 20, 40, 33.3, 60.0, -26.7, "worse")
    assert r["lo"] < r["diff"] < r["hi"] < 0
    assert _result([_e("loss", 60.0)] * (I.MIN_GAMES - 1))["verdict"] == "few"
    assert _result([_e("win", 50.0), _e("loss", 50.0)] * 40)["verdict"] == "unclear"


def test_blunders_are_set_against_the_opponents_in_the_same_endgames():
    m = _moves([_e("win", 50.0, mine=(3, 10), theirs=(1, 10))] * 60)
    assert m["mine"] == {"x": 180, "n": 600} and m["theirs"] == {"x": 60, "n": 600} and m["verdict"] == "worse"
    assert _moves([_e("win", 50.0, mine=(3, 5))] * 60)["verdict"] == "few"  # 300 moves: below the minimum


def test_bands_and_clock_groups_cover_every_game_once():
    es = [_e("win", 75.0), _e("loss", 74.9), _e("draw", 25.0), _e("loss", 24.9, clocks=(10, 12.5), lot=True),
          _e("win", 100.0, clocks=(12.5, 10)), _e("loss", 0.0, clocks=None)]
    assert [(b["id"], b["n"]) for b in _block(es)["bands"]] == [("winning", 2), ("level", 2), ("losing", 2)]
    assert [(c["id"], c["n"], c["lot"]) for c in _clock_split(es)] == [("less", 1, 1), ("same", 3, 0), ("more", 1, 0)]


def test_a_card_gets_the_type_of_the_endgame_its_latest_mistake_was_in(monkeypatch):
    import coach.endgames as E
    monkeypatch.setattr(E, "stretches", lambda moves: [("rook", 60, 70), ("pawn", 71, 90)])
    card = lambda i, g, ply: {"card_id": i, "occurrences": [{"game_id": g, "ply": ply}, {"game_id": "other", "ply": 65}]}  # noqa: E731
    cards = [card("a", "g1", 60), card("b", "g1", 71), card("c", "g1", 59), card("d", "g2", 65)]
    assert E.card_types(cards, [{"id": "g1", "moves": "e2e4"}]) == {"a": "rook", "b": "pawn"}
