"""Turn the coverage template (office hours x spaces x days) into concrete shifts."""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta

from .models import Coverage, Rules, Shift

PERIOD_DAYS = {"weekly": 7, "biweekly": 14}


def split_day(coverage: Coverage, max_shift_hours: float | None = None) -> list[tuple[int, int]]:
    """Split the office day into equal blocks, as (start, end) minutes after open.

    The number of blocks is the one whose average length is closest to
    coverage.target_shift_hours, but never so few that a block would exceed
    max_shift_hours (the hard rule). Boundaries are rounded to round_to_minutes.
    """
    open_min = coverage.open_time.hour * 60 + coverage.open_time.minute
    close_min = coverage.close_time.hour * 60 + coverage.close_time.minute
    span = close_min - open_min
    if span <= 0:
        raise ValueError("coverage: office close time must be after open time")
    target = coverage.target_shift_hours * 60
    if target <= 0:
        raise ValueError("coverage: target_shift_hours must be positive")

    n = max(1, int(span / target + 0.5))  # number of shifts whose average is closest to target
    if max_shift_hours:
        n = max(n, math.ceil(span / (max_shift_hours * 60)))

    step = coverage.round_to_minutes
    cuts = [0] + [int(span * i / n / step + 0.5) * step for i in range(1, n)] + [span]  # round half up
    return [(a, b) for a, b in zip(cuts, cuts[1:]) if b > a]


def period_dates(rules: Rules) -> list[date]:
    if rules.start_date is None:
        raise ValueError("schedule.start_date is required to generate shifts from coverage")
    days = PERIOD_DAYS[rules.period]
    return [rules.start_date + timedelta(days=i) for i in range(days)]


def generate_shifts(rules: Rules) -> list[Shift]:
    coverage = rules.coverage
    if coverage is None:
        return []
    blocks = split_day(coverage, rules.max_shift_length_hours)
    shifts = []
    for day in period_dates(rules):
        if day.weekday() not in coverage.open_days:
            continue
        opening = datetime.combine(day, coverage.open_time)
        for space in coverage.spaces:
            for k, (a, b) in enumerate(blocks, start=1):
                shifts.append(
                    Shift(
                        id=f"{day.isoformat()}-{space.code}{k}",
                        start=opening + timedelta(minutes=a),
                        end=opening + timedelta(minutes=b),
                        location=space.name,
                        headcount=space.headcount,
                        required_roles=space.required_roles,
                    )
                )
    return shifts


def describe_blocks(coverage: Coverage, max_shift_hours: float | None = None) -> list[str]:
    """Human-readable block times, e.g. ["07:30-12:45", "12:45-18:00"]."""
    base = datetime.combine(date(2000, 1, 1), coverage.open_time)
    out = []
    for a, b in split_day(coverage, max_shift_hours):
        s, e = base + timedelta(minutes=a), base + timedelta(minutes=b)
        out.append(f"{s:%H:%M}-{e:%H:%M}")
    return out
