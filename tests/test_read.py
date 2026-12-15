"""2026-12-14: the AI read (coach/read.py). No network: a stand-in client returns
canned answers. What is tested is what the model is given, and the check that
keeps anything not in the facts from being published."""
import json
from types import SimpleNamespace

from coach.read import check, facts, facts_hash, run, stored_read, write_read

XN = lambda x, n: {"x": x, "n": n}  # noqa: E731


def _day():
    moment = {"url": "https://example.test/game/1", "color": "white", "move": 28, "fen": "not sent", "played": "f3d3",
              "played_san": "Qd3", "best": "f3c6", "line": ["Qxc6", "Kf7"], "wb": 98, "wa": 2, "drop": 95,
              "tags": ["hung piece"], "clk": 2.8, "t": 0, "happened": "Their pawn takes your queen on d3.",
              "better": "It takes the queen on c6, which nothing defended."}
    tc = {"tc": "bullet", "games": 38, "w": 25, "l": 13, "d": 0, "prev_games": 239,
          "ratings": [{"site": "chesscom", "start": 339, "now": 435, "games": 38, "low": 307, "low_t": 0, "high": 435, "high_t": 0}],
          "vs_expected": XN(5.6, 38), "prev_vs_expected": XN(-4.1, 239),
          "rows": [{"id": "blunders", "day": XN(94, 497), "prev": XN(582, 3166)},
                   {"id": "converted", "day": XN(18, 25), "prev": XN(79, 148)},
                   {"id": "lost_on_time", "day": XN(4, 25), "prev": XN(35, 148)}],
          "stages": [{"id": "1-10", "day": XN(40, 314), "prev": XN(0, 0)}], "clock": [{"id": "<10%", "day": XN(5, 9), "prev": XN(0, 0)}],
          "types": [], "sittings": [{"from": 0, "to": 0, "games": 3, "results": "LLL", "blunders": XN(3, 30), "lost_on_time": 2}],
          "after_loss": {"w": 9, "l": 2, "d": 0}, "loss_run": 3, "rush": XN(3, 41), "deep_blunders": 138,
          "patterns": [{"id": "into_capture", "x": 24, "queen": 9}, {"id": "free_piece", "x": 39}],
          "moments": [moment, {**moment, "played_san": "Qxd5+", "move": 31}], "tips": [], "pattern_tips": []}
    return {"date": "2026-12-14", "compare_days": 28, "from": 0, "to": 0, "rules": {}, "tcs": [tc]}


GOOD = {"summary": "You won 25 of 38 games and went from 339 to 435. You won 72 percent of your winning games.",
        "stands_out": ["In blunder 1 you played Qd3 and their pawn took your queen on d3.", "9 times you moved your queen to a square where it was taken."],
        "try_next": ["Before a queen move, look at the square it lands on."]}


class FakeClient:
    """Stands in for anthropic.Anthropic(): returns the queued answers in order."""
    def __init__(self, *answers):
        self.answers, self.calls = list(answers), []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))
        self.messages = SimpleNamespace(create=self._create)

    def _create(self, **kw):
        self.calls.append(kw)
        a = self.answers.pop(0)
        stop = "end_turn" if isinstance(a, dict) else a
        content = [SimpleNamespace(type="text", text=json.dumps(a))] if isinstance(a, dict) else []
        return SimpleNamespace(model="m", stop_reason=stop, content=content, usage=SimpleNamespace(input_tokens=1, output_tokens=1))


def test_the_model_is_given_counts_and_rule_built_sentences_but_no_positions_or_links():
    f = facts(_day())
    text = json.dumps(f)
    assert "not sent" not in text and "example.test" not in text and "f3d3" not in text
    tc = f["time_controls"][0]
    assert tc["winning_games"]["won_percent"] == 72 and tc["blunders_per_100_moves"] == {"day": 18.9, "before": 18.4}
    b = tc["biggest_blunders"]
    assert [x["number"] for x in b] == [1, 2] and b[0]["game"] == b[1]["game"] == 1
    assert b[0]["what_happened"] == "Their pawn takes your queen on d3." and b[0]["stockfish_move"] == "Qxc6"
    assert facts_hash(f) == facts_hash(facts(_day())) and len(facts_hash(f)) == 16


def test_check_passes_text_whose_moves_and_numbers_are_all_in_the_facts():
    assert check(GOOD, facts(_day())) == []


