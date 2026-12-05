# Requirements

Fill in each section; anything unknown goes under Open questions.

## Users

- **Scheduler/admin:** builds and publishes schedules
- **Staff:** submit availability, view their shifts

## Inputs

| Input | Source | Notes |
|---|---|---|
| Staff list (name, role, skills, max hours) | `staff.csv` | Max hours per person; the stricter of personal and global caps applies |
| Availability / time-off requests | Google Form/Sheet → `availability.csv`, `time_off.csv` | Recurring weekly windows; time off is whole days |
| Shift definitions (start, end, location) | Generated from `coverage` in the rules file (+ optional `shifts.csv` for one-offs) | Office 07:30–18:00, Monday–Friday |
| Coverage needs per shift (headcount, required roles) | `coverage.spaces` in the rules file | Two spaces, Call Center and Walk-in, 1 person each, all day |
| Call volume | Zoom call-log export (CSV), uploaded in the web app | Sets Call Center headcount per shift and labels busy/slow days. Not yet tested on a real export |

## Hard rules (must never break)

- [x] No one scheduled outside their availability
- [x] No overlapping shifts for one person
- [x] Every shift meets minimum headcount (if impossible, the shift is left open and reported, never filled by breaking another rule)
- [x] Max hours per week per person
- [x] Minimum rest between shifts
- [x] Required roles/skills per shift (optional, e.g. `lead:1`)
- [x] Max shift length (longer shifts are rejected and reported)
- [x] Time off is respected
- [ ] _add more_

- [x] Never overlap a worker's busy time (web app)
- [x] Off-campus commitments reserve a configurable travel buffer before and after (web app)
- [x] On-campus commitments: a shift may start when class ends or end when it begins (web app)

## Soft preferences (optimize for)

- [x] Spread hours fairly
- [x] Honor preferred shifts
- [x] Minimize split shifts / back-to-backs (Python version)
- [x] Preferred shift times: morning / midday / afternoon / evening (web app)
- [x] Favor shifts next to an on-campus class, for one trip to campus (web app)
- [ ] _add more_

## Outputs

- Weekly schedule (by person and by shift)
- Unfilled-shift / conflict report
- Export format: CSV + printable Markdown (decided 2026-12-05)

## Settled (2026-12-05)

- **How often:** either weekly or biweekly (`schedule.period`); max hours are always per calendar week.
- **Overrides:** the scheduler/admin, through `overrides.csv` (assign/block). Every override and its outcome is in the report.
- **Availability source:** a Google Form/Sheet, exported as CSV.
- **Office:** open 07:30–18:00, Monday–Friday. Two spaces, Call Center and Walk-in, each staffed all day.
- **Shift length:** adjustable average, via the slider in the app or `--shift-hours`.
- **Staff and students (web app):** staff have fixed weekly hours (workdays, start, end, space) entered once and changed only by editing them. They are placed first and count toward each space's need; students get generated shifts for what is left, respecting busy times, travel buffers, preferred times and nearness to class. Time no student can cover is flagged open.

## Open questions

- Call volume: which Zoom export will be used (Zoom Phone call logs or Contact Center), and is its time column in the office's time zone? What is a realistic number of calls one person can handle per hour?

- Keep both the web app and the Python command line, or retire one? They implement the same rules twice. Roles/skills, admin overrides and back-to-back avoidance are only in the Python version so far.

- Can one person work two consecutive blocks in a day (e.g. 07:30–11:00 then 11:00–14:30)? Today the 8h minimum rest forbids it, so shorter shifts mean each person works less per day.
- Headcount per space: always 1, or more at busy times?
- Does either space need a specific role or skill (e.g. phones for the Call Center)?
- Should preferences be by time of day/weekday ("mornings") instead of by shift id? Shift ids change when the shift length changes.
- Partial-day time off (e.g. an appointment 14:00–16:00)?
- Staff time off: is a one-week exception needed (e.g. a staff member on leave), or is editing their hours and changing them back enough?
- Short gaps left by staff hours (e.g. 07:30–08:00): schedule a short student shift (current behaviour), or have staff adjust?
