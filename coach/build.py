"""Derive mistakes and cards from stored games + analysis (no engine calls).

Everything here is rebuilt from scratch on every run, so changing a card
setting never needs re-analysis.
"""
from __future__ import annotations

import hashlib
import json

from pathlib import Path

import chess

from .classify import card_exclusions, label, win_pct
from .tags import TAG_ORDER, eval_text, tags_for
from .insights import build_insights, load_games
from .openings import build_openings
from .store import Store


def derive_mistakes(game: dict, analysis: dict, settings: dict, refutation: dict | None = None) -> list[dict]:
    labels, cards = settings["labels"], settings["cards"]
    me = game["my_color"]
    my_parity = 0 if me == "white" else 1
    moves = game["moves"].split()
    clocks = game.get("clocks") or [None] * len(moves)
    p1, pv1, p2 = analysis["p1"], analysis.get("pv1", {}), analysis.get("p2", {})
    refs = (refutation or {}).get("after", {})
    board = chess.Board()
    out = []
    for i, mv in enumerate(moves):
        if i % 2 == my_parity:
            deep = p2.get(str(i))
            if deep and deep["lines"]:
                lines = deep["lines"]
                best_score, best_line = lines[0][0], lines[0][2]
                after_score = deep["after"]
                source = 2
                gap = (win_pct(lines[0][0], me) - win_pct(lines[1][0], me)) if len(lines) > 1 else None
            else:
                best_score, best_line = p1[i][0], pv1.get(str(i), p1[i][1] or "")
                after_score = p1[i + 1][0]
                source, gap = 1, None
            best_move = best_line.split()[0] if best_line else p1[i][1]
            wb, wa = win_pct(best_score, me), win_pct(after_score, me)
            drop = 0.0 if mv == best_move else max(0.0, wb - wa)
            lab = label(drop, labels)
            if lab is not None:
                clk_after = clocks[i] if i < len(clocks) else None
                if i >= 2:
                    clk_before = clocks[i - 2]
                else:
                    clk_before = float(game["base_s"])
                spent = None
                if clk_before is not None and clk_after is not None:
                    spent = round(max(0.0, clk_before - clk_after + game["inc_s"]), 1)
                m = {
                    "game_id": game["id"],
                    "url": game["url"],
                    "site": game["site"],
                    "ended_at": game["ended_at"],
                    "time_class": game["time_class"],
                    "base_s": game["base_s"],
                    "inc_s": game["inc_s"],
                    "my_color": me,
                    "ply": i,
                    "move_number": i // 2 + 1,
                    "fen_before": board.fen(),
                    "position_key": board.epd(),
                    "my_move": mv,
                    "prev_move": moves[i - 1] if i > 0 else None,
                    "my_move_san": board.san(chess.Move.from_uci(mv)),
                    "best_move": best_move,
                    "best_line": best_line,
                    "score_before": best_score,
                    "score_after": after_score,
                    "win_before": round(wb, 1),
                    "win_after": round(wa, 1),
                    "drop": round(drop, 1),
                    "label": lab,
                    "second_best_gap": round(gap, 1) if gap is not None else None,
                    "clock_before_s": clk_before,
                    "time_spent_s": spent,
                    "source_pass": source,
                }
                ref = refs.get(str(i)) if source == 2 else None
                m["refutation_line"] = ref[2] if ref else None
                m["refutation_score"] = ref[0] if ref else None
                # The refutation pass repeats the stored 'after' search exactly.
                m["refutation_matches"] = (ref[0] == after_score) if ref else None
                m["excluded_by"] = card_exclusions(m, cards)
                m["tags"] = tags_for(m, cards)
                out.append(m)
        board.push_uci(mv)
    return out


def build_cards(mistakes: list[dict]) -> list[dict]:
    groups: dict[str, list[dict]] = {}
    for m in mistakes:
        if not m["excluded_by"]:
            groups.setdefault(m["position_key"], []).append(m)
    cards = []
    for key, occ in groups.items():
        occ.sort(key=lambda m: m["ended_at"], reverse=True)
        latest = occ[0]
        solutions = {m["best_move"] for m in occ}
        cards.append({
            "card_id": hashlib.sha1(f"{key}|{latest['best_move']}".encode()).hexdigest()[:12],
            "deck": "tactics",
            "fen": latest["fen_before"],
            "solution_uci": latest["best_move"],
            "engine_line": latest["best_line"],
            "my_color": latest["my_color"],
            "prev_move": latest["prev_move"],
            "occurrences": [{"game_id": m["game_id"], "url": m["url"], "ply": m["ply"],
                             "my_move": m["my_move"], "drop": m["drop"], "label": m["label"],
                             "time_class": m["time_class"], "ended_at": m["ended_at"]} for m in occ],
            "n_occurrences": len(occ),
            "latest_at": latest["ended_at"],
            "max_drop": max(m["drop"] for m in occ),
            "solution_conflict": len(solutions) > 1,
            "tags": [t for t in TAG_ORDER if any(t in m["tags"] for m in occ)],
            "best_score": latest["score_before"],
            "game": {k: latest[k] for k in ("my_move", "score_after", "refutation_line", "refutation_score",
                                             "win_before", "win_after", "drop", "move_number")},
        })
    return order_new_cards(cards)


