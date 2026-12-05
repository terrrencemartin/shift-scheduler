"""Read the rules YAML and the input CSVs.

Each input lives in a data directory as <name>.csv, or <name>.sample.csv for
the fake sample data. Malformed input raises InputError naming the file and
line, so problems are fixed at the source rather than silently skipped.
"""

from __future__ import annotations

import csv
from dataclasses import replace
from datetime import date, datetime, time
from pathlib import Path

import yaml

from .coverage import PERIOD_DAYS, generate_shifts
from .models import (
    WEEKDAYS,
    AvailabilityWindow,
    Coverage,
    Override,
    Preference,
    Rules,
    ScheduleInput,
    Shift,
    Space,
    Staff,
    TimeOff,
)


class InputError(ValueError):
    pass


# ---------------------------------------------------------------- helpers


def parse_time(value, where: str) -> time:
    if isinstance(value, int):  # YAML reads an unquoted 07:30 as 450 (base-60 minutes)
        return time(value // 60, value % 60)
    text = str(value).strip()
    if text in ("24:00", "24:00:00"):
        return time(23, 59, 59)
    try:
        return datetime.strptime(text, "%H:%M").time()
    except ValueError:
        raise InputError(f"{where}: expected a time like 09:30, got {value!r}") from None


def parse_date(value, where: str) -> date:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value).strip())
    except ValueError:
        raise InputError(f"{where}: expected a date like 2026-12-07, got {value!r}") from None


def parse_weekday(value, where: str) -> int:
    text = str(value).strip().lower()
    for i, name in enumerate(WEEKDAYS):
        if text in (name, name[:3]):
            return i
    raise InputError(f"{where}: unknown day {value!r}")


def parse_roles(value, where: str) -> tuple[tuple[str, int], ...]:
    """Accepts "lead:1;trainer:1" (CSV) or {"lead": 1} (YAML)."""
    if not value:
        return ()
    items = value.items() if isinstance(value, dict) else (
        part.split(":", 1) if ":" in part else (part, 1)
        for part in str(value).split(";") if part.strip()
    )
    out = []
    for role, count in items:
        try:
            n = int(count)
        except ValueError:
            raise InputError(f"{where}: bad role count in {value!r}") from None
        if n < 1:
            raise InputError(f"{where}: role count must be at least 1 in {value!r}")
        out.append((str(role).strip(), n))
    return tuple(out)


def _find(data_dir: Path, name: str, required: bool) -> Path | None:
    for candidate in (data_dir / f"{name}.csv", data_dir / f"{name}.sample.csv"):
        if candidate.exists():
            return candidate
    if required:
        raise InputError(f"missing {name}.csv (or {name}.sample.csv) in {data_dir}")
    return None


def _rows(path: Path | None, required_cols: list[str]):
    """Yield (where, row) with whitespace stripped; skip blank lines."""
    if path is None:
        return
    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        missing = [c for c in required_cols if c not in (reader.fieldnames or [])]
        if missing:
            raise InputError(f"{path.name}: missing column(s) {', '.join(missing)}")
        for line_no, row in enumerate(reader, start=2):
            row = {k: (v or "").strip() for k, v in row.items() if k}
            if not any(row.values()):
                continue
            yield f"{path.name} line {line_no}", row


# ---------------------------------------------------------------- rules

_ALLOWED = {
    "schedule": {"period", "start_date", "week_starts_on", "timezone"},
    "hard_rules": {
        "max_hours_per_week",
        "min_rest_hours_between_shifts",
        "max_shift_length_hours",
        "respect_availability",
    },
    "soft_rules": {
        "fair_hours_distribution",
        "preferred_shifts",
        "avoid_back_to_back",
        "back_to_back_window_hours",
    },
    "solver": {"time_limit_seconds"},
    "coverage": {"office_hours", "open_days", "target_shift_hours", "shift_length_options", "spaces"},
}


def load_rules(path: str | Path) -> Rules:
    path = Path(path)
    raw = yaml.safe_load(path.read_text()) or {}
    for section, body in raw.items():
        if section not in _ALLOWED:
            raise InputError(f"{path.name}: unknown section {section!r}")
        unknown = set(body or {}) - _ALLOWED[section]
        if unknown:
            raise InputError(f"{path.name}: unknown key(s) in {section}: {', '.join(sorted(unknown))}")

    sched = raw.get("schedule") or {}
    hard = raw.get("hard_rules") or {}
    soft = raw.get("soft_rules") or {}
    solver = raw.get("solver") or {}

    period = sched.get("period", "weekly")
    if period not in PERIOD_DAYS:
        raise InputError(f"{path.name}: schedule.period must be weekly or biweekly, got {period!r}")

    rules = Rules(
        period=period,
        start_date=parse_date(sched["start_date"], "schedule.start_date") if sched.get("start_date") else None,
        week_starts_on=parse_weekday(sched.get("week_starts_on", "monday"), "schedule.week_starts_on"),
        timezone=sched.get("timezone", ""),
        max_hours_per_week=hard.get("max_hours_per_week"),
        min_rest_hours_between_shifts=hard.get("min_rest_hours_between_shifts", 0) or 0,
        max_shift_length_hours=hard.get("max_shift_length_hours"),
        respect_availability=hard.get("respect_availability", True),
        weight_fair_hours=soft.get("fair_hours_distribution", 0) or 0,
        weight_preferred_shifts=soft.get("preferred_shifts", 0) or 0,
        weight_avoid_back_to_back=soft.get("avoid_back_to_back", 0) or 0,
        back_to_back_window_hours=soft.get("back_to_back_window_hours", 12),
        time_limit_seconds=solver.get("time_limit_seconds", 30),
    )
    if raw.get("coverage"):
        rules = replace(rules, coverage=_load_coverage(raw["coverage"], path.name))
    return rules


