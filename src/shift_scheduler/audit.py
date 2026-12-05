"""Re-check a finished schedule against every hard rule, independently of the model.

The solver should never produce a violation; this is a safety net so a modelling
bug shows up as a loud error instead of a silently broken schedule.
"""

from __future__ import annotations

from collections import defaultdict

from .solver import Result
from .validate import gap_hours, ineligibility_reason, week_key, weekly_cap_hours


def audit(result: Result) -> list[str]:
    data, rules, shifts = result.data, result.rules, result.shifts
    problems = []

    for a in result.assignments:
        if a.staff_id not in data.staff or a.shift_id not in shifts:
            problems.append(f"{a.staff_id} on {a.shift_id}: unknown staff or shift")
            continue
        why = ineligibility_reason(data.staff[a.staff_id], shifts[a.shift_id], data, rules)
        if why:
            problems.append(f"{a.staff_id} on {a.shift_id}: {why}")
        if a.role and not data.staff[a.staff_id].qualifies_for(a.role):
            problems.append(f"{a.staff_id} on {a.shift_id}: covers role {a.role} without qualifying")

    per_shift = defaultdict(list)
    for a in result.assignments:
        per_shift[a.shift_id].append(a)
    for sid, rows in per_shift.items():
        if len({a.staff_id for a in rows}) != len(rows):
            problems.append(f"{sid}: same person assigned twice")
        if len(rows) > shifts[sid].headcount:
            problems.append(f"{sid}: {len(rows)} assigned, headcount is {shifts[sid].headcount}")
    for sid, shift in shifts.items():
        rows = per_shift.get(sid, [])
        short = shift.headcount - len(rows)
        if short != result.headcount_short.get(sid, 0):
            problems.append(f"{sid}: {short} spot(s) short but report says {result.headcount_short.get(sid, 0)}")
        for role, need in shift.required_roles:
            have = sum(1 for a in rows if a.role == role)
            if need - have != result.role_short.get(sid, {}).get(role, 0):
                problems.append(f"{sid}: role {role} short by {need - have} but report disagrees")

    min_rest = rules.min_rest_hours_between_shifts or 0
    for pid in data.staff:
        mine = result.shifts_of(pid)
        for i, a in enumerate(mine):
            for b in mine[i + 1:]:
                gap = gap_hours(a, b)
                if gap < 0:
                    problems.append(f"{pid}: {a.id} and {b.id} overlap")
                elif gap < min_rest:
                    problems.append(f"{pid}: only {gap:g}h rest between {a.id} and {b.id}")
        cap = weekly_cap_hours(data.staff[pid], rules)
        if cap is not None:
            weeks = defaultdict(float)
            for s in mine:
                weeks[week_key(s, rules)] += s.hours
            for wk, hours in weeks.items():
                if hours > cap + 1e-9:
                    problems.append(f"{pid}: {hours:g}h in week of {wk}, cap {cap:g}h")
    return problems
