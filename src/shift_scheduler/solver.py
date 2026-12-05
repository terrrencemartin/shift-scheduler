"""The assignment model (OR-Tools CP-SAT).

Decision variables
    x[p, s]     1 if person p works shift s (only created for eligible pairs, so
                availability / time off / admin blocks are enforced by construction)
    z[p, s, r]  1 if p fills one of shift s's required-role slots for role r

Hard constraints (never broken)
    - at most `headcount` people per shift
    - each person fills at most one role slot per shift, only if assigned
    - no two shifts for one person that overlap or leave less than min rest
    - per person, per calendar week: hours <= min(global cap, personal cap)

Elastic coverage
    Headcount and role minimums use shortfall variables instead of hard
    equalities, so the model is always feasible. Any shortfall is reported as
    an unfilled-shift conflict with a diagnosis, never hidden.

Objective, solved lexicographically (each stage is fixed before the next):
    1. honor admin "assign" overrides
    2. minimize unfilled headcount + unfilled role slots
    3. weighted soft rules: hours spread (max - min), unhonored preferences,
       back-to-back pairs (rest gap shorter than back_to_back_window_hours)
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from ortools.sat.python import cp_model

from .models import Issue, Override, Rules, ScheduleInput, Shift
from .validate import gap_hours, ineligibility_reason, validate, week_key, weekly_cap_hours


@dataclass
class Assignment:
    staff_id: str
    shift_id: str
    role: str = ""  # the required role this person covers, if any


@dataclass
class OverrideOutcome:
    override: Override
    status: str  # honored | rejected | not_honored | applied (blocks)
    detail: str = ""


@dataclass
class Result:
    data: ScheduleInput
    rules: Rules
    shifts: dict[str, Shift]  # the shifts that were scheduled (valid ones)
    assignments: list[Assignment] = field(default_factory=list)
    headcount_short: dict[str, int] = field(default_factory=dict)
    role_short: dict[str, dict[str, int]] = field(default_factory=dict)
    issues: list[Issue] = field(default_factory=list)
    overrides: list[OverrideOutcome] = field(default_factory=list)
    preferences_honored: int = 0
    preferences_total: int = 0
    back_to_back_count: int = 0
    status: str = ""

    def staff_on(self, shift_id: str) -> list[str]:
        return [a.staff_id for a in self.assignments if a.shift_id == shift_id]

    def shifts_of(self, staff_id: str) -> list[Shift]:
        return sorted((self.shifts[a.shift_id] for a in self.assignments if a.staff_id == staff_id), key=lambda s: s.start)


def _scaled(weight: float) -> int:
    return int(round(weight * 100))


def solve(data: ScheduleInput, rules: Rules) -> Result:
    shifts, issues = validate(data, rules)
    result = Result(data, rules, shifts, issues=issues)
    staff = data.staff

    # ---- eligibility
    reasons: dict[tuple[str, str], str] = {}
    pairs: list[tuple[str, str]] = []
    for p in staff.values():
        for s in shifts.values():
            why = ineligibility_reason(p, s, data, rules)
            if why:
                reasons[(p.id, s.id)] = why
            else:
                pairs.append((p.id, s.id))

    m = cp_model.CpModel()
    x = {k: m.new_bool_var(f"x_{k[0]}_{k[1]}") for k in pairs}
    by_shift: dict[str, list[str]] = defaultdict(list)
    by_staff: dict[str, list[str]] = defaultdict(list)
    for pid, sid in pairs:
        by_shift[sid].append(pid)
        by_staff[pid].append(sid)

    # ---- coverage (elastic)
    z: dict[tuple[str, str, str], cp_model.IntVar] = {}
    short_h: dict[str, cp_model.IntVar] = {}
    short_r: dict[tuple[str, str], cp_model.IntVar] = {}
    for s in shifts.values():
        people = by_shift[s.id]
        m.add(sum(x[(p, s.id)] for p in people) <= s.headcount)
        short_h[s.id] = m.new_int_var(0, s.headcount, f"short_{s.id}")
        m.add(sum(x[(p, s.id)] for p in people) + short_h[s.id] == s.headcount)
        for role, need in s.required_roles:
            qualified = [p for p in people if staff[p].qualifies_for(role)]
            for p in qualified:
                z[(p, s.id, role)] = m.new_bool_var(f"z_{p}_{s.id}_{role}")
            short_r[(s.id, role)] = m.new_int_var(0, need, f"short_{s.id}_{role}")
            m.add(sum(z[(p, s.id, role)] for p in qualified) + short_r[(s.id, role)] == need)
        for p in people:
            slots = [v for (zp, zs, _), v in z.items() if zp == p and zs == s.id]
            if slots:
                m.add(sum(slots) <= x[(p, s.id)])

    # ---- per-person hard rules + back-to-back pairs
    min_rest = rules.min_rest_hours_between_shifts or 0
    b2b_vars = []
    for pid, sids in by_staff.items():
        ordered = sorted(sids, key=lambda sid: shifts[sid].start)
        for i, a in enumerate(ordered):
            for b in ordered[i + 1:]:
                gap = gap_hours(shifts[a], shifts[b])
                if gap < 0 or gap < min_rest:
                    m.add(x[(pid, a)] + x[(pid, b)] <= 1)
                elif gap < rules.back_to_back_window_hours:
                    v = m.new_bool_var(f"b2b_{pid}_{a}_{b}")
                    m.add(v >= x[(pid, a)] + x[(pid, b)] - 1)
                    b2b_vars.append(v)
        cap = weekly_cap_hours(staff[pid], rules)
        if cap is not None:
            weeks: dict = defaultdict(list)
            for sid in sids:
                weeks[week_key(shifts[sid], rules)].append(sid)
            for wsids in weeks.values():
                m.add(sum(shifts[sid].minutes * x[(pid, sid)] for sid in wsids) <= int(cap * 60))

    # ---- overrides
    pins = []
    for o in data.overrides:
        if o.action == "block":
            if o.staff_id in staff and o.shift_id in shifts:
                result.overrides.append(OverrideOutcome(o, "applied", "assignment forbidden"))
            else:
                result.overrides.append(OverrideOutcome(o, "rejected", "unknown staff or shift"))
            continue
        if o.staff_id not in staff or o.shift_id not in shifts:
            detail = "unknown staff" if o.staff_id not in staff else "unknown or unschedulable shift"
            result.overrides.append(OverrideOutcome(o, "rejected", detail))
            issues.append(Issue("error", "override_rejected", f"Assign override rejected: {detail}.", o.shift_id, o.staff_id))
            continue
        key = (o.staff_id, o.shift_id)
        if key not in x:
            detail = f"would break a hard rule ({reasons[key]})"
            result.overrides.append(OverrideOutcome(o, "rejected", detail))
            issues.append(Issue("error", "override_rejected", f"Assign override rejected: {staff[o.staff_id].name} {detail}.", o.shift_id, o.staff_id))
            continue
        pins.append((o, x[key]))

    # ---- objective stages
    stage1 = len(pins) - sum(v for _, v in pins) if pins else 0
    stage2 = sum(short_h.values()) + sum(short_r.values())

    minutes = {pid: sum(shifts[sid].minutes * x[(pid, sid)] for sid in sids) for pid, sids in by_staff.items()}
    soft_terms = []
    if minutes and rules.weight_fair_hours:
        horizon = sum(s.minutes for s in shifts.values())
        hi, lo = m.new_int_var(0, horizon, "max_minutes"), m.new_int_var(0, horizon, "min_minutes")
        for expr in minutes.values():
            m.add(hi >= expr)
            m.add(lo <= expr)
        soft_terms.append(_scaled(rules.weight_fair_hours) * (hi - lo))
    pref_vars = [x[(p.staff_id, p.shift_id)] for p in data.preferences if (p.staff_id, p.shift_id) in x]
    if pref_vars and rules.weight_preferred_shifts:
        soft_terms.append(_scaled(rules.weight_preferred_shifts) * 60 * (len(pref_vars) - sum(pref_vars)))
    if b2b_vars and rules.weight_avoid_back_to_back:
        soft_terms.append(_scaled(rules.weight_avoid_back_to_back) * 60 * sum(b2b_vars))
    stage3 = sum(soft_terms) if soft_terms else 0

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(rules.time_limit_seconds)
    solver.parameters.num_workers = 8
    statuses = []
    for objective in (stage1, stage2, stage3):
        if isinstance(objective, int):  # nothing to optimize at this stage
            continue
        m.minimize(objective)
        status = solver.solve(m)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            # Cannot happen with an elastic model, but never pretend otherwise.
            result.status = solver.status_name(status)
            issues.append(Issue("error", "solver", f"Solver returned {result.status}; no schedule produced."))
            return result
        statuses.append(status)
        best = int(round(solver.objective_value))
        m.add(objective <= best)
        m.clear_hints()
        for v in x.values():
            m.add_hint(v, solver.value(v))
    if not statuses:  # no shifts or nobody eligible: still need one solve for values
        solver.solve(m)
    result.status = "optimal" if all(s == cp_model.OPTIMAL for s in statuses) else "feasible (time limit reached)"

    # ---- read solution
    for (pid, sid), v in x.items():
        if solver.value(v):
            role = next((r for (zp, zs, r), zv in z.items() if zp == pid and zs == sid and solver.value(zv)), "")
            result.assignments.append(Assignment(pid, sid, role))
    result.assignments.sort(key=lambda a: (shifts[a.shift_id].start, a.shift_id, a.role == "", a.staff_id))
    for sid, v in short_h.items():
        if solver.value(v):
            result.headcount_short[sid] = solver.value(v)
    for (sid, role), v in short_r.items():
        if solver.value(v):
            result.role_short.setdefault(sid, {})[role] = solver.value(v)
    result.preferences_total = len(data.preferences)
    result.preferences_honored = sum(solver.value(v) for v in pref_vars)
    result.back_to_back_count = sum(solver.value(v) for v in b2b_vars)

    for o, v in pins:
        if solver.value(v):
            result.overrides.append(OverrideOutcome(o, "honored"))
        else:
            detail = "; ".join(_blockers(result, o.staff_id, shifts[o.shift_id])) or "conflicts with other overrides"
            result.overrides.append(OverrideOutcome(o, "not_honored", detail))
            issues.append(Issue("error", "override_not_honored", f"Assign override not honored: {detail}.", o.shift_id, o.staff_id))

    for p in data.preferences:
        key = (p.staff_id, p.shift_id)
        if key in reasons:
            issues.append(Issue("info", "preference_impossible", f"Preference can't be honored: {reasons[key]}.", p.shift_id, p.staff_id))

    _diagnose_unfilled(result, reasons)
    return result


def _blockers(result: Result, pid: str, shift: Shift) -> list[str]:
    """Hard rules that stop `pid` from also taking `shift`, given the current schedule."""
    rules = result.rules
    out = []
    mine = [s for s in result.shifts_of(pid) if s.id != shift.id]
    for other in mine:
        gap = gap_hours(other, shift)
        if gap < 0:
            out.append(f"overlaps {other.id}")
        elif gap < (rules.min_rest_hours_between_shifts or 0):
            out.append(f"less than {rules.min_rest_hours_between_shifts:g}h rest next to {other.id}")
    cap = weekly_cap_hours(result.data.staff[pid], rules)
    if cap is not None:
        wk = week_key(shift, rules)
        used = sum(s.hours for s in mine if week_key(s, rules) == wk)
        if used + shift.hours > cap:
            out.append(f"would reach {used + shift.hours:g}h, over the {cap:g}h weekly cap")
    return out


def _diagnose_unfilled(result: Result, reasons: dict[tuple[str, str], str]) -> None:
    staff = result.data.staff
    for sid in sorted(set(result.headcount_short) | set(result.role_short), key=lambda i: result.shifts[i].start):
        shift = result.shifts[sid]
        assigned = set(result.staff_on(sid))
        parts = []
        gaps = []
        if result.headcount_short.get(sid):
            gaps.append(f"{result.headcount_short[sid]} of {shift.headcount} spot(s) unfilled")
        for role, n in result.role_short.get(sid, {}).items():
            gaps.append(f"no {role} ({n} needed)")

        for role in [None] + list(result.role_short.get(sid, {})):
            pool = [p for p in staff.values() if role is None or p.qualifies_for(role)]
            label = "staff" if role is None else f"{role}s"
            if role is None and not result.headcount_short.get(sid):
                continue
            eligible = [p for p in pool if (p.id, sid) not in reasons]
            if not eligible:
                counts: dict[str, int] = defaultdict(int)
                for p in pool:
                    counts[reasons[(p.id, sid)]] += 1
                why = ", ".join(f"{n} {r}" for r, n in sorted(counts.items())) or f"no {label} on the roster"
                parts.append(f"No {label} can work it ({why}).")
                continue
            free = [p for p in eligible if p.id not in assigned]
            details = []
            for p in free:
                blocks = _blockers(result, p.id, shift)
                details.append(f"{p.name}: {blocks[0]}" if blocks else f"{p.name}: needed for coverage elsewhere")
            others: dict[str, int] = defaultdict(int)
            for p in pool:
                if (p.id, sid) in reasons:
                    others[reasons[(p.id, sid)]] += 1
            others_text = f" Everyone else: {', '.join(f'{n} {r}' for r, n in sorted(others.items()))}." if others else ""
            if details:
                parts.append(f"{len(eligible)} {label} could work it, but: " + "; ".join(details) + "." + others_text)
            else:
                parts.append(f"Every eligible {label[:-1] if label.endswith('s') else label} is already on this shift.")
        result.issues.append(Issue("error", "unfilled", f"{', '.join(gaps).capitalize()}. " + " ".join(parts), sid))
