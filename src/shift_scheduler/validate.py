"""Input checks and per-pair eligibility.

validate() returns the shifts that are safe to schedule plus Issues for anything
it had to set aside. Nothing is dropped silently: every exclusion is reported.
"""

from __future__ import annotations

from .coverage import PERIOD_DAYS
from .models import Issue, Rules, ScheduleInput, Shift, Staff


def validate(data: ScheduleInput, rules: Rules) -> tuple[dict[str, Shift], list[Issue]]:
    issues: list[Issue] = []
    usable: dict[str, Shift] = {}

    for shift in data.shifts.values():
        if shift.end <= shift.start:
            issues.append(Issue("error", "invalid_shift", "Shift ends before it starts (overnight shifts are not supported yet); not scheduled.", shift.id))
            continue
        if rules.max_shift_length_hours and shift.hours > rules.max_shift_length_hours:
            issues.append(Issue("error", "shift_too_long", f"Shift is {shift.hours:g}h, longer than the {rules.max_shift_length_hours:g}h maximum; not scheduled. Split it into shorter shifts.", shift.id))
            continue
        if shift.headcount < 1:
            issues.append(Issue("error", "invalid_shift", "Headcount must be at least 1; not scheduled.", shift.id))
            continue
        role_total = sum(n for _, n in shift.required_roles)
        if role_total > shift.headcount:
            issues.append(Issue("error", "invalid_shift", f"Requires {role_total} role slots but headcount is only {shift.headcount}; not scheduled.", shift.id))
            continue
        usable[shift.id] = shift

    if usable:
        days = sorted({s.day for s in usable.values()})
        span = (days[-1] - days[0]).days + 1
        if span > PERIOD_DAYS[rules.period]:
            issues.append(Issue("warning", "period", f"Shifts span {span} days but the period is {rules.period}; max hours are still enforced per calendar week."))

    known_shift_ids = set(data.shifts)
    with_availability = {w.staff_id for w in data.availability}
    for label, rows in (
        ("availability", data.availability),
        ("time off", data.time_off),
        ("preferences", data.preferences),
        ("overrides", data.overrides),
    ):
        for sid in sorted({r.staff_id for r in rows} - set(data.staff)):
            issues.append(Issue("warning", "unknown_staff", f"{label} lists unknown staff_id {sid}; ignored.", staff_id=sid))
    for label, rows in (("preferences", data.preferences), ("overrides", data.overrides)):
        for r in rows:
            if r.shift_id not in known_shift_ids:
                issues.append(Issue("warning", "unknown_shift", f"{label} refers to unknown shift {r.shift_id}; ignored.", r.shift_id, r.staff_id))
    for sid in sorted(set(data.staff) - with_availability):
        issues.append(Issue("warning", "no_availability", f"{data.staff[sid].name} has no availability rows, so cannot be scheduled.", staff_id=sid))
    for w in data.availability:
        if w.end <= w.start:
            issues.append(Issue("warning", "invalid_availability", "Availability window ends before it starts; ignored.", staff_id=w.staff_id))

    return usable, issues


def ineligibility_reason(staff: Staff, shift: Shift, data: ScheduleInput, rules: Rules) -> str | None:
    """Why this person can never work this shift (regardless of other assignments), or None."""
    for o in data.overrides:
        if o.action == "block" and o.staff_id == staff.id and o.shift_id == shift.id:
            return "blocked by admin override"
    for t in data.time_off:
        if t.staff_id == staff.id and t.covers(shift.day):
            return "time off"
    if rules.respect_availability:
        fits = any(
            w.staff_id == staff.id
            and w.weekday == shift.day.weekday()
            and w.start <= shift.start.time()
            and shift.end.time() <= w.end
            for w in data.availability
        )
        if not fits:
            return "not available"
    limit = weekly_cap_hours(staff, rules)
    if limit is not None and shift.hours > limit:
        return f"shift longer than weekly cap ({limit:g}h)"
    return None


def weekly_cap_hours(staff: Staff, rules: Rules) -> float | None:
    caps = [c for c in (rules.max_hours_per_week, staff.max_hours_per_week) if c is not None]
    return min(caps) if caps else None


def week_key(shift: Shift, rules: Rules):
    """The first day of the calendar week (per week_starts_on) containing the shift."""
    from datetime import timedelta

    offset = (shift.day.weekday() - rules.week_starts_on) % 7
    return shift.day - timedelta(days=offset)


def gap_hours(a: Shift, b: Shift) -> float:
    """Hours between two shifts (negative when they overlap)."""
    first, second = (a, b) if a.start <= b.start else (b, a)
    return (second.start - first.end).total_seconds() / 3600
