# Working in this repo

## Git
- `main` is the home of every version of the shift scheduler. Commit and push changes directly to `main`.
- Only suggest a branch when there is a clear reason (a risky or experimental change, or work the owner may not want yet). Say why, and let the owner decide before creating one.
- Commit as **Terrence Martin <tamooop04@gmail.com>**. Do not add Claude co-author lines, session links or "Generated with Claude" lines to commits or pull requests.
- Before pushing, run the tests below and make sure they pass.

## Data
- Staff data is personal. Never commit real names, schedules or call logs; use only made-up sample data (names ending in "Sample").

## Tests and build
- Web app: `npm test`
- Python version: `python -m pytest -q`
- Single-file app: `python3 scripts/build_standalone.py` writes `dist/shift-scheduler.html` (gitignored). The app must keep working offline: no CDN links or network requests.

## Docs
- Record significant choices in `docs/decisions.md` and settled requirements in `docs/requirements.md`.
