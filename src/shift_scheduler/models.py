"""Plain data types shared by the loader, solver and reports."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time

WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


@dataclass(frozen=True)
class Staff:
    id: str
    name: str
    role: str
    skills: frozenset[str] = frozenset()
    max_hours_per_week: float | None = None  # None = only the global rule applies

    def qualifies_for(self, requirement: str) -> bool:
        """A requirement like "lead" is met by someone whose role or skills include it."""
        return requirement == self.role or requirement in self.skills


@dataclass(frozen=True)
class AvailabilityWindow:
    """A recurring weekly window, e.g. every Monday 09:00-17:00."""

    staff_id: str
    weekday: int  # 0 = Monday
    start: time
    end: time


@dataclass(frozen=True)
class TimeOff:
    """Whole days off, inclusive."""

    staff_id: str
    start_date: date
    end_date: date

    def covers(self, day: date) -> bool:
        return self.start_date <= day <= self.end_date


@dataclass(frozen=True)
class Shift:
    id: str
    start: datetime
    end: datetime
    location: str = ""
    headcount: int = 1
    required_roles: tuple[tuple[str, int], ...] = ()  # (role, count) pairs

    @property
    def day(self) -> date:
        return self.start.date()

    @property
    def minutes(self) -> int:
        return int((self.end - self.start).total_seconds() // 60)

    @property
    def hours(self) -> float:
        return self.minutes / 60


@dataclass(frozen=True)
class Preference:
    staff_id: str
    shift_id: str


@dataclass(frozen=True)
class Override:
    """An admin decision: force ("assign") or forbid ("block") one assignment."""

    staff_id: str
    shift_id: str
    action: str  # "assign" | "block"
    set_by: str = ""
    note: str = ""


@dataclass(frozen=True)
class Space:
    """A place that must be staffed for the whole office day, e.g. "Front desk"."""

    name: str
    code: str  # short id used in shift ids, e.g. "A"
    headcount: int = 1
    required_roles: tuple[tuple[str, int], ...] = ()


@dataclass(frozen=True)
class Coverage:
    """Generates shifts: every open day, every space is staffed open-to-close,
    split into equal blocks whose length is close to target_shift_hours."""

    open_time: time
    close_time: time
    open_days: tuple[int, ...]  # 0 = Monday
    spaces: tuple[Space, ...]
    target_shift_hours: float
    shift_length_min_hours: float = 3
    shift_length_max_hours: float = 8
    shift_length_step_hours: float = 0.5
    round_to_minutes: int = 15


@dataclass(frozen=True)
class Rules:
    period: str = "weekly"  # weekly | biweekly
    start_date: date | None = None  # first day of the schedule (needed to generate shifts)
    week_starts_on: int = 0  # 0 = Monday
    timezone: str = ""
    max_hours_per_week: float | None = None
    min_rest_hours_between_shifts: float = 0
    max_shift_length_hours: float | None = None
    respect_availability: bool = True
    weight_fair_hours: float = 0
    weight_preferred_shifts: float = 0
    weight_avoid_back_to_back: float = 0
    back_to_back_window_hours: float = 12
    time_limit_seconds: float = 30
    coverage: Coverage | None = None


@dataclass
class Issue:
    """One line of the conflict report."""

    severity: str  # "error" (rule could not be met / input rejected), "warning", "info"
    category: str
    message: str
    shift_id: str = ""
    staff_id: str = ""


@dataclass
class ScheduleInput:
    staff: dict[str, Staff]
    shifts: dict[str, Shift]
    availability: list[AvailabilityWindow] = field(default_factory=list)
    time_off: list[TimeOff] = field(default_factory=list)
    preferences: list[Preference] = field(default_factory=list)
    overrides: list[Override] = field(default_factory=list)