def cards_seen(cards: list[dict], games, settings: dict) -> dict[str, list]:
    """For each tactics card whose exact position came up in more than one game:
    every game that reached it, as [local date, what I played] (r = the card's
    solution, o = a move I lost with there before, x = another move). From the
    stored moves only. The app sets these against the day the card was first
    trained; that day is review data and never leaves the device."""
    from .openings import local_day
    by_epd = {chess.Board(c["fen"]).epd(): c for c in cards}
    old = {c["card_id"]: {o["my_move"] for o in c["occurrences"]} for c in cards}
    seen: dict[str, list] = {}
    for g in games:
        b = chess.Board()
        par = 0 if g["my_color"] == "white" else 1
        for i, mv in enumerate(g["moves"].split()):
            if i % 2 == par:
                c = by_epd.get(b.epd())
                if c is not None:
                    kind = "r" if mv == c["solution_uci"] else "o" if mv in old[c["card_id"]] else "x"
                    seen.setdefault(c["card_id"], []).append([local_day(g, settings), kind])
            b.push_uci(mv)
    return {k: sorted(v) for k, v in seen.items() if len(v) > 1}


def order_new_cards(cards: list[dict]) -> list[dict]:
    """Approved order: occurrences, then recency, then drop size (all descending)."""
    return sorted(cards, key=lambda c: (c["n_occurrences"], c["latest_at"], c["max_drop"]), reverse=True)


def game_link(occ: dict, my_color: str) -> str:
    """Link to the original game. Lichess can open at the move (the anchor is the
    number of half-moves played, so #ply shows the position before my move)."""
    if occ["url"].startswith("https://lichess.org/"):
        return f"{occ['url']}/{my_color}#{occ['ply']}"
    return occ["url"]


APP_CARDS_FORMAT = 2


def epoch(ended_at: str) -> int:
    """A game's end time as seconds since 1970 (UTC), for the app's recent-games sets."""
    from datetime import datetime
    return int(datetime.fromisoformat(ended_at.replace("Z", "+00:00")).timestamp())


def latest_session(loaded: list[dict]) -> dict | None:
    """The most recent session of analyzed games (the Insights rule: each game
    starts no more than 15 minutes after the previous one ended): when its first
    and last game ended, and how many games. `loaded`: insights.load_games
    records after build_insights numbered their sessions."""
    if not loaded:
        return None
    last = max(loaded, key=lambda g: g["end"])
    gs = [g for g in loaded if g["session"] == last["session"]]
    return {"from": int(min(g["end"] for g in gs).timestamp()), "to": int(last["end"].timestamp()), "games": len(gs)}


def app_cards(cards: list[dict]) -> dict:
    """The only card file the app downloads: just what a card needs, in the
    approved new-card order (list order = introduction order)."""
    return {
        "format": APP_CARDS_FORMAT,
        "cards": [{
            "id": c["card_id"],
            "deck": c["deck"],
            "fen": c["fen"],
            "solution": c["solution_uci"],
            "line": c["engine_line"],
            "color": c["my_color"],
            "prev": c["prev_move"],
            "tags": c["tags"],
            "best_eval": eval_text(c["best_score"], c["my_color"]),
            "game": {
                "move": c["game"]["my_move"],
                "eval": eval_text(c["game"]["score_after"], c["my_color"]),
                "refutation": c["game"]["refutation_line"],
                "win_before": c["game"]["win_before"],
                "win_after": c["game"]["win_after"],
                "move_number": c["game"]["move_number"],
            },
            "occ": [{"link": game_link(o, c["my_color"]), "site": o["game_id"].split(":")[0],
                     "move": o["my_move"], "drop": o["drop"], "label": o["label"],
                     "tc": o["time_class"], "at": o["ended_at"][:10], "t": epoch(o["ended_at"])} for o in c["occurrences"]],
        } for c in cards],
    }


