from datetime import timedelta

from helpers import MONDAY, always, person, problem, rules, shift

from shift_scheduler.audit import audit
from shift_scheduler.models import AvailabilityWindow, Override, Preference, TimeOff
from shift_scheduler.solver import solve
from helpers import t


def solved(data, r=None):
    result = solve(data, r or rules())
    assert audit(result) == [], audit(result)  # every test doubles as a hard-rule check
    return result


def categories(result):
    return [i.category for i in result.issues]


def test_fills_simple_shift():
    r = solved(problem([person("A")], [shift("S1", MONDAY, "09:00", "13:00")]))
    assert r.staff_on("S1") == ["A"]
    assert not r.headcount_short
    assert r.status == "optimal"


def test_respects_availability_and_reports_unfilled():
    avail = [AvailabilityWindow("A", 0, t("09:00"), t("12:00"))]  # ends before the shift does
    r = solved(problem([person("A")], [shift("S1", MONDAY, "09:00", "13:00")], avail))
    assert r.staff_on("S1") == []
    assert r.headcount_short == {"S1": 1}
    issue = next(i for i in r.issues if i.category == "unfilled")
    assert "not available" in issue.message


def test_time_off_is_respected():
    data = problem([person("A")], [shift("S1", MONDAY, "09:00", "13:00")], time_off=[TimeOff("A", MONDAY, MONDAY)])
    r = solved(data)
    assert r.staff_on("S1") == []
    assert "time off" in next(i for i in r.issues if i.category == "unfilled").message


def test_no_overlapping_shifts_for_one_person():
    shifts = [shift("C", MONDAY, "08:00", "12:00", location="Call Center"), shift("W", MONDAY, "08:00", "12:00", location="Walk-in")]
    r = solved(problem([person("A")], shifts))
    assert len(r.assignments) == 1
    assert "overlaps" in next(i for i in r.issues if i.category == "unfilled").message


def test_minimum_rest_between_shifts():
    late = shift("LATE", MONDAY, "14:00", "22:00")
    early = shift("EARLY", MONDAY + timedelta(days=1), "05:00", "09:00")  # only 7h after LATE
    r = solved(problem([person("A")], [late, early], ), rules(min_rest_hours_between_shifts=8))
    assert len(r.assignments) == 1
    assert "rest" in next(i for i in r.issues if i.category == "unfilled").message


def test_weekly_hours_cap_uses_the_stricter_of_global_and_personal():
    shifts = [shift(f"D{i}", MONDAY + timedelta(days=i), "09:00", "14:00") for i in range(5)]  # 5 x 5h
    r = solved(problem([person("A", max_hours=12)], shifts), rules(max_hours_per_week=20))
    assert len(r.assignments) == 2  # 10h <= 12h; a third would make 15h
    assert len(r.headcount_short) == 3
    assert "weekly cap" in next(i for i in r.issues if i.category == "unfilled").message


def test_weekly_cap_resets_each_week_in_biweekly_period():
    shifts = [shift(f"D{i}", MONDAY + timedelta(days=i), "09:00", "14:00") for i in (0, 1, 7, 8)]
    r = solved(problem([person("A")], shifts), rules(max_hours_per_week=10, period="biweekly"))
    assert len(r.assignments) == 4  # 10h in each calendar week


def test_required_role_must_be_filled_by_qualified_person():
    shifts = [shift("S1", MONDAY, "09:00", "13:00", headcount=2, roles=[("lead", 1)])]
    staff = [person("A"), person("B"), person("L", role="lead")]
    r = solved(problem(staff, shifts))
    assert "L" in r.staff_on("S1")
    assert next(a for a in r.assignments if a.staff_id == "L").role == "lead"


def test_skill_counts_as_role_and_missing_role_is_flagged():
    shifts = [shift("S1", MONDAY, "09:00", "13:00", headcount=2, roles=[("phones", 1)])]
    r = solved(problem([person("A"), person("B")], shifts))
    assert r.role_short == {"S1": {"phones": 1}}
    assert "no phones" in next(i for i in r.issues if i.category == "unfilled").message.lower()

    r = solved(problem([person("A"), person("B", skills=["phones"])], shifts))
    assert not r.role_short