def test_check_catches_an_invented_move_square_or_number_and_overlong_text():
    f = facts(_day())
    bad_move = {**GOOD, "summary": "You should have played Nf3 early."}
    assert check(bad_move, f) == ['"Nf3" is a move or square that is not in FACTS']
    bad_square = {**GOOD, "try_next": ["Watch the h7 square."]}
    assert check(bad_square, f) == ['"h7" is a move or square that is not in FACTS']
    bad_number = {**GOOD, "summary": "You won 66 percent of your games."}
    assert check(bad_number, f) == ["the number 66 is not in FACTS"]
    assert check({**GOOD, "summary": "x" * 601}, f) == ["summary is longer than 600 characters"]
    assert check({**GOOD, "try_next": ["a", "b", "c", "d"]}, f) == ["try_next has more than 3 points"]
    assert check({"summary": "", "stands_out": [], "try_next": []}, f) == ["summary is missing"]
    # A move written with its check sign matches the same move without it.
    assert check({**GOOD, "summary": "You played Qxd5 in blunder 2."}, f) == []


def test_a_failed_check_gets_one_retry_with_the_problems_and_then_nothing_is_published():
    bad = {**GOOD, "summary": "You should have played Nf3."}
    c = FakeClient(bad, GOOD)
    r = write_read(_day(), c, now=100)
    assert r["summary"] == GOOD["summary"] and r["hash"] == facts_hash(facts(_day())) and r["at"] == 100
    assert len(c.calls) == 2 and "Nf3" in c.calls[1]["messages"][-1]["content"]
    assert c.calls[0]["output_config"]["format"]["type"] == "json_schema" and c.calls[0]["fallbacks"] == "default"
    assert write_read(_day(), FakeClient(bad, bad)) is None
    assert write_read(_day(), FakeClient("refusal")) is None
    assert write_read(_day(), FakeClient("max_tokens")) is None


def test_a_stored_read_is_used_only_while_the_facts_are_the_same(tmp_path, monkeypatch):
    day = _day()
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert run(tmp_path, day) == "no ANTHROPIC_API_KEY: skipped" and stored_read(tmp_path, day) is None
    assert run(tmp_path, None) == "no day to read"
    read = write_read(day, FakeClient(GOOD), now=100)
    (tmp_path / "reads").mkdir()
    (tmp_path / "reads" / "2026-12-14.json").write_text(json.dumps(read))
    assert stored_read(tmp_path, day)["summary"] == GOOD["summary"]
    assert run(tmp_path, day) == "read is up to date"   # same facts: no second call
    day["tcs"][0]["games"] = 39                          # a new game arrived: the old read is not shown
    assert stored_read(tmp_path, day) is None


def test_claim_words_need_backing_from_the_blunders_the_sentence_names():
    day = _day()
    day["tcs"][0]["moments"][1] = {**day["tcs"][0]["moments"][1], "happened": "Their queen takes your bishop on d3.",
                                   "better": "It takes the queen on c6."}
    f = facts(day)
    ok = {**GOOD, "stands_out": ["In blunder 1 Stockfish took an undefended queen."]}
    assert check(ok, f) == []
    bad = {**GOOD, "stands_out": ["In blunders 1 and 2 Stockfish took an undefended queen."]}
    assert len(check(bad, f)) == 1 and "about blunder 2" in check(bad, f)[0]
    # No blunder named: at least one blunder must back the word.
    assert check({**GOOD, "try_next": ["Look for free pieces first."]}, f) == []
    assert "no blunder in FACTS says so" in check({**GOOD, "try_next": ["Do not leave a piece under attack."]}, f)[0]
    assert "mate in one" in check({**GOOD, "summary": "You won 25 games. In blunder 1 you allowed mate in one."}, f)[0]


def test_a_stored_read_that_fails_todays_check_is_not_shown(tmp_path):
    day = _day()
    read = {**GOOD, "summary": "You allowed a fork in blunder 1.", "hash": facts_hash(facts(day))}
    (tmp_path / "reads").mkdir()
    (tmp_path / "reads" / "2026-12-14.json").write_text(json.dumps(read))
    assert stored_read(tmp_path, day) is None


def test_claims_are_matched_per_clause_so_a_correct_mixed_sentence_passes():
    day = _day()
    day["tcs"][0]["moments"][1] = {**day["tcs"][0]["moments"][1], "happened": None, "better": "Mate in 1: Qxc6#."}
    f = facts(day)
    # Real case, 2026-12-15: blunder 2 is a missed mate, blunder 1 a free piece. Said in two clauses: correct.
    ok = {**GOOD, "stands_out": ["Blunder 2 missed Qxc6, and in blunder 1 Stockfish took a piece that nothing defended."]}
    assert check(ok, f) == []
    # Said about both at once: not backed for blunder 2.
    bad = {**GOOD, "stands_out": ["Blunders 1 and 2 missed a mate or an undefended piece."]}
    assert len(check(bad, f)) == 1 and "about blunder 2" in check(bad, f)[0]
    # A number list with ", and" is not split apart.
    listy = {**GOOD, "stands_out": ["In blunders 1, and 2 Stockfish took an undefended queen."]}
    assert "about blunder 2" in check(listy, f)[0]
