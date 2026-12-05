# Shift Scheduler

An automatic scheduler that assigns people to shifts based on availability, coverage needs, and scheduling rules.

> Status: skeleton — no implementation yet. Stack to be decided.

## Goal

Replace manual shift scheduling with a tool that:

- Collects staff availability and time-off requests
- Knows the coverage each shift needs (headcount, roles/skills)
- Produces a schedule that satisfies hard rules and balances soft preferences
- Flags conflicts it can't resolve instead of silently breaking rules

## Repo layout

```
shift-scheduler/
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

_To be filled in once the stack is chosen._