def test_never_overstaffs():
    r = solved(problem([person(p) for p in "ABCD"], [shift("S1", MONDAY, "09:00", "13:00", headcount=2)]))
    assert len(r.staff_on("S1")) == 2


def test_hours_spread_fairly():
    shifts = [shift(f"D{i}", MONDAY + timedelta(days=i), "09:00", "13:00") for i in range(4)]
    r = solved(problem([person("A"), person("B")], shifts), rules(weight_fair_hours=3))
    assert sorted(len(r.shifts_of(p)) for p in "AB") == [2, 2]


def test_preferences_honored_when_possible():
    shifts = [shift("AM", MONDAY, "08:00", "12:00", location="Call Center"), shift("AM2", MONDAY, "08:00", "12:00", location="Walk-in")]
    prefs = [Preference("A", "AM2"), Preference("B", "AM")]
    r = solved(problem([person("A"), person("B")], shifts, preferences=prefs), rules(weight_preferred_shifts=2))
    assert r.staff_on("AM2") == ["A"] and r.staff_on("AM") == ["B"]
    assert r.preferences_honored == 2


def test_back_to_back_avoided_when_alternative_exists():
    close = shift("CLOSE", MONDAY, "12:45", "18:00")
    open_ = shift("OPEN", MONDAY + timedelta(days=1), "07:30", "12:45")
    data = problem([person("A"), person("B")], [close, open_])
    r = solved(data, rules(weight_avoid_back_to_back=1, back_to_back_window_hours=14))
    assert r.back_to_back_count == 0
    assert set(r.staff_on("CLOSE")) != set(r.staff_on("OPEN"))


def test_assign_override_beats_soft_preferences():
    shifts = [shift("S1", MONDAY, "09:00", "13:00")]
    data = problem([person("A"), person("B")], shifts,
                   preferences=[Preference("A", "S1")], overrides=[Override("B", "S1", "assign", "admin", "")])
    r = solved(data, rules(weight_preferred_shifts=5))
    assert r.staff_on("S1") == ["B"]
    assert [o.status for o in r.overrides] == ["honored"]


def test_assign_override_that_breaks_hard_rule_is_rejected_and_logged():
    avail = always("A") + [AvailabilityWindow("B", 1, t("09:00"), t("13:00"))]  # B only Tuesday
    data = problem([person("A"), person("B")], [shift("S1", MONDAY, "09:00", "13:00")], avail,
                   overrides=[Override("B", "S1", "assign", "admin", "")])
    r = solved(data)
    assert r.staff_on("S1") == ["A"]
    assert r.overrides[0].status == "rejected"
    assert "override_rejected" in categories(r)


def test_conflicting_assign_overrides_are_reported_not_forced():
    shifts = [shift("C", MONDAY, "08:00", "12:00"), shift("W", MONDAY, "08:00", "12:00")]
    data = problem([person("A")], shifts,
                   overrides=[Override("A", "C", "assign"), Override("A", "W", "assign")])
    r = solved(data)
    assert len(r.assignments) == 1
    assert sorted(o.status for o in r.overrides) == ["honored", "not_honored"]


def test_block_override_is_respected():
    data = problem([person("A")], [shift("S1", MONDAY, "09:00", "13:00")], overrides=[Override("A", "S1", "block")])
    r = solved(data)
    assert r.staff_on("S1") == []
    assert "blocked by admin override" in next(i for i in r.issues if i.category == "unfilled").message


def test_too_long_shift_is_flagged_not_scheduled():
    r = solved(problem([person("A")], [shift("LONG", MONDAY, "07:00", "18:00")]), rules(max_shift_length_hours=8))
    assert "LONG" not in r.shifts
    assert "shift_too_long" in categories(r)


def test_empty_problem_does_not_crash():
    r = solved(problem([person("A")], []))
    assert r.assignments == []
