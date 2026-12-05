"""Local web page for running the scheduler with a shift-length slider.

Run:  streamlit run app/streamlit_app.py
Everything runs on your machine; staff data is never uploaded anywhere.
"""

from __future__ import annotations

import csv
import io
from dataclasses import replace
from pathlib import Path

import streamlit as st

from shift_scheduler.audit import audit
from shift_scheduler.coverage import describe_blocks
from shift_scheduler.io import InputError, load_input, load_rules
from shift_scheduler.models import Issue
from shift_scheduler.report import by_person_rows, by_shift_rows, conflict_rows, hours_rows, markdown, summary_line
from shift_scheduler.solver import solve

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RULES = ROOT / "config" / ("rules.yaml" if (ROOT / "config" / "rules.yaml").exists() else "rules.example.yaml")
DEFAULT_DATA = ROOT / "data" / "sample"


def to_csv(rows: list[dict]) -> str:
    if not rows:
        return ""
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()


st.set_page_config(page_title="Shift scheduler", layout="wide")
st.title("Shift scheduler")

with st.sidebar:
    st.header("Inputs")
    data_dir = st.text_input("Data folder", str(DEFAULT_DATA))
    rules_path = st.text_input("Rules file", str(DEFAULT_RULES))

try:
    rules = load_rules(rules_path)
except (InputError, ValueError, FileNotFoundError) as e:
    st.error(f"Could not read rules: {e}")
    st.stop()

cov = rules.coverage
if cov is None:
    st.warning("The rules file has no coverage section, so there is no shift length to adjust. Shifts come from shifts.csv.")
else:
    with st.sidebar:
        st.header("Shift length")
        target = st.slider(
            "Average shift length (hours)",
            min_value=float(cov.shift_length_min_hours),
            max_value=float(cov.shift_length_max_hours),
            value=float(min(max(cov.target_shift_hours, cov.shift_length_min_hours), cov.shift_length_max_hours)),
            step=float(cov.shift_length_step_hours),
        )
        cov = replace(cov, target_shift_hours=target)
        rules = replace(rules, coverage=cov)
        blocks = describe_blocks(cov, rules.max_shift_length_hours)
        st.markdown(f"**{len(blocks)} shift(s) per space per day**")
        for b in blocks:
            st.markdown(f"- {b}")
        if rules.max_shift_length_hours and target > rules.max_shift_length_hours:
            st.caption(f"Capped by the {rules.max_shift_length_hours:g}h max shift length rule.")
        st.caption(
            f"Office {cov.open_time:%H:%M}–{cov.close_time:%H:%M}; spaces: "
            + ", ".join(s.name for s in cov.spaces)
        )

try:
    data = load_input(data_dir, rules)
except (InputError, ValueError, FileNotFoundError) as e:
    st.error(f"Could not read data: {e}")
    st.stop()

with st.spinner("Building schedule..."):
    result = solve(data, rules)
    for problem in audit(result):
        result.issues.append(Issue("error", "audit_failed", f"Hard-rule audit failed: {problem}"))

errors = [i for i in result.issues if i.severity == "error"]
(st.warning if errors else st.success)(summary_line(result))

tab_shift, tab_person, tab_conflicts, tab_hours = st.tabs(
    ["By shift", "By person", f"Conflicts ({len(errors)})", "Hours"]
)
shift_rows, person_rows, conflicts, hours = by_shift_rows(result), by_person_rows(result), conflict_rows(result), hours_rows(result)
with tab_shift:
    st.dataframe(shift_rows, use_container_width=True, hide_index=True)
with tab_person:
    st.dataframe(person_rows, use_container_width=True, hide_index=True)
with tab_conflicts:
    if conflicts:
        st.dataframe(conflicts, use_container_width=True, hide_index=True)
    else:
        st.write("No conflicts. Every shift is covered.")
with tab_hours:
    st.dataframe(hours, use_container_width=True, hide_index=True)

st.subheader("Download")
cols = st.columns(5)
downloads = [
    ("schedule_by_shift.csv", to_csv(shift_rows)),
    ("schedule_by_person.csv", to_csv(person_rows)),
    ("conflicts.csv", to_csv(conflicts)),
    ("hours_summary.csv", to_csv(hours)),
    ("schedule.md", markdown(result)),
]
for col, (name, content) in zip(cols, downloads):
    col.download_button(name, content, file_name=name)
