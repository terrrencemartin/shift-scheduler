"""Command line: python -m shift_scheduler --data data/sample --rules config/rules.example.yaml"""

from __future__ import annotations

import argparse
import sys
from dataclasses import replace

from .audit import audit
from .io import InputError, load_input, load_rules
from .models import Issue
from .report import summary_line, write_outputs
from .solver import Result, solve


def run(data_dir, rules_path, target_shift_hours: float | None = None) -> Result:
    """Load, solve and audit. Raises InputError for malformed input."""
    rules = load_rules(rules_path)
    if target_shift_hours is not None:
        if rules.coverage is None:
            raise InputError("--shift-hours needs a coverage section in the rules file")
        rules = replace(rules, coverage=replace(rules.coverage, target_shift_hours=target_shift_hours))
    data = load_input(data_dir, rules)
    result = solve(data, rules)
    for problem in audit(result):
        result.issues.append(Issue("error", "audit_failed", f"Hard-rule audit failed: {problem}"))
    return result


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="shift_scheduler", description="Build a shift schedule and a conflict report.")
    ap.add_argument("--data", default="data/sample", help="directory with staff/availability/... CSVs")
    ap.add_argument("--rules", default="config/rules.example.yaml", help="rules YAML")
    ap.add_argument("--out", default="output", help="where to write the schedule files")
    ap.add_argument("--shift-hours", type=float, help="override coverage.target_shift_hours")
    args = ap.parse_args(argv)

    try:
        result = run(args.data, args.rules, args.shift_hours)
    except (InputError, ValueError, FileNotFoundError) as e:
        print(f"Input error: {e}", file=sys.stderr)
        return 1
    paths = write_outputs(result, args.out)
    print(summary_line(result))
    for p in paths:
        print(f"  wrote {p}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
