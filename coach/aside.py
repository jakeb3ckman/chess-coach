"""Days set aside (2026-12-19): settings [set_aside] days.

A day set aside was not played under normal conditions. Its games stay stored,
analyzed and shown on the Today screen, and their mistakes still become cards.
They are left out of everything that describes how I usually play: Insights,
Progress (also per opening), Patterns, Endgames, and the "days before" that a
later day is compared with. Nothing is deleted, so taking a date off the list
brings its games back at the next build. A date is a local date (settings
[insights] timezone), as everywhere else."""
from __future__ import annotations

from .openings import local_day


def days(settings: dict) -> frozenset[str]:
    return frozenset(settings.get("set_aside", {}).get("days", []))


def split(games: list[dict], settings: dict) -> tuple[set[str], dict | None]:
    """`games`: stored game dicts. Returns (ids of the games set aside, what the
    app says about it: the days that have games, and how many games)."""
    ds = days(settings)
    hit = [(g["id"], local_day(g, settings)) for g in games] if ds else []
    hit = [(i, d) for i, d in hit if d in ds]
    if not hit:
        return set(), None
    return {i for i, _ in hit}, {"days": sorted({d for _, d in hit}), "games": len(hit)}
