from dataclasses import replace
from datetime import date, time
from pathlib import Path

import pytest

from shift_scheduler.cli import main
from shift_scheduler.coverage import describe_blocks, generate_shifts, split_day
from shift_scheduler.io import InputError, load_input, load_rules
from shift_scheduler.models import Coverage, Rules, Space

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / "data" / "sample"
EXAMPLE_RULES = ROOT / "config" / "rules.example.yaml"

OFFICE = Coverage(
    open_time=time(7, 30), close_time=time(18, 0), open_days=(0, 1, 2, 3, 4),
    spaces=(Space("Call Center", "C"), Space("Walk-in", "W")), target_shift_hours=5.25,
)


@pytest.mark.parametrize("target, expected", [
    (5.25, ["07:30-12:45", "12:45-18:00"]),
    (3.5, ["07:30-11:00", "11:00-14:30", "14:30-18:00"]),
    (4, ["07:30-11:00", "11:00-14:30", "14:30-18:00"]),
    (2.5, ["07:30-10:15", "10:15-12:45", "12:45-15:30", "15:30-18:00"]),
])
def test_split_day_matches_target_average(target, expected):
    assert describe_blocks(replace(OFFICE, target_shift_hours=target)) == expected


def test_split_day_never_exceeds_max_shift_length():
    blocks = split_day(replace(OFFICE, target_shift_hours=12), max_shift_hours=8)
    assert len(blocks) == 2
    assert all(b - a <= 8 * 60 for a, b in blocks)


def test_generate_shifts_weekdays_only_both_spaces():
    rules = Rules(start_date=date(2026, 12, 7), coverage=OFFICE, max_shift_length_hours=8)
    shifts = generate_shifts(rules)
    assert len(shifts) == 5 * 2 * 2
    assert {s.day.weekday() for s in shifts} == {0, 1, 2, 3, 4}
    assert {s.location for s in shifts} == {"Call Center", "Walk-in"}
    assert shifts[0].id == "2026-12-07-C1"


def test_example_rules_load():
    rules = load_rules(EXAMPLE_RULES)
    assert rules.max_hours_per_week == 20
    assert rules.coverage.open_time == time(7, 30)
    assert [s.name for s in rules.coverage.spaces] == ["Call Center", "Walk-in"]
    assert rules.coverage.open_days == (0, 1, 2, 3, 4)


def test_rules_typo_is_rejected(tmp_path):
    p = tmp_path / "rules.yaml"
    p.write_text("hard_rules:\n  max_hours_per_wek: 20\n")
    with pytest.raises(InputError, match="max_hours_per_wek"):
        load_rules(p)


def test_bad_csv_value_names_file_and_line(tmp_path):
    (tmp_path / "staff.csv").write_text("staff_id,name,role\nS1,A,staff\n")
    (tmp_path / "availability.csv").write_text("staff_id,day,available_from,available_to\nS1,Monday,9am,17:00\n")
    with pytest.raises(InputError, match="availability.csv line 2"):
        load_input(tmp_path, Rules())


def test_extra_one_off_shifts_file_is_added(tmp_path):
    (tmp_path / "staff.csv").write_text("staff_id,name,role\nS1,A,staff\n")
    (tmp_path / "availability.csv").write_text("staff_id,day,available_from,available_to\nS1,Monday,07:00,18:00\n")
    (tmp_path / "shifts.csv").write_text("shift_id,date,start,end,location,headcount,required_roles\nX,2026-12-07,13:00,16:00,Training,1,\n")
    rules = Rules(start_date=date(2026, 12, 7), coverage=OFFICE)
    data = load_input(tmp_path, rules)
    assert "X" in data.shifts and "2026-12-07-C1" in data.shifts


def test_cli_end_to_end_on_sample(tmp_path, capsys):
    assert main(["--data", str(SAMPLE), "--rules", str(EXAMPLE_RULES), "--out", str(tmp_path)]) == 0
    for name in ("schedule_by_shift.csv", "schedule_by_person.csv", "conflicts.csv", "hours_summary.csv", "schedule.md"):
        assert (tmp_path / name).exists()
    conflicts = (tmp_path / "conflicts.csv").read_text()
    assert "audit_failed" not in conflicts
    assert "override_rejected" in conflicts  # the sample's deliberately impossible override
    assert "shifts fully staffed" in capsys.readouterr().out


def test_cli_shift_hours_flag_changes_shift_count(tmp_path):
    assert main(["--data", str(SAMPLE), "--rules", str(EXAMPLE_RULES), "--out", str(tmp_path), "--shift-hours", "3.5"]) == 0
    rows = (tmp_path / "schedule_by_shift.csv").read_text().strip().splitlines()
    assert len(rows) - 1 == 5 * 2 * 3


def test_cli_reports_input_errors(tmp_path, capsys):
    assert main(["--data", str(tmp_path), "--rules", str(EXAMPLE_RULES), "--out", str(tmp_path / "o")]) == 1
    assert "missing staff.csv" in capsys.readouterr().err
