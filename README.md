# Shift Scheduler

An automatic scheduler that assigns people to shifts based on availability, coverage needs, and scheduling rules.

> Status: working first version. Two ways to run it:
> - **Web app** (`web/`): worker profiles, busy-time calendars, travel buffers. Runs in the browser, standalone, no install.
> - **Python command line** (`src/`): batch scheduling from CSV files with an OR-Tools optimizer.

## Goal

Replace manual shift scheduling with a tool that:

- Collects staff availability and time-off requests
- Knows the coverage each shift needs (headcount, roles/skills)
- Produces a schedule that satisfies hard rules and balances soft preferences
- Flags conflicts it can't resolve instead of silently breaking rules

## Repo layout

```
shift-scheduler/
├── app/           # Streamlit page with the shift-length slider (Python version)
├── config/        # Scheduling rules and settings (see config/rules.example.yaml)
├── desktop/       # Mac app (Electron wrapper around web/); built by .github/workflows/mac-app.yml
├── data/
│   └── sample/    # Fake/anonymized sample data only — never real staff data
├── docs/          # Requirements, design notes, decisions
├── scripts/       # One-off utilities (imports, exports)
├── src/           # Scheduler source code
├── tests/         # Tests (Python: pytest; web app: tests/web with node --test)
└── web/           # Standalone web app: index.html + scheduler-core.js + app.js
```

## Docs

- [Requirements](docs/requirements.md) — what the scheduler must do
- [Decisions](docs/decisions.md) — log of design choices and why

## Data handling

Staff names, availability, and contact info are personal data. Keep real data out of the repo — `data/` is gitignored except `data/sample/`.

## Web app (recommended for day-to-day use)

Open `web/index.html` in a browser; no server or install needed. To get a single file you can email or put on a shared drive:

```bash
python3 scripts/build_standalone.py
```

That writes `dist/shift-scheduler.html`, which is gitignored. The same `web/` folder can also be hosted as a static site.

The app works fully offline. Its two typefaces (Funnel Display and Funnel Sans, under the SIL Open Font License, in `web/fonts/`) ship with it, and the build embeds them in the single file, so nothing is fetched from the internet.

- **Workers** come in two roles:
  - **Staff:** pick their workdays and enter a start and end time once, plus the space they work in. Those hours repeat on every selected day, every week. Rebuilding the schedule never changes them; only editing the staff member does.
  - **Students:** set a weekly hour limit and preferred shift times (morning, midday, afternoon, evening).
- **Busy times:** a weekly calendar per worker. Click to add a commitment with a label, start, end, on or off campus, and every week or this week only.
- **Settings:** office hours, open days, spaces to staff, the average-shift-length slider, rules and priorities.
- **Schedule:** places staff hours first and counts them toward what each space needs. It then generates student shifts for the time still uncovered, keeping each student's busy times and travel buffers and favouring preferred times and shifts next to on-campus classes. Any time no student can cover is marked **open**, with the reasons. It downloads CSVs and prints.

  Example: the desk needs two people from 9:00 to 12:00 and a staff member works those hours, so one student shift is created for 9:00–12:00. If no student is free, that shift shows as open.
- **Call volume:** upload a Zoom call-log export (CSV). The app averages calls by weekday and hour, labels days **busy** or **slow**, and sets how many people the Call Center needs on each shift. The formula is expected calls per hour ÷ calls one person handles, kept between a min and max.

### Call volume from Zoom

- **What it accepts:** one row per call with a date-and-time column (Zoom call logs, contact-center engagement exports), or a report with date, hour and call count columns. Separate date and time columns also work.
- **Columns:** guessed from their names (e.g. *Date & Time*, *Start Time*, *Direction*, *Total Calls*). Each choice can be changed on the page before importing, with a preview of how the first rows will be read.
- **Direction:** if there is a direction column, only rows containing "inbound" are counted by default; you can edit that text.
- **Date formats:** `2026-11-02 09:15`, `11/02/2026 09:15:30 AM`, `Nov 2, 2026 3:45 PM`, and day/month/year (selectable). Times are read as written, in the office's local time.
- **Privacy:** only average calls per weekday and hour are kept. Names, phone numbers and the file itself are never stored. Never commit real exports; `data/` is gitignored for that.
- **Status:** not yet tested against a real Zoom export. Try it with `data/sample/zoom_call_log.sample.csv` (fake, made by `node scripts/make_sample_call_log.js`). If a real export isn't read correctly, the column choices on the page are the first thing to adjust.

Rules the web app never breaks:

- No shift overlaps a busy time.
- **Off-campus** commitments also block a travel buffer before and after (30 min by default, configurable). Example: off campus 10:00–11:00 means an earlier shift must end by 09:30 and the next can start at 11:30 at the earliest.
- **On-campus** commitments block only their own time, so a shift can start right when class ends or end right when it starts.
- No overlapping shifts, a minimum rest between shifts, and max hours per week.

Soft goals, in priority order: fill every shift (always first), then preferred times, then shifts next to an on-campus class (one trip to campus), then even hours.

**Privacy:** data lives only in that browser's local storage and is never uploaded. Use *Export data* / *Import data* to back it up or move it. Don't commit exported files with real names; `data/` is gitignored for that purpose.

Web app tests (Node 18+):

```bash
npm test
```

## Mac app

The web app is also packaged as a Mac app, **Shift Scheduler**, for Apple Silicon and Intel Macs (macOS 11 or later). It is the same app in its own window with a Dock icon. It works offline, never connects to the internet, and keeps its data on that Mac in `~/Library/Application Support/Shift Scheduler`.

**Get the .dmg.** On GitHub, open **Actions → Build Mac app → Run workflow**. When the run finishes (about 5–10 minutes), download **Shift-Scheduler-mac** from the run's Artifacts and unzip it. To publish it on the repo's Releases page instead, tick **Publish as a release** when you click Run workflow. It is tagged with the version in `desktop/package.json`, so raise that first for each new release.

**Install.** Open the .dmg and drag **Shift Scheduler** into Applications.

**First launch.** The app is not signed with a paid Apple Developer certificate, so macOS blocks it the first time:

1. Open Shift Scheduler. When macOS says it can't verify it, click **Done** (not Move to Trash).
2. Open **System Settings → Privacy & Security**, scroll to Security, and click **Open Anyway** next to Shift Scheduler. Confirm with your password.

After that it opens normally. If macOS instead says the app "is damaged", run this once in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/Shift Scheduler.app"
```

**Sharing between two Macs.** Each Mac keeps its own data. To hand the week's workers and settings to a co-worker, use **Data → Export data** and send them the file; they use **Data → Import data**. Importing replaces what they had.

**Updating.** Build a new .dmg and drag the new app over the old one. Data stays, because it lives outside the app.

**Developing.** `cd desktop && npm install && npm start` runs it from the `web/` folder. `desktop/main.js` is the whole Mac wrapper; the app itself is still `web/`. The icon comes from `node scripts/make_app_icon.js`. Raise `version` in `desktop/package.json` for each new release.

## Python command line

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