def build_all(store: Store, settings: dict, app_out=None) -> dict:
    mistakes, n_games, n_analyzed = [], 0, 0
    for g in store.iter_games():
        n_games += 1
        a = store.load_analysis(g)
        if a is None:
            continue
        n_analyzed += 1
        mistakes.extend(derive_mistakes(g, a, settings, store.load_refutation(g)))
    cards = build_cards(mistakes)
    store.derived.mkdir(parents=True, exist_ok=True)
    with open(store.derived / "mistakes.jsonl", "w") as f:
        for m in mistakes:
            f.write(json.dumps(m, separators=(",", ":")) + "\n")
    Store.write_json_atomic(store.derived / "cards.json", cards)
    # Phase 3: the Openings and Insights screens, and leak cards (deck 'opening').
    tactic_epds = {chess.Board(c["fen"]).epd() for c in cards}
    analyzed = [g for g in store.iter_games() if store.has_analysis(g)]
    # Days set aside: out of everything that describes my usual play; still on Today and still cards.
    from .aside import days as aside_days, split as aside_split
    aside, aside_note = aside_split(analyzed, settings)
    for g in analyzed:
        g["_aside"] = g["id"] in aside
    usual = [g for g in analyzed if not g["_aside"]]
    usual_mistakes = [m for m in mistakes if m["game_id"] not in aside]
    openings, leak_cards = build_openings(analyzed, store.data, settings, tactic_epds)
    loaded = load_games(store)
    usual_loaded = [g for g in loaded if g["id"] not in aside]
    insights = build_insights(usual_loaded, usual_mistakes, settings)
    from .trends import build_progress
    insights["progress"] = build_progress(usual_loaded, usual_mistakes, settings)
    from .day import build_day
    insights["day"] = build_day(loaded, mistakes, settings, aside_days(settings))  # the Today screen
    from .endgames import build_endgames
    insights["endgames"] = build_endgames(((g, store.load_analysis(g)) for g in usual), usual_mistakes)  # the Endgames screen
    from .patterns import build_patterns, card_patterns
    insights["patterns"] = build_patterns(usual, usual_mistakes)  # the Patterns screen
    if aside_note:
        insights["set_aside"] = aside_note
        for k in ("progress", "endgames", "patterns"):
            if insights.get(k):
                insights[k]["set_aside"] = aside_note
        openings.get("progress", {})["set_aside"] = aside_note
    from .read import stored_read
    read = stored_read(store.data, insights["day"])  # AI-written, shown only with the facts it was written from
    if read:
        insights["day"]["read"] = {k: read[k] for k in ("summary", "stands_out", "try_next", "model", "at")}
    from .insight_read import stored as stored_insight_read
    insight_read = stored_insight_read(store.data, insights)  # AI-written, at most once a day
    if insight_read:
        insights["read"] = insight_read
    if "progress" in openings:  # rating lines use every stored game, analyzed or not
        from .ratings import rating_lines
        openings["progress"]["ratings"] = rating_lines(list(store.iter_games()), settings)
    Store.write_json_atomic(store.derived / "openings.json", openings)
    Store.write_json_atomic(store.derived / "insights.json", insights)
    if app_out is not None:
        app = app_cards(cards)
        # Each card carries the opening group of the game it came from (latest
        # occurrence), so the app can count card statuses per opening.
        group_of = {g["id"]: g.get("_group") for g in analyzed}
        seen = cards_seen(cards, store.iter_games(), settings)
        from .endgames import card_types
        end = card_types(cards, analyzed)  # the endgame drill
        pats = card_patterns(cards, mistakes)  # the pattern drills
        for c, ac in zip(cards, app["cards"]):
            ac["opening"] = group_of.get(c["occurrences"][0]["game_id"])
            if c["card_id"] in seen:
                ac["seen"] = seen[c["card_id"]]
            if c["card_id"] in end:
                ac["end"] = end[c["card_id"]]
            if c["card_id"] in pats:
                ac["pat"] = pats[c["card_id"]]
        app["cards"] = leak_cards + app["cards"]  # leak cards first; the app takes at most 3 new ones a day
        # For the recent-games sets: the end of the latest analyzed game, and the latest session.
        app["games_to"] = max((epoch(g["ended_at"]) for g in analyzed), default=None)
        app["latest_session"] = latest_session(loaded)
        app["opening_rules"] = {k: settings["openings"][k] for k in ("right_within", "playable_within", "leak_cards_per_day")}
        Store.write_json_atomic(Path(app_out), app)
        Store.write_json_atomic(Path(app_out).with_name("app-openings.json"), openings)
        Store.write_json_atomic(Path(app_out).with_name("app-insights.json"), insights)
    return {"games": n_games, "analyzed": n_analyzed, "mistakes": len(mistakes), "cards": len(cards),
            "leaks": len(openings["leaks"]), "leak_cards": len(leak_cards),
            "insight_lines": sum(1 for x in insights["lines"] if x["status"] == "shown")}
