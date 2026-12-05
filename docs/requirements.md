# Requirements

Fill in each section; anything unknown goes under Open questions.

## Users

- **Scheduler/admin:** builds and publishes schedules
- **Staff:** submit availability, view their shifts

## Inputs

| Input | Source | Notes |
|---|---|---|
| Staff list (name, role, skills, max hours) | | |
| Availability / time-off requests | | |
| Shift definitions (start, end, location) | | |
| Coverage needs per shift (headcount, required roles) | | |

## Hard rules (must never break)

- [ ] No one scheduled outside their availability
- [ ] No overlapping shifts for one person
- [ ] Every shift meets minimum headcount
- [ ] Max hours per week per person
- [ ] Minimum rest between shifts
- [ ] _add more_

## Soft preferences (optimize for)

- [ ] Spread hours fairly
- [ ] Honor preferred shifts
- [ ] Minimize split shifts / back-to-backs
- [ ] _add more_

## Outputs

- Weekly schedule (by person and by shift)
- Unfilled-shift / conflict report
- Export format: _CSV? calendar? shared sheet?_

## Open questions

- How often is the schedule built (weekly, biweekly)?
- Who can override an assignment, and is that logged?
- Where does availability come from today (form, sheet, email)?
