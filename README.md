# Shift Scheduler

An automatic scheduler that assigns people to shifts based on availability, coverage needs, and scheduling rules.

> Status: minimal working version. Python + OR-Tools CP-SAT; runs on fake sample data.

## Goal

Replace manual shift scheduling with a tool that:

- Collects staff availability and time-off requests
- Knows the coverage each shift needs (headcount, roles/skills)
- Produces a schedule that satisfies hard rules and balances soft preferences
- Flags conflicts it can't resolve instead of silently breaking rules

## Repo layout

```
shift-scheduler/
├── app/           # Local web page with the shift-length slider (Streamlit)
├── config/        # Scheduling rules and settings (see config/rules.example.yaml)
├── data/
│   └── sample/    # Fake/anonymized sample data only — never real staff data
├── docs/          # Requirements, design notes, decisions
├── scripts/       # One-off utilities (imports, exports)
├── src/           # Scheduler source code
└── tests/         # Tests
```

## Docs

- [Requirements](docs/requirements.md) — what the scheduler must do
- [Decisions](docs/decisions.md) — log of design choices and why

## Data handling

Staff names, availability, and contact info are personal data. Keep real data out of the repo — `data/` is gitignored except `data/sample/`.

## Getting started

Requires Python 3.10+.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e '.[ui,dev]'
```

Run on the sample data (writes to `output/`, which is gitignored):

```bash
python -m shift_scheduler --data data/sample --rules config/rules.example.yaml --out output
```

Try a different average shift length without editing the config:

```bash
python -m shift_scheduler --shift-hours 3.5
```

Open the local page with the shift-length slider:

```bash
streamlit run app/streamlit_app.py
```

Run the tests:

```bash
pytest
```

### Using real data

1. Copy `config/rules.example.yaml` to `config/rules.yaml` and set `start_date`, office hours, spaces and limits.
2. Put real CSVs in a folder under `data/` (for example `data/live/`). Everything in `data/` except `data/sample/` is gitignored.
3. Run with `--data data/live --rules config/rules.yaml`.

### Input files

| File | Required | Columns |
|---|---|---|
| `staff.csv` | yes | `staff_id, name, role, skills` (`;`-separated), `max_hours_per_week` (blank means only the global cap applies) |
| `availability.csv` | yes | `staff_id, day, available_from, available_to` (recurring weekly; `name`/`role` columns are ignored, so a form export works as is) |
| `time_off.csv` | no | `staff_id, start_date, end_date` (whole days, inclusive) |
| `preferences.csv` | no | `staff_id, shift_id` |
| `overrides.csv` | no | `staff_id, shift_id, action` (`assign` or `block`), `set_by, note` |
| `shifts.csv` | no | `shift_id, date, start, end, location, headcount, required_roles` (e.g. `lead:1;phones:1`). One-off shifts added on top of the generated ones |

Regular shifts are generated from `coverage` in the rules file: every open day, each space is staffed from open to close, split into equal shifts near `target_shift_hours`. Shift ids look like `2026-12-07-C1` (date, space code, block number).

### Outputs

- `schedule_by_shift.csv`, `schedule_by_person.csv`, `hours_summary.csv`
- `conflicts.csv`: unfilled shifts with the reason, rejected or unmet overrides, input problems
- `schedule.md`: printable version of all of the above

The scheduler never breaks a hard rule to fill a shift. A shift it can't fill is left open and listed in the conflict report with the reason. Every schedule is also re-checked by an independent audit (`src/shift_scheduler/audit.py`).