def _load_coverage(cov: dict, fname: str) -> Coverage:
    hours = cov.get("office_hours") or {}
    if "open" not in hours or "close" not in hours:
        raise InputError(f"{fname}: coverage.office_hours needs open and close")
    days = cov.get("open_days", "every day")
    if days in ("every day", "daily", None):
        open_days = tuple(range(7))
    else:
        open_days = tuple(sorted({parse_weekday(d, f"{fname}: coverage.open_days") for d in days}))
    spaces = []
    for i, sp in enumerate(cov.get("spaces") or [], start=1):
        where = f"{fname}: coverage.spaces[{i}]"
        if "name" not in sp:
            raise InputError(f"{where}: needs a name")
        spaces.append(
            Space(
                name=str(sp["name"]),
                code=str(sp.get("code") or sp["name"][:1]).upper(),
                headcount=int(sp.get("headcount", 1)),
                required_roles=parse_roles(sp.get("required_roles"), where),
            )
        )
    if not spaces:
        raise InputError(f"{fname}: coverage.spaces must list at least one space")
    if len({s.code for s in spaces}) != len(spaces):
        raise InputError(f"{fname}: coverage.spaces codes must be unique")
    opts = cov.get("shift_length_options") or {}
    return Coverage(
        open_time=parse_time(hours["open"], f"{fname}: coverage.office_hours.open"),
        close_time=parse_time(hours["close"], f"{fname}: coverage.office_hours.close"),
        open_days=open_days,
        spaces=tuple(spaces),
        target_shift_hours=float(cov.get("target_shift_hours", 8)),
        shift_length_min_hours=float(opts.get("min", 3)),
        shift_length_max_hours=float(opts.get("max", 8)),
        shift_length_step_hours=float(opts.get("step", 0.5)),
        round_to_minutes=int(opts.get("round_to_minutes", 15)),
    )


# ---------------------------------------------------------------- data


def load_input(data_dir: str | Path, rules: Rules) -> ScheduleInput:
    data_dir = Path(data_dir)

    staff: dict[str, Staff] = {}
    for where, r in _rows(_find(data_dir, "staff", True), ["staff_id", "name", "role"]):
        if r["staff_id"] in staff:
            raise InputError(f"{where}: duplicate staff_id {r['staff_id']}")
        max_h = r.get("max_hours_per_week")
        try:
            max_h = float(max_h) if max_h else None
        except ValueError:
            raise InputError(f"{where}: max_hours_per_week must be a number") from None
        skills = frozenset(s.strip() for s in r.get("skills", "").split(";") if s.strip())
        staff[r["staff_id"]] = Staff(r["staff_id"], r["name"], r["role"], skills, max_h)

    availability = [
        AvailabilityWindow(
            staff_id=r["staff_id"],
            weekday=parse_weekday(r["day"], where),
            start=parse_time(r["available_from"], where),
            end=parse_time(r["available_to"], where),
        )
        for where, r in _rows(
            _find(data_dir, "availability", True), ["staff_id", "day", "available_from", "available_to"]
        )
    ]

    time_off = [
        TimeOff(r["staff_id"], parse_date(r["start_date"], where), parse_date(r.get("end_date") or r["start_date"], where))
        for where, r in _rows(_find(data_dir, "time_off", False), ["staff_id", "start_date"])
    ]

    shifts: dict[str, Shift] = {}
    for s in generate_shifts(rules):
        shifts[s.id] = s
    for where, r in _rows(_find(data_dir, "shifts", False), ["shift_id", "date", "start", "end"]):
        if r["shift_id"] in shifts:
            raise InputError(f"{where}: duplicate shift_id {r['shift_id']}")
        day = parse_date(r["date"], where)
        start = datetime.combine(day, parse_time(r["start"], where))
        end = datetime.combine(day, parse_time(r["end"], where))
        try:
            headcount = int(r.get("headcount") or 1)
        except ValueError:
            raise InputError(f"{where}: headcount must be a whole number") from None
        shifts[r["shift_id"]] = Shift(
            r["shift_id"], start, end, r.get("location", ""), headcount, parse_roles(r.get("required_roles"), where)
        )

    preferences = [
        Preference(r["staff_id"], r["shift_id"])
        for _, r in _rows(_find(data_dir, "preferences", False), ["staff_id", "shift_id"])
    ]

    overrides = []
    for where, r in _rows(_find(data_dir, "overrides", False), ["staff_id", "shift_id", "action"]):
        action = r["action"].lower()
        if action not in ("assign", "block"):
            raise InputError(f"{where}: action must be assign or block, got {r['action']!r}")
        overrides.append(Override(r["staff_id"], r["shift_id"], action, r.get("set_by", ""), r.get("note", "")))

    return ScheduleInput(staff, shifts, availability, time_off, preferences, overrides)
