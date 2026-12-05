"""Tiny builders so tests read like scenarios."""

from __future__ import annotations

from datetime import date, datetime, time

from shift_scheduler.models import AvailabilityWindow, Rules, ScheduleInput, Shift, Staff

MONDAY = date(2026, 12, 7)


def t(text: str) -> time:
    return datetime.strptime(text, "%H:%M").time()


def shift(sid: str, day: date, start: str, end: str, headcount: int = 1, roles=(), location: str = "Main") -> Shift:
    return Shift(sid, datetime.combine(day, t(start)), datetime.combine(day, t(end)), location, headcount, tuple(roles))


def person(pid: str, role: str = "staff", skills=(), max_hours=None) -> Staff:
    return Staff(pid, f"{pid} Sample", role, frozenset(skills), max_hours)


def always(pid: str, start: str = "00:00", end: str = "23:59") -> list[AvailabilityWindow]:
    return [AvailabilityWindow(pid, d, t(start), t(end)) for d in range(7)]


def problem(staff, shifts, availability=None, **kw) -> ScheduleInput:
    if availability is None:
        availability = [w for p in staff for w in always(p.id)]
    return ScheduleInput({p.id: p for p in staff}, {s.id: s for s in shifts}, availability, **kw)


def rules(**kw) -> Rules:
    base = dict(min_rest_hours_between_shifts=8, max_shift_length_hours=8, time_limit_seconds=10)
    base.update(kw)
    return Rules(**base)
