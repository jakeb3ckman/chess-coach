"""2026-12-16: the AI read on Insights (coach/insight_read.py). No network: a stand-in client."""
import json

from coach.insight_read import MAX_AGE_D, MIN_AGE_H, check, facts, path, run, stored

from .test_read import FakeClient

H = 3600


def _insights(**over):
    line = lambda i, stat, status="shown": {"id": i, "title": f"Title {i}", "stat": stat, "sample": "2,067 games", "status": status, "tip": "Slow down."}  # noqa: E731
    return {"games": 3562, "lines": [line("gifts", "11,589 times; kept it 45.8%"), line("thrown", "799 of 2,067 (39%)"),
                                     line("tilt", "48.4% against 48.6%", "checked")], **over}


def _read(summary="You threw away 799 of 2,067 winning games.", out="You kept 45.8% of 11,589 gifts.", insight="gifts"):
    return {"summary": summary, "stands_out": [{"insight": insight, "text": out}], "try_next": [{"insight": "thrown", "text": "Slow down when you are winning."}]}


def test_insights_without_a_pattern_are_passed_by_title_only():
    f = facts(_insights())
    assert [x["id"] for x in f["insights"]] == ["gifts", "thrown"] and f["no_clear_pattern"] == ["Title tilt"]
    assert "48.4" not in json.dumps(f)


def test_numbers_must_come_from_the_insight_the_point_names():
    f = facts(_insights())
    assert check(_read(), f) == []
    assert check(_read(out="You kept 45.8% of 11589 gifts."), f) == []      # the same number without its comma
    assert "799" in check(_read(out="You missed 799 gifts."), f)[0]          # a real number, from another insight
    assert "589" in check(_read(out="You got 589 gifts."), f)[0]             # part of 11,589 is not a number of its own
    assert "not the id" in check(_read(insight="tilt"), f)[0]
    assert "not all in one insight" in check(_read(summary="You won 45.8% and threw away 799."), f)[0]
    assert check(_read(summary="Over 3,562 games you threw away 799. You kept 45.8% of gifts."), f) == []
    assert "move or square" in check(_read(out="Watch f7."), f)[0]


def test_it_is_written_once_a_day_and_stays_up_in_between(tmp_path, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    a, b = _insights(), _insights(games=3570)
    assert run(tmp_path, {}) == "no insights to read"
    assert run(tmp_path, a) == "no ANTHROPIC_API_KEY: skipped"
    assert run(tmp_path, a, FakeClient(_read()), now=1000 * H) == "wrote insights.json"
    assert run(tmp_path, a, FakeClient(), now=1100 * H) == "up to date"      # same numbers: no call
    assert "waiting" in run(tmp_path, b, FakeClient(), now=1001 * H)          # new games, too soon: no call
    assert stored(tmp_path, b, now=1001 * H)["games"] == 3562                 # the earlier read stays, with its own count
    assert run(tmp_path, b, FakeClient(_read()), now=(1000 + MIN_AGE_H) * H) == "wrote insights.json"
    assert stored(tmp_path, b, now=1021 * H)["games"] == 3570


def test_it_is_taken_down_when_old_changed_or_failing_the_check(tmp_path):
    a = _insights()
    run(tmp_path, a, FakeClient(_read()), now=1000 * H)
    assert stored(tmp_path, a, now=1000 * H + MAX_AGE_D * 24 * H + 1) is None
    fewer = {**a, "lines": a["lines"][1:]}
    assert stored(tmp_path, fewer, now=1001 * H) is None
    r = json.loads(path(tmp_path).read_text())
    r["read"]["summary"] = "You threw away 12 games."
    path(tmp_path).write_text(json.dumps(r))
    assert stored(tmp_path, a, now=1001 * H) is None


def test_a_failed_try_waits_too_and_keeps_the_earlier_read(tmp_path):
    a, b, bad = _insights(), _insights(games=3570), _read(out="You missed 1 in 7.")
    run(tmp_path, a, FakeClient(_read()), now=1000 * H)
    assert "no read passed" in run(tmp_path, b, FakeClient(bad, bad), now=1030 * H)
    assert "waiting" in run(tmp_path, b, FakeClient(), now=1031 * H)
    assert stored(tmp_path, b, now=1031 * H)["games"] == 3562
