"""Write the schedule (by shift, by person), the conflict report and a printable Markdown view."""

from __future__ import annotations

import csv
from collections import defaultdict
from pathlib import Path

from .solver import Result
from .validate import week_key

SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}


def by_shift_rows(result: Result) -> list[dict]:
    staff = result.data.staff
    rows = []
    for s in sorted(result.shifts.values(), key=lambda s: (s.start, s.location, s.id)):
        people = result.staff_on(s.id)
        short = result.headcount_short.get(s.id, 0)
        role_short = result.role_short.get(s.id, {})
        rows.append({
            "shift_id": s.id,
            "date": s.day.isoformat(),
            "weekday": s.start.strftime("%A"),
            "start": s.start.strftime("%H:%M"),
            "end": s.end.strftime("%H:%M"),
            "location": s.location,
            "hours": f"{s.hours:g}",
            "headcount": s.headcount,
            "assigned": len(people),
            "staff_ids": ";".join(people),
            "staff_names": ";".join(staff[p].name for p in people),
            "status": "FILLED" if not short and not role_short else "UNFILLED",
        })
    return rows


def by_person_rows(result: Result) -> list[dict]:
    staff = result.data.staff
    rows = []
    for a in sorted(result.assignments, key=lambda a: (a.staff_id, result.shifts[a.shift_id].start)):
        s = result.shifts[a.shift_id]
        rows.append({
            "staff_id": a.staff_id,
            "name": staff[a.staff_id].name,
            "role": staff[a.staff_id].role,
            "shift_id": s.id,
            "date": s.day.isoformat(),
            "weekday": s.start.strftime("%A"),
            "start": s.start.strftime("%H:%M"),
            "end": s.end.strftime("%H:%M"),
            "location": s.location,
            "hours": f"{s.hours:g}",
            "covering_role": a.role,
        })
    return rows


def conflict_rows(result: Result) -> list[dict]:
    issues = sorted(result.issues, key=lambda i: (SEVERITY_ORDER.get(i.severity, 9), i.category, i.shift_id, i.staff_id))
    return [
        {"severity": i.severity, "category": i.category, "shift_id": i.shift_id, "staff_id": i.staff_id, "message": i.message}
        for i in issues
    ]


def hours_rows(result: Result) -> list[dict]:
    """Hours per person per week, for the fairness summary."""
    weeks = sorted({week_key(s, result.rules) for s in result.shifts.values()})
    rows = []
    for p in result.data.staff.values():
        per_week = defaultdict(float)
        for s in result.shifts_of(p.id):
            per_week[week_key(s, result.rules)] += s.hours
        row = {"staff_id": p.id, "name": p.name, "role": p.role}
        for wk in weeks:
            row[f"week_of_{wk.isoformat()}"] = f"{per_week[wk]:g}"
        row["total_hours"] = f"{sum(per_week.values()):g}"
        rows.append(row)
    return rows


def _write_csv(path: Path, rows: list[dict], header: list[str]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=header)
        w.writeheader()
        w.writerows(rows)


def write_outputs(result: Result, out_dir: str | Path) -> list[Path]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    files = {
        "schedule_by_shift.csv": (by_shift_rows(result), ["shift_id", "date", "weekday", "start", "end", "location", "hours", "headcount", "assigned", "staff_ids", "staff_names", "status"]),
        "schedule_by_person.csv": (by_person_rows(result), ["staff_id", "name", "role", "shift_id", "date", "weekday", "start", "end", "location", "hours", "covering_role"]),
        "conflicts.csv": (conflict_rows(result), ["severity", "category", "shift_id", "staff_id", "message"]),
    }
    hrs = hours_rows(result)
    files["hours_summary.csv"] = (hrs, list(hrs[0]) if hrs else ["staff_id", "name", "role", "total_hours"])
    paths = []
    for name, (rows, header) in files.items():
        _write_csv(out / name, rows, header)
        paths.append(out / name)
    md = out / "schedule.md"
    md.write_text(markdown(result), encoding="utf-8")
    paths.append(md)
    return paths


def summary_line(result: Result) -> str:
    total = len(result.shifts)
    unfilled = len(set(result.headcount_short) | set(result.role_short))
    errors = sum(1 for i in result.issues if i.severity == "error")
    return (
        f"{total - unfilled}/{total} shifts fully staffed, {len(result.assignments)} assignments, "
        f"{errors} conflict(s) to review; preferences honored {result.preferences_honored}/{result.preferences_total}; "
        f"back-to-backs {result.back_to_back_count}; solver: {result.status}"
    )


def markdown(result: Result) -> str:
    staff = result.data.staff
    lines = ["# Shift schedule", "", summary_line(result), ""]

    lines += ["## By day", ""]
    shift_rows = by_shift_rows(result)
    by_day = defaultdict(list)
    for r in shift_rows:
        by_day[(r["date"], r["weekday"])].append(r)
    for (day, weekday), rows in by_day.items():
        lines += [f"### {weekday} {day}", "", "| Time | Location | Staff | Status |", "|---|---|---|---|"]
        for r in rows:
            names = ", ".join(r["staff_names"].split(";")) if r["staff_names"] else "—"
            status = "OK" if r["status"] == "FILLED" else f"**UNFILLED** ({r['assigned']}/{r['headcount']})"
            lines.append(f"| {r['start']}–{r['end']} | {r['location']} | {names} | {status} |")
        lines.append("")

    lines += ["## By person", "", "| Person | Role | Hours | Shifts |", "|---|---|---|---|"]
    for p in staff.values():
        mine = result.shifts_of(p.id)
        shifts_text = "; ".join(f"{s.start:%a %d} {s.start:%H:%M}–{s.end:%H:%M} {s.location}" for s in mine) or "—"
        lines.append(f"| {p.name} | {p.role} | {sum(s.hours for s in mine):g} | {shifts_text} |")
    lines.append("")

    lines += ["## Conflicts to review", ""]
    rows = conflict_rows(result)
    if not rows:
        lines.append("None. Every shift is covered and no rule had to be bent.")
    else:
        lines += ["| Severity | Type | Shift | Person | Detail |", "|---|---|---|---|---|"]
        for r in rows:
            who = staff[r["staff_id"]].name if r["staff_id"] in staff else r["staff_id"]
            lines.append(f"| {r['severity']} | {r['category']} | {r['shift_id']} | {who} | {r['message']} |")
    lines.append("")

    if result.overrides:
        lines += ["## Admin overrides", "", "| Person | Shift | Action | Set by | Note | Outcome |", "|---|---|---|---|---|---|"]
        for o in result.overrides:
            ov = o.override
            who = staff[ov.staff_id].name if ov.staff_id in staff else ov.staff_id
            outcome = o.status.replace("_", " ") + (f": {o.detail}" if o.detail else "")
            lines.append(f"| {who} | {ov.shift_id} | {ov.action} | {ov.set_by} | {ov.note} | {outcome} |")
        lines.append("")
    return "\n".join(lines)
