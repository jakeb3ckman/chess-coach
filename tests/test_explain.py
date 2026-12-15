"""2026-12-14: the plain-language lines (coach/explain.py). The positions here
carry no evaluations (spec 8.5): each rule is a board fact about a move that is
given, so the test only needs the position and the moves."""
from coach.explain import explain


def _m(fen, mine, best, best_line=None, reply_line=None):
    return {"fen_before": fen, "my_move": mine, "best_move": best, "best_line": best_line or best, "refutation_line": reply_line}


def test_a_piece_moved_to_a_square_where_it_is_taken_and_a_free_capture_missed():
    e = explain(_m("6k1/6pp/2q5/p7/2p5/2P2Q2/P1P3PP/6K1 w - - 0 1", "f3d3", "f3c6", reply_line="c4d3"))
    assert e["happened"] == "Their pawn takes your queen on d3."
    assert e["better"] == "It takes the queen on c6, which nothing defended."
    assert e["kinds"] == ["into_capture", "free_piece"] and e["piece"] == "queen"


def test_taking_a_defended_piece_with_a_bigger_one():
    e = explain(_m("8/5Q2/2k5/pp1b4/8/n7/5PPP/6K1 w - - 0 1", "f7d5", "f7e8", "f7e8 c6c5 e8e7 c5c4 e7a3", "c6d5"))
    assert e["happened"] == "You took the bishop on d5 with your queen, and their king takes it back. That gives a queen for a bishop."
    assert e["better"] == "A check. Stockfish's line then takes the knight on a3 (Qxa3)."
    assert e["kinds"] == ["into_capture", "bad_capture"]


def test_an_even_exchange_is_described_but_is_not_counted_as_a_piece_given_away():
    # 1.e4 d5 2.exd5 Qxd5: pawn takes pawn, queen takes back.
    e = explain(_m("rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "e4d5", "b1c3", reply_line="d8d5"))
    assert e["happened"] == "You took the pawn on d5 with your pawn, and their queen takes it back."
    assert e["kinds"] == [] and e["better"] is None


def test_mates_missed_and_allowed():
    # Back rank: Rd1+ Qe1 Rxe1#.
    e = explain(_m("3r2k1/2p2pbp/2b1p1p1/2B1N3/p7/P1Q1P3/5PPP/6K1 b - - 0 1", "c6d5", "d8d1", "d8d1 c3e1 d1e1", "c5d4"))
    assert e["better"] == "Mate in 2: Rd1+ Qe1 Rxe1#." and "missed_mate" in e["kinds"]
    # Fool's mate: 1.f3 e5 2.g4 allows Qh4#.
    e = explain(_m("rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2", "g2g4", "e2e4", reply_line="d8h4"))
    assert e["happened"] == "It allows mate in one: Qh4#." and e["kinds"] == ["allowed_mate"]


def test_a_check_that_also_attacks_a_piece():
    e = explain(_m("r1b1k2r/pp1pb1pp/1p6/2P5/1n6/1P2QP2/P5PP/R3KB1R w KQkq - 0 1", "f1b5", "e1c1", reply_line="b4c2"))
    assert e["happened"] == "It allows Nc2+: check, and the same knight attacks your queen on e3."
    assert e["kinds"] == ["fork"]


def test_a_piece_that_was_already_attacked():
    e = explain(_m("r1br2k1/2p2pbp/4p1p1/2B1N3/p7/P1n1P3/2Q2PPP/R5K1 b - - 0 1", "c8d7", "g7e5", reply_line="c2c3"))
    assert e["happened"] == "Their queen takes your knight on c3. It was already attacked before your move."
    assert e["better"] == "It takes the knight on e5, which nothing defended."
    assert e["kinds"] == ["left_hanging", "free_piece"]


def test_a_rule_that_does_not_fit_says_nothing():
    start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    assert explain(_m(start, "e2e4", "d2d4", "d2d4 d7d5", "e7e5 g1f3")) == {"happened": None, "better": None, "kinds": [], "piece": "pawn"}
    # A move or a line that is not legal in the position: nothing, never an error.
    assert explain(_m(start, "e2e5", "d2d4"))["happened"] is None
    assert explain(_m(start, "e2e4", "d2d5", reply_line="zz"))["better"] is None
