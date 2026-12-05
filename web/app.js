/*
 * UI for the shift scheduler. Everything is kept in this browser's localStorage;
 * nothing is sent anywhere. Use Export/Import to move data between machines.
 */
(function () {
  'use strict';
  const C = window.SchedulerCore;
  const STORAGE_KEY = 'shift-scheduler-web-v1';
  const HOUR = 48; // calendar pixels per hour; matches --hour in index.html
  const BAND_HINT = (s) => ({
    morning: `before ${s.bandStarts.midday}`,
    midday: `${s.bandStarts.midday}–${s.bandStarts.afternoon}`,
    afternoon: `${s.bandStarts.afternoon}–${s.bandStarts.evening}`,
    evening: `after ${s.bandStarts.evening}`,
  });

  // ------------------------------------------------------------ state

  let state = load();
  let result = null;
  let stale = true;
  const ui = { tab: 'workers', selected: state.workers[0] ? state.workers[0].id : null, form: null, formError: '', staffError: '', upload: null };

  function todayMonday() {
    const d = new Date();
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return C.mondayOf(iso);
  }

  function emptyState() {
    return { version: 1, settings: C.defaultSettings(todayMonday()), workers: [], callVolume: null };
  }

  let storageOk = true;
  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return sanitize(JSON.parse(raw));
    } catch (e) {
      storageOk = false;
    }
    return emptyState();
  }

  function save() {
    stale = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      storageOk = false;
    }
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /** Accept only the fields we know, with sane types (imported files are untrusted). */
  function sanitize(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.workers)) throw new Error('Not a shift scheduler data file');
    const settings = C.normalizeSettings(data.settings || {});
    settings.weekStart = C.mondayOf(validDate(settings.weekStart) ? settings.weekStart : todayMonday());
    settings.openDays = (settings.openDays || []).map(Number).filter((d) => d >= 0 && d <= 6);
    const bands = C.BANDS.map((b) => b.key);
    const spaceNames = settings.spaces.map((sp) => sp.name);
    const workers = data.workers.map((w) => ({
      id: String(w.id || uid()),
      name: String(w.name || 'Unnamed').slice(0, 80),
      role: w.role === 'staff' ? 'staff' : 'student',
      workDays: [...new Set((Array.isArray(w.workDays) ? w.workDays : [0, 1, 2, 3, 4]).map(Number))].filter((d) => d >= 0 && d <= 6).sort(),
      workStart: validTime(w.workStart) ? w.workStart : '09:00',
      workEnd: validTime(w.workEnd) && (!validTime(w.workStart) || C.toMin(w.workEnd) > C.toMin(w.workStart)) ? w.workEnd : '17:00',
      workSpace: spaceNames.includes(w.workSpace) ? w.workSpace : (spaceNames[0] || ''),
      maxHoursPerWeek: Number(w.maxHoursPerWeek) > 0 ? Number(w.maxHoursPerWeek) : null,
      preferredTimes: (Array.isArray(w.preferredTimes) ? w.preferredTimes : []).filter((b) => bands.includes(b)),
      commitments: (Array.isArray(w.commitments) ? w.commitments : [])
        .filter((c) => validTime(c.start) && validTime(c.end) && C.toMin(c.end) > C.toMin(c.start))
        .map((c) => ({
          id: String(c.id || uid()),
          label: String(c.label || '').slice(0, 80),
          start: c.start,
          end: c.end,
          location: c.location === 'off' ? 'off' : 'on',
          repeat: c.repeat === 'once' ? 'once' : 'weekly',
          day: Math.min(6, Math.max(0, Number(c.day) || 0)),
          date: c.repeat === 'once' && validDate(c.date) ? c.date : null,
        }))
        .filter((c) => c.repeat === 'weekly' || c.date),
    }));
    return { version: 1, settings, workers, callVolume: sanitizeVolume(data.callVolume) };
  }

  /** Imported call-volume profiles hold only numbers and dates; drop anything else. */
  function sanitizeVolume(v) {
    if (!v || typeof v !== 'object') return null;
    const nums = (a, n) => Array.isArray(a) && a.length === n && a.every((x) => typeof x === 'number' && x >= 0 && Number.isFinite(x));
    if (!Array.isArray(v.avg) || v.avg.length !== 7 || !v.avg.every((row) => nums(row, 24))) return null;
    if (!validDate(v.firstDate) || !validDate(v.lastDate)) return null;
    const count = (x) => (Number(x) >= 0 ? Number(x) : 0);
    return {
      version: 1,
      source: String(v.source || '').slice(0, 120),
      firstDate: v.firstDate,
      lastDate: v.lastDate,
      totalCalls: count(v.totalCalls),
      rowsUsed: count(v.rowsUsed),
      rowsSkipped: count(v.rowsSkipped),
      rowsFiltered: count(v.rowsFiltered),
      daysPerWeekday: nums(v.daysPerWeekday, 7) ? v.daysPerWeekday.slice() : [1, 1, 1, 1, 1, 1, 1],
      avg: v.avg.map((row) => row.slice()),
    };
  }

  function validTime(t) { try { C.toMin(t); return true; } catch (e) { return false; } }
  function validDate(d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && !Number.isNaN(Date.parse(d)); }

  /** Made-up call volume: busy Mondays, slow Fridays, late-morning and mid-afternoon peaks. */
  function sampleVolume() {
    const perHour = { 7: 1, 8: 4, 9: 7, 10: 10, 11: 11, 12: 7, 13: 8, 14: 10, 15: 9, 16: 6, 17: 3 };
    const dayFactor = [1.6, 1, 1, 1.1, 0.6, 0, 0];
    const avg = dayFactor.map((f) => Array.from({ length: 24 }, (_, h) => Math.round((perHour[h] || 0) * f * 0.85 * 100) / 100));
    const total = avg.reduce((n, row) => n + row.reduce((a, b) => a + b, 0), 0) * 4;
    return { version: 1, source: 'Made-up sample data', firstDate: C.addDays(state.settings.weekStart, -28), lastDate: C.addDays(state.settings.weekStart, -3),
      totalCalls: Math.round(total), rowsUsed: Math.round(total), rowsSkipped: 0, rowsFiltered: 0, daysPerWeekday: [4, 4, 4, 4, 4, 4, 4], avg };
  }

  function sampleState() {
    const s = C.defaultSettings(state.settings.weekStart);
    const wk = (day, start, end, location, label) => ({ id: uid(), label, day, start, end, location, repeat: 'weekly', date: null });
    const once = (day, start, end, location, label) => ({ id: uid(), label, day, start, end, location, repeat: 'once', date: C.addDays(s.weekStart, day) });
    const w = (name, preferredTimes, commitments, maxHoursPerWeek = null) => newWorker('student', { name, preferredTimes, commitments, maxHoursPerWeek });
    const staffer = (name, workDays, workStart, workEnd, workSpace) => newWorker('staff', { name, workDays, workStart, workEnd, workSpace });
    return {
      version: 1,
      settings: s,
      callVolume: sampleVolume(),
      workers: [
        staffer('Pat Sample', [0, 1, 2, 3, 4], '07:30', '11:30', 'Walk-in'),
        staffer('Lee Sample', [0, 3], '10:00', '14:00', 'Call Center'),
        w('Alex Sample', ['morning'], [wk(1, '13:00', '14:15', 'on', 'Biology class'), wk(3, '13:00', '14:15', 'on', 'Biology class')]),
        w('Jordan Sample', ['afternoon'], [wk(0, '11:30', '12:45', 'on', 'Statistics lecture'), wk(2, '11:30', '12:45', 'on', 'Statistics lecture'), wk(4, '08:00', '12:00', 'off', 'Part-time job')]),
        w('Taylor Sample', ['morning'], [wk(2, '13:00', '16:00', 'on', 'Chemistry lab'), once(3, '10:00', '11:00', 'off', "Doctor's appointment")]),
        w('Morgan Sample', ['afternoon', 'evening'], [wk(0, '08:00', '09:15', 'on', 'Calculus'), wk(2, '08:00', '09:15', 'on', 'Calculus'), wk(4, '08:00', '09:15', 'on', 'Calculus')]),
        w('Casey Sample', ['morning', 'midday'], [wk(1, '07:00', '08:30', 'off', 'Swim practice'), wk(3, '07:00', '08:30', 'off', 'Swim practice')], 12),
        w('Riley Sample', ['midday', 'afternoon'], [wk(1, '09:00', '10:15', 'on', 'Spanish'), wk(3, '09:00', '10:15', 'on', 'Spanish')]),
        w('Sam Sample', [], [wk(0, '13:00', '17:00', 'off', 'Volunteering')]),
        w('Drew Sample', ['afternoon'], [wk(0, '18:00', '19:15', 'on', 'History seminar'), wk(2, '18:00', '19:15', 'on', 'History seminar')]),
      ],
    };
  }

  // ------------------------------------------------------------ helpers

  const $ = (sel, root = document) => root.querySelector(sel);
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function worker(id) { return state.workers.find((w) => w.id === id); }
  function newWorker(role, extra = {}) {
    return Object.assign({
      id: uid(), name: role === 'staff' ? `Staff ${state.workers.length + 1}` : `Student ${state.workers.length + 1}`, role,
      maxHoursPerWeek: null, preferredTimes: [], commitments: [],
      workDays: [0, 1, 2, 3, 4], workStart: '09:00', workEnd: '17:00', workSpace: state.settings.spaces[0] ? state.settings.spaces[0].name : '',
    }, extra);
  }
  const isStaff = (w) => C.isStaff(w);
  /** "Mon, Wed, Fri" or "Mon–Fri" */
  function daysText(days) {
    const d = [...days].sort((a, b) => a - b);
    if (!d.length) return 'no days';
    const run = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
    const n = (i) => C.DAY_NAMES[i].slice(0, 3);
    return run && d.length > 2 ? `${n(d[0])}–${n(d[d.length - 1])}` : d.map(n).join(', ');
  }
  function staffHoursPerWeek(w) {
    try { return Math.max(0, (C.toMin(w.workEnd) - C.toMin(w.workStart)) / 60) * w.workDays.length; } catch (e) { return 0; }
  }
  function dayLabel(date) {
    const d = new Date(`${date}T00:00:00Z`);
    return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  function longDayLabel(date) {
    const d = new Date(`${date}T00:00:00Z`);
    return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  function hours(h) { return `${Math.round(h * 100) / 100}h`; }

  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  function csv(rows) {
    if (!rows.length) return '';
    const cols = Object.keys(rows[0]);
    const cell = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@]/.test(s)) s = `'${s}`; // keep spreadsheets from running it as a formula
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
  }

  // ------------------------------------------------------------ render

  function render() {
    document.querySelectorAll('nav.tabs button').forEach((b) => {
      if (b.dataset.tab === ui.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    $('#week-start').value = state.settings.weekStart;
    const app = $('#app');
    const warn = storageOk ? '' : '<div class="banner warn no-print">This browser is not letting the page save. Your changes last until you close the tab; use Export data to keep them.</div>';
    const head = PAGE_HEADS[ui.tab];
    const top = `<div class="page-head"><h1>${head[0]}</h1><p>${head[1]}</p></div>` + warn;
    if (ui.tab === 'workers') app.innerHTML = top + renderWorkers();
    else if (ui.tab === 'settings') app.innerHTML = top + renderSettings();
    else if (ui.tab === 'volume') app.innerHTML = top + renderVolume();
    else {
      if (stale && state.workers.length) build();
      app.innerHTML = top + renderSchedule();
    }
  }

  const PAGE_HEADS = {
    workers: ['Workers', 'Staff keep the same hours every week. Students get shifts around their classes and appointments, never over a busy time.'],
    settings: ['Settings', 'Office hours, the spaces to staff, how long shifts run and the rules every schedule keeps.'],
    volume: ['Call volume', 'Import a Zoom call log to see busy and slow days and staff the call center to match.'],
    schedule: ['Schedule', 'Staff hours first, then student shifts for what is left, and why any time is still open.'],
  };

  // ---- workers tab

  function renderWorkers() {
    const card = (w) => isStaff(w) ? `
      <button class="item" data-action="select-worker" data-id="${esc(w.id)}" aria-current="${w.id === ui.selected}">
        <div class="who">${esc(w.name)}</div>
        <div class="small">${esc(daysText(w.workDays))} · ${esc(w.workStart)}–${esc(w.workEnd)}</div>
        <div class="small muted">${esc(w.workSpace)} · ${hours(staffHoursPerWeek(w))} a week</div>
      </button>` : `
      <button class="item" data-action="select-worker" data-id="${esc(w.id)}" aria-current="${w.id === ui.selected}">
        <div class="who">${esc(w.name)}</div>
        <div>${w.preferredTimes.map((b) => `<span class="tag">${esc(b)}</span>`).join('') || '<span class="small muted">no preferred times</span>'}</div>
        <div class="small muted">${w.commitments.length} busy time${w.commitments.length === 1 ? '' : 's'}</div>
      </button>`;
    const staffList = state.workers.filter(isStaff), students = state.workers.filter((w) => !isStaff(w));
    const list = `
      <h2 class="list-head">Staff <span class="muted small">${staffList.length}</span></h2>
      ${staffList.map(card).join('') || '<p class="small muted">Staff work the same hours every week. They are placed first.</p>'}
      <button class="btn" data-action="add-staff">Add staff member</button>
      <h2 class="list-head">Students <span class="muted small">${students.length}</span></h2>
      ${students.map(card).join('') || '<p class="small muted">Students get generated shifts around their busy times.</p>'}`;
    const w = worker(ui.selected);
    return `
      <div class="workers-layout">
        <div class="worker-list">
          ${list}
          <button class="btn" data-action="add-worker">Add student</button>
        </div>
        <div class="stack">${w ? renderWorkerEditor(w) : `<div class="card empty"><p><b>No workers yet.</b></p><p>Add a staff member or a student, or open <b>Data</b> and load the sample to try it with made-up people.</p></div>`}</div>
      </div>`;
  }

  function roleSwitch(w) {
    const opt = (role, label) => `<label class="chip"><input type="radio" name="role" data-action="set-role" value="${role}" ${w.role === role ? 'checked' : ''}>${label}</label>`;
    return `<div class="field"><span id="role-label">Role</span><div class="chips" role="radiogroup" aria-labelledby="role-label">${opt('student', 'Student')}${opt('staff', 'Staff')}</div></div>`;
  }

  function renderStaffEditor(w) {
    const s = state.settings;
    const days = C.DAY_NAMES.map((n, i) => `<label class="chip"><input type="checkbox" data-action="toggle-workday" data-day="${i}" ${w.workDays.includes(i) ? 'checked' : ''}>${n.slice(0, 3)}</label>`).join('');
    const spaces = s.spaces.map((sp) => `<option ${sp.name === w.workSpace ? 'selected' : ''}>${esc(sp.name)}</option>`).join('');
    const closed = w.workDays.filter((d) => !s.openDays.includes(d));
    return `
      <div class="card">
        <div class="row">
          <label class="field" style="flex:1;min-width:200px"><span>Name</span>
            <input type="text" data-field="worker-name" value="${esc(w.name)}" maxlength="80"></label>
          ${roleSwitch(w)}
          <button class="btn danger" data-action="delete-worker">Delete staff member</button>
        </div>
      </div>
      <div class="card stack">
        <h2>Regular hours</h2>
        <div class="field"><span id="workdays-label">Workdays</span>
          <div class="chips" role="group" aria-labelledby="workdays-label">${days}</div></div>
        <div class="row">
          <label class="field"><span>Starts</span><input type="time" data-field="work-start" value="${esc(w.workStart)}" step="900"></label>
          <label class="field"><span>Ends</span><input type="time" data-field="work-end" value="${esc(w.workEnd)}" step="900"></label>
          <label class="field"><span>Works in</span><select data-field="work-space">${spaces}</select></label>
        </div>
        ${ui.staffError ? `<p class="error" role="alert">${esc(ui.staffError)}</p>` : ''}
        <p class="note">${hours(staffHoursPerWeek(w))} a week: ${esc(w.workStart)}–${esc(w.workEnd)} on ${esc(daysText(w.workDays))}, every week.
          These hours go on the schedule first and count toward the people ${esc(w.workSpace)} needs; students fill what is left.
          Rebuilding the schedule never changes them. Only an edit here does.</p>
        ${closed.length ? `<p class="note">The office is closed on ${esc(daysText(closed))}, so those hours show on the schedule but cover nothing.</p>` : ''}
      </div>`;
  }

  function renderWorkerEditor(w) {
    if (isStaff(w)) return renderStaffEditor(w);
    const s = state.settings;
    const hint = BAND_HINT(s);
    const prefs = C.BANDS.map((b) => `
      <label class="chip"><input type="checkbox" data-action="toggle-pref" data-band="${b.key}" ${w.preferredTimes.includes(b.key) ? 'checked' : ''}>
        ${b.label} <span class="small muted">${esc(hint[b.key])}</span></label>`).join('');
    return `
      <div class="card">
        <div class="row">
          <label class="field" style="flex:1;min-width:200px"><span>Name</span>
            <input type="text" data-field="worker-name" value="${esc(w.name)}" maxlength="80"></label>
          <label class="field"><span>Weekly hour limit</span>
            <input type="number" min="1" step="0.5" data-field="worker-max" value="${w.maxHoursPerWeek || ''}" placeholder="default ${esc(s.maxHoursPerWeek)}"></label>
          ${roleSwitch(w)}
          <button class="btn danger" data-action="delete-worker">Delete student</button>
        </div>
        <p class="small muted" style="margin:6px 0 0">Leave the hour limit blank to use the default of ${esc(s.maxHoursPerWeek)}h. A personal limit can only be lower.</p>
      </div>
      <div class="card">
        <h2>Preferred shift times</h2>
        <div class="chips" role="group" aria-label="Preferred shift times">${prefs}</div>
        <p class="small muted" style="margin:8px 0 0">Guidance only: when several shifts fit, the scheduler leans toward these. Choose none for no preference.</p>
      </div>
      <div class="card">
        <h2>Busy times</h2>
        <p class="small muted" style="margin:0 0 10px">Click an empty spot on the calendar to add a commitment, or click one to edit it. Shifts never overlap busy times.
          Off-campus commitments also block ${esc(s.travelBufferMinutes)} min of travel before and after (striped).</p>
        <div class="busy-layout">
          <div>${renderCalendar(w)}
            <div class="legend"><span><i style="background:color-mix(in oklab, var(--ink) 12%, var(--bg));box-shadow:inset 3px 0 var(--ink)"></i>On campus</span>
              <span><i style="background:var(--warm-soft);box-shadow:inset 3px 0 var(--warm)"></i>Off campus</span>
              <span><i style="background:repeating-linear-gradient(45deg, color-mix(in oklab, var(--warm) 35%, transparent) 0 3px, transparent 3px 6px)"></i>Travel buffer</span>
              <span><i style="background:color-mix(in oklab, var(--ink) 8%, transparent)"></i>Office hours</span></div>
          </div>
          ${renderCommitmentForm(w)}
        </div>
        ${renderCommitmentList(w)}
      </div>`;
  }

  function calendarRange(w) {
    const s = state.settings;
    let lo = Math.floor(C.toMin(s.officeOpen) / 60), hi = Math.ceil(C.toMin(s.officeClose) / 60);
    for (const c of w.commitments) {
      lo = Math.min(lo, Math.floor(C.toMin(c.start) / 60));
      hi = Math.max(hi, Math.ceil(C.toMin(c.end) / 60));
    }
    return [Math.max(0, Math.min(lo, 7)), Math.min(24, Math.max(hi + 1, 20))];
  }

  function renderCalendar(w) {
    const s = state.settings;
    const [lo, hi] = calendarRange(w);
    const px = HOUR / 60;
    const height = (hi - lo) * HOUR;
    const y = (min) => (min - lo * 60) * px;
    const buffer = Number(s.travelBufferMinutes) || 0;
    let html = '<div class="cal" role="grid" aria-label="Weekly busy times"><div class="head"></div>';
    for (let d = 0; d < 7; d++) {
      const date = C.addDays(s.weekStart, d);
      html += `<div class="head ${s.openDays.includes(d) ? '' : 'closed'}"><abbr title="${esc(longDayLabel(date))}" style="text-decoration:none">${C.DAY_NAMES[d].slice(0, 3)} ${Number(date.slice(8))}</abbr></div>`;
    }
    html += `<div class="axis" style="height:${height}px">`;
    for (let h = lo + 1; h < hi; h++) html += `<span style="top:${(h - lo) * HOUR}px">${String(h).padStart(2, '0')}:00</span>`;
    html += '</div>';
    for (let d = 0; d < 7; d++) {
      const date = C.addDays(s.weekStart, d);
      html += `<div class="col" style="height:${height}px" data-action="cal-click" data-day="${d}" title="Click to add a commitment on ${esc(C.DAY_NAMES[d])}">`;
      if (s.openDays.includes(d)) {
        html += `<div class="office" style="top:${y(C.toMin(s.officeOpen))}px;height:${(C.toMin(s.officeClose) - C.toMin(s.officeOpen)) * px}px"></div>`;
      }
      for (const c of C.occurrences(w, date)) {
        const a = C.toMin(c.start), b = C.toMin(c.end);
        if (c.location === 'off' && buffer) {
          html += `<div class="buffer" style="top:${y(a - buffer)}px;height:${buffer * px}px"></div>`;
          html += `<div class="buffer" style="top:${y(b)}px;height:${buffer * px}px"></div>`;
        }
        const editing = ui.form && ui.form.id === c.id ? ' editing' : '';
        const where = c.location === 'off' ? 'Off campus' : 'On campus';
        const rep = c.repeat === 'once' ? ', this week only' : ', every week';
        html += `<div class="ev ${c.location}${editing}" style="top:${y(a)}px;height:${Math.max(16, (b - a) * px)}px"
          data-action="edit-commitment" data-id="${esc(c.id)}" role="button" tabindex="0"
          aria-label="${esc(`${c.label || 'Busy'}, ${C.DAY_NAMES[d]} ${c.start} to ${c.end}, ${where}${rep}`)}"
          title="${esc(`${c.label || 'Busy'} ${c.start}–${c.end} · ${where}${rep}`)}">
          <b class="ev-line">${esc(c.label || 'Busy')}</b><span class="ev-line">${esc(c.start)}–${esc(c.end)}${c.repeat === 'once' ? ' · once' : ''}</span></div>`;
      }
      html += '</div>';
    }
    return html + '</div>';
  }

  function blankForm(day = 0, start = '09:00', end = '10:00') {
    return { id: null, label: '', day, start, end, location: 'on', repeat: 'weekly' };
  }

  function renderCommitmentForm(w) {
    const f = ui.form || blankForm();
    const days = C.DAY_NAMES.map((n, i) => `<option value="${i}" ${Number(f.day) === i ? 'selected' : ''}>${n}</option>`).join('');
    const date = C.addDays(state.settings.weekStart, Number(f.day));
    const radio = (name, value, label, current) =>
      `<label><input type="radio" name="${name}" value="${value}" ${current === value ? 'checked' : ''}>${label}</label>`;
    return `
      <form class="card stack" id="commitment-form" style="background:#fafbfc" novalidate>
        <h3>${f.id ? 'Edit commitment' : 'Add a commitment'}</h3>
        <label class="field"><span>What is it?</span>
          <input type="text" name="label" value="${esc(f.label)}" placeholder="e.g. Biology class" maxlength="80"></label>
        <div class="row">
          <label class="field"><span>Day</span><select name="day">${days}</select></label>
          <label class="field"><span>Start</span><input type="time" name="start" value="${esc(f.start)}" step="300" required></label>
          <label class="field"><span>End</span><input type="time" name="end" value="${esc(f.end)}" step="300" required></label>
        </div>
        <div class="field"><span>Where</span>
          <div class="seg" role="radiogroup" aria-label="Where">${radio('location', 'on', 'On campus', f.location)}${radio('location', 'off', 'Off campus', f.location)}</div></div>
        <div class="field"><span>How often</span>
          <div class="seg" role="radiogroup" aria-label="How often">${radio('repeat', 'weekly', 'Every week', f.repeat)}${radio('repeat', 'once', `Only ${esc(dayLabel(date))}`, f.repeat)}</div></div>
        ${ui.formError ? `<div class="error" role="alert">${esc(ui.formError)}</div>` : ''}
        <div class="row">
          <button class="btn primary" type="submit">${f.id ? 'Save changes' : 'Add busy time'}</button>
          ${f.id ? '<button class="btn danger" type="button" data-action="delete-commitment">Delete</button>' : ''}
          ${f.id ? '<button class="btn" type="button" data-action="cancel-commitment">Cancel</button>' : ''}
        </div>
      </form>`;
  }

  function renderCommitmentList(w) {
    if (!w.commitments.length) return '';
    const sorted = w.commitments.slice().sort((a, b) =>
      (a.repeat === 'once' ? C.weekday(a.date) : a.day) - (b.repeat === 'once' ? C.weekday(b.date) : b.day) || C.toMin(a.start) - C.toMin(b.start));
    const rows = sorted.map((c) => {
      const when = c.repeat === 'once' ? `${longDayLabel(c.date)} only` : `Every ${C.DAY_NAMES[c.day]}`;
      const outside = c.repeat === 'once' && (c.date < state.settings.weekStart || c.date > C.addDays(state.settings.weekStart, 6));
      return `<tr><td>${esc(c.label || 'Busy')}</td><td>${esc(when)}${outside ? ' <span class="tag">other week</span>' : ''}</td>
        <td>${esc(c.start)}–${esc(c.end)}</td><td>${c.location === 'off' ? 'Off campus' : 'On campus'}</td>
        <td><button class="btn small" data-action="edit-commitment" data-id="${esc(c.id)}">Edit</button></td></tr>`;
    }).join('');
    return `<details style="margin-top:12px"><summary>All busy times as a list (${w.commitments.length})</summary>
      <table><thead><tr><th>What</th><th>When</th><th>Time</th><th>Where</th><th></th></tr></thead><tbody>${rows}</tbody></table></details>`;
  }

  // ---- settings tab

  function blocksPreview(s) {
    try {
      const blocks = C.dayBlocks(s);
      const items = blocks.map(([a, b]) => `<span class="tag" style="font-size:12px">${C.fmtRange(a, b)} · ${C.bandOf(a, b, s)}</span>`).join('');
      const avg = blocks.reduce((n, [a, b]) => n + (b - a), 0) / blocks.length / 60;
      return `<div><b>${blocks.length} shift${blocks.length === 1 ? '' : 's'}</b> per space per day, ${hours(avg)} each on average:</div><div class="blocks">${items}</div>`;
    } catch (e) {
      return `<div class="error">${esc(e.message)}</div>`;
    }
  }

  function num(field, value, attrs = '') {
    return `<input type="number" data-setting="${field}" value="${esc(value)}" ${attrs}>`;
  }

  function renderSettings() {
    const s = state.settings;
    const days = C.DAY_NAMES.map((n, i) => `<label class="chip"><input type="checkbox" data-action="toggle-day" data-day="${i}" ${s.openDays.includes(i) ? 'checked' : ''}>${n.slice(0, 3)}</label>`).join('');
    const spaces = s.spaces.map((sp, i) => `
      <div class="space-row">
        <label class="field"><span>Name</span><input type="text" data-space="${i}" data-key="name" value="${esc(sp.name)}" maxlength="60"></label>
        <label class="field"><span>People at a time</span><input type="number" min="1" step="1" data-space="${i}" data-key="headcount" value="${esc(sp.headcount)}"></label>
        <button class="btn small danger" data-action="remove-space" data-index="${i}" ${s.spaces.length === 1 ? 'disabled' : ''}>Remove space</button>
      </div>`).join('');
    return `
      <div class="settings-grid">
        <div class="card stack">
          <h2>Shift length</h2>
          <label class="field" for="shift-slider"><span>Average shift length</span></label>
          <div class="slider-row">
            <span class="small muted">${hours(s.shiftLengthMin)}</span>
            <input type="range" id="shift-slider" min="${s.shiftLengthMin}" max="${s.shiftLengthMax}" step="${s.shiftLengthStep}" value="${s.targetShiftHours}">
            <span class="small muted">${hours(s.shiftLengthMax)}</span>
            <span class="slider-value" id="slider-value">${hours(s.targetShiftHours)}</span>
          </div>
          <div id="blocks-preview">${blocksPreview(s)}</div>
          <div class="row">
            <label class="field"><span>Longest allowed shift (h)</span>${num('maxShiftHours', s.maxShiftHours, 'min="1" step="0.5"')}</label>
            <label class="field"><span>Slider min (h)</span>${num('shiftLengthMin', s.shiftLengthMin, 'min="0.5" step="0.25"')}</label>
            <label class="field"><span>Slider max (h)</span>${num('shiftLengthMax', s.shiftLengthMax, 'min="1" step="0.25"')}</label>
          </div>
        </div>
        <div class="card stack">
          <h2>Office</h2>
          <div class="row">
            <label class="field"><span>Opens</span><input type="time" data-setting="officeOpen" value="${esc(s.officeOpen)}" step="300"></label>
            <label class="field"><span>Closes</span><input type="time" data-setting="officeClose" value="${esc(s.officeClose)}" step="300"></label>
          </div>
          <div class="field"><span>Open days</span><div class="chips">${days}</div></div>
          <div><h3>Spaces to staff</h3>${spaces}<button class="btn small" data-action="add-space">Add space</button></div>
        </div>
        <div class="card stack">
          <h2>Rules</h2>
          <p class="small muted" style="margin:0">These are never broken. A shift that can't be filled within them is left open and explained.</p>
          <div class="row">
            <label class="field"><span>Max hours per week</span>${num('maxHoursPerWeek', s.maxHoursPerWeek, 'min="1" step="0.5"')}</label>
            <label class="field"><span>Min rest between shifts (h)</span>${num('minRestHours', s.minRestHours, 'min="0" step="0.5"')}</label>
            <label class="field"><span>Travel buffer, off campus (min)</span>${num('travelBufferMinutes', s.travelBufferMinutes, 'min="0" step="5"')}</label>
          </div>
          <p class="small muted" style="margin:0">With ${esc(s.minRestHours)}h minimum rest, nobody works two shifts in the same day. Set it to 0 to allow back-to-back shifts.</p>
        </div>
        <div class="card stack">
          <h2>Preferences</h2>
          <div class="row">
            <label class="field"><span>Midday starts</span><input type="time" data-band="midday" value="${esc(s.bandStarts.midday)}"></label>
            <label class="field"><span>Afternoon starts</span><input type="time" data-band="afternoon" value="${esc(s.bandStarts.afternoon)}"></label>
            <label class="field"><span>Evening starts</span><input type="time" data-band="evening" value="${esc(s.bandStarts.evening)}"></label>
          </div>
          <p class="small muted" style="margin:0">A shift counts as morning, midday, afternoon or evening by the time at its middle.</p>
          <div class="row">
            <label class="field"><span>"Next to class" means within (min)</span>${num('nearClassMinutes', s.nearClassMinutes, 'min="0" step="15"')}</label>
          </div>
          <h3>How much each goal counts</h3>
          <div class="row">
            <label class="field"><span>Preferred time</span><input type="number" min="0" step="0.5" data-weight="preferredTime" value="${esc(s.weights.preferredTime)}"></label>
            <label class="field"><span>Next to class</span><input type="number" min="0" step="0.5" data-weight="nextToClass" value="${esc(s.weights.nextToClass)}"></label>
            <label class="field"><span>Even hours (per hour of gap)</span><input type="number" min="0" step="0.5" data-weight="fairHours" value="${esc(s.weights.fairHours)}"></label>
          </div>
          <p class="small muted" style="margin:0">Keep "Preferred time" above "Next to class" so preferences come first and being next to class breaks ties. Filling shifts always comes before all of these.</p>
        </div>
      </div>`;
  }

  // ---- call volume tab

  function loadTag(load) {
    if (!load || load.label === 'normal') return '';
    const sign = load.pct > 0 ? '+' : '';
    return `<span class="tag load-${load.label}" title="${esc(`About ${load.calls} calls on an average ${C.DAY_NAMES[load.day]}, ${sign}${load.pct}% vs. the average open day`)}">${load.label === 'busy' ? 'Busy' : 'Slow'} ${sign}${load.pct}%</span>`;
  }

  function demandNote(sh) {
    if (sh.expectedCallsPerHour === undefined) return '';
    return `<div class="small muted">~${sh.expectedCallsPerHour} calls/h · needs ${sh.headcount}</div>`;
  }

  function columnSelect(key, value, headers, noneLabel) {
    const opts = [`<option value="-1" ${value < 0 ? 'selected' : ''}>${esc(noneLabel)}</option>`]
      .concat(headers.map((h, i) => `<option value="${i}" ${value === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`));
    return `<select data-map="${key}">${opts.join('')}</select>`;
  }

  function previewParse(row, m) {
    if (m.direction >= 0 && m.directionValue && !String(row[m.direction] || '').toLowerCase().includes(String(m.directionValue).toLowerCase())) return 'left out (direction)';
    let raw = '', ts = null;
    if (m.datetime >= 0) { raw = row[m.datetime] || ''; ts = C.parseTimestamp(raw, m.dateOrder); }
    else if (m.date >= 0) {
      raw = `${row[m.date] || ''} ${m.clock >= 0 ? row[m.clock] || '' : ''}`;
      ts = C.parseTimestamp(row[m.date] || '', m.dateOrder);
      if (ts && m.clock >= 0) ts.minute = C.parseClock(row[m.clock] || '');
    }
    if (!ts || ts.minute === null || ts.minute === undefined) return `can't read "${raw}"`;
    const n = m.count >= 0 ? ` × ${row[m.count]}` : '';
    return `${dayLabel(ts.date)} ${C.fmt(ts.minute)}${n}`;
  }

  function renderUpload() {
    const u = ui.upload;
    if (!u) return '';
    const m = u.mapping;
    const preview = u.data.slice(0, 6).map((r) => `<li>${esc(previewParse(r, m))}</li>`).join('');
    return `
      <div class="stack" style="margin-top:12px">
        <div><b>${esc(u.name)}</b> <span class="muted">· ${u.data.length} rows</span></div>
        <p class="small muted" style="margin:0">Check which columns to use. These were guessed from the column names.</p>
        <div class="row">
          <label class="field"><span>Date &amp; time</span>${columnSelect('datetime', m.datetime, u.headers, 'Separate date and time columns')}</label>
          ${m.datetime < 0 ? `<label class="field"><span>Date</span>${columnSelect('date', m.date, u.headers, 'None')}</label>
          <label class="field"><span>Time or hour</span>${columnSelect('clock', m.clock, u.headers, 'None')}</label>` : ''}
          <label class="field"><span>Dates are written</span><select data-map="dateOrder">
            <option value="mdy" ${m.dateOrder === 'mdy' ? 'selected' : ''}>Month/Day/Year</option>
            <option value="dmy" ${m.dateOrder === 'dmy' ? 'selected' : ''}>Day/Month/Year</option></select></label>
        </div>
        <div class="row">
          <label class="field"><span>Calls per row</span>${columnSelect('count', m.count, u.headers, 'Each row is one call')}</label>
          <label class="field"><span>Direction column</span>${columnSelect('direction', m.direction, u.headers, 'Count every row')}</label>
          ${m.direction >= 0 ? `<label class="field"><span>Only count rows containing</span><input type="text" data-map="directionValue" value="${esc(m.directionValue)}" placeholder="inbound"></label>` : ''}
        </div>
        <div><div class="small muted">How the first rows will be read:</div><ul class="small" style="margin:4px 0 0">${preview}</ul></div>
        ${u.error ? `<div class="error" role="alert">${esc(u.error)}</div>` : ''}
        <div class="row"><button class="btn primary go" data-action="volume-use">Import call data</button><button class="btn" data-action="volume-cancel">Cancel</button></div>
      </div>`;
  }

  function renderVolume() {
    const s = state.settings, cv = s.callVolume, v = state.callVolume;
    const importCard = `
      <div class="card">
        <h2>Import call volume</h2>
        <p class="small muted" style="margin:0 0 10px">Upload a call log exported from Zoom as CSV. One row per call works, and so does a report with a date, an hour and a call count.
          The scheduler learns which days and hours are busy and staffs the call center to match.
          <b>Only hourly totals are kept.</b> Names, phone numbers and the file itself are never saved.</p>
        <button class="btn primary" data-action="volume-choose">Choose call log</button>
        <input type="file" id="volume-file" accept=".csv,text/csv,.txt" hidden>
        ${renderUpload()}
      </div>`;
    if (!v) {
      return `<div class="stack">${importCard}${staffingCard(s, cv, null)}</div>`;
    }
    const loads = C.classifyDays(v, s);
    const days = s.openDays.slice().sort();
    const h0 = Math.floor(C.toMin(s.officeOpen) / 60), h1 = Math.ceil(C.toMin(s.officeClose) / 60);
    let max = 0;
    for (const d of days) for (let h = h0; h < h1; h++) max = Math.max(max, v.avg[d][h]);
    const heat = [];
    for (let h = h0; h < h1; h++) {
      const cells = days.map((d) => {
        const val = v.avg[d][h];
        const a = max ? (val / max) * 0.85 : 0;
        return `<td style="text-align:center;font-variant-numeric:tabular-nums;background:color-mix(in oklab, var(--ink) ${Math.round(a * 100)}%, var(--bg));color:${a > 0.45 ? 'var(--bg)' : 'inherit'}" title="${esc(`${C.DAY_NAMES[d]} ${String(h).padStart(2, '0')}:00, about ${val} calls`)}">${Math.round(val * 10) / 10}</td>`;
      }).join('');
      heat.push(`<tr><th scope="row">${String(h).padStart(2, '0')}:00</th>${cells}</tr>`);
    }
    const dayRow = days.map((d) => `<th style="text-align:center">${C.DAY_NAMES[d].slice(0, 3)}<br>${loadTag(loads[d]) || '<span class="tag">Normal</span>'}</th>`).join('');
    const summaryCard = `
      <div class="card">
        <div class="row" style="justify-content:space-between;align-items:start">
          <div><h2>Average calls by hour</h2>
            <div class="small muted">${esc(v.source || 'Imported file')} · ${esc(longDayLabel(v.firstDate))} to ${esc(longDayLabel(v.lastDate))} ·
              ${Math.round(v.totalCalls)} calls from ${v.rowsUsed} rows${v.rowsFiltered ? `, ${v.rowsFiltered} left out by direction` : ''}${v.rowsSkipped ? `, ${v.rowsSkipped} unreadable` : ''}</div></div>
          <button class="btn small danger" data-action="volume-remove">Remove call data</button>
        </div>
        <p class="small muted">Numbers are average calls in that hour on that weekday. A day is busy or slow when its total is at least ${esc(cv.busyThresholdPct)}% above or below the average open day.</p>
        <div style="overflow-x:auto"><table style="width:auto;min-width:420px"><thead><tr><th></th>${dayRow}</tr></thead><tbody>${heat.join('')}</tbody></table></div>
      </div>`;
    return `<div class="stack">${importCard}${summaryCard}${staffingCard(s, cv, v)}</div>`;
  }

  function staffingCard(s, cv, v) {
    const spaceOpts = s.spaces.map((sp) => `<option ${sp.name === cv.space ? 'selected' : ''}>${esc(sp.name)}</option>`).join('');
    let preview = '<p class="small muted" style="margin:0">Import a call log to see how many people each shift needs.</p>';
    if (v) {
      try {
        const shifts = C.generateShifts(s, v).filter((x) => x.space === cv.space);
        const blocks = [...new Set(shifts.map((x) => `${x.start}-${x.end}`))];
        const loads = C.classifyDays(v, s);
        const rows = s.openDays.slice().sort().map((d) => {
          const cells = blocks.map((b) => {
            const sh = shifts.find((x) => x.day === d && `${x.start}-${x.end}` === b);
            return sh ? `<td>${sh.headcount} ${sh.headcount === 1 ? 'person' : 'people'} <span class="small muted">~${sh.expectedCallsPerHour ?? 0} calls/h</span></td>` : '<td></td>';
          }).join('');
          return `<tr><th scope="row">${C.DAY_NAMES[d]} ${loadTag(loads[d])}</th>${cells}</tr>`;
        }).join('');
        const head = blocks.map((b) => { const [a, e] = b.split('-').map(Number); return `<th>${C.fmtRange(a, e)}</th>`; }).join('');
        preview = cv.enabled
          ? `<table><thead><tr><th>${esc(cv.space)}</th>${head}</tr></thead><tbody>${rows}</tbody></table>`
          : '<p class="small muted" style="margin:0">Turned off: every space uses its fixed headcount from Settings.</p>';
      } catch (e) {
        preview = `<div class="error">${esc(e.message)}</div>`;
      }
    }
    return `
      <div class="card stack">
        <h2>Staffing from call volume</h2>
        <label class="chip" style="width:max-content"><input type="checkbox" data-cv="enabled" ${cv.enabled ? 'checked' : ''}> Set staffing from call volume</label>
        <div class="row">
          <label class="field"><span>Space it applies to</span><select data-cv="space">${spaceOpts}</select></label>
          <label class="field"><span>Calls one person handles per hour</span><input type="number" min="1" step="1" data-cv="callsPerPersonHour" value="${esc(cv.callsPerPersonHour)}"></label>
          <label class="field"><span>Fewest people</span><input type="number" min="1" step="1" data-cv="minStaff" value="${esc(cv.minStaff)}"></label>
          <label class="field"><span>Most people</span><input type="number" min="1" step="1" data-cv="maxStaff" value="${esc(cv.maxStaff)}"></label>
          <label class="field"><span>Busy / slow threshold (%)</span><input type="number" min="0" step="5" data-cv="busyThresholdPct" value="${esc(cv.busyThresholdPct)}"></label>
        </div>
        <p class="small muted" style="margin:0">People needed = expected calls per hour during the shift ÷ calls one person handles, rounded up and kept between the fewest and most.</p>
        ${preview}
      </div>`;
  }

  // ---- schedule tab

  function build() {
    const t0 = performance.now();
    result = C.solve(state.workers, state.settings, { volume: state.callVolume });
    result.problems = C.audit(result, state.workers);
    result.ms = Math.round(performance.now() - t0);
    stale = false;
  }

  function renderSchedule() {
    if (!state.workers.length) return '<div class="card empty"><p><b>No workers yet.</b></p><p>Add workers first, then come back to build the week.</p></div>';
    if (!result) return '';
    const s = result.settings;
    const st = result.stats;
    const byShift = new Map(result.shifts.map((x) => [x.id, { shift: x, people: [] }]));
    for (const a of result.assignments) byShift.get(a.shiftId).people.push(a);
    const unfilledById = new Map(result.unfilled.map((u) => [u.shiftId, u]));

    const problems = result.problems.length
      ? `<div class="banner bad" role="alert"><b>Rule check failed.</b> This is a bug; please don't use this schedule.<ul>${result.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : '';
    const openSpots = result.unfilled.reduce((n, u) => n + u.missing, 0);
    const banner = result.unfilled.length
      ? `<div class="banner warn">${openSpots} student spot${openSpots === 1 ? '' : 's'} could not be filled without breaking a rule, so that time is not covered. It is marked <b>open</b> below with the reasons.</div>`
      : '<div class="banner ok">Every hour is covered.</div>';

    const staffAll = result.staffShifts || [];
    const days = [...new Set([...result.shifts, ...staffAll].map((x) => x.date))].sort();
    const grid = days.map((date) => {
      const shifts = result.shifts.filter((x) => x.date === date);
      const staffToday = staffAll.filter((x) => x.date === date);
      const times = [...new Set([...staffToday, ...shifts].map((x) => `${x.start}-${x.end}`))]
        .map((t) => t.split('-').map(Number)).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const rows = times.map(([a, b]) => {
        const cells = s.spaces.map((sp) => {
          const sh = shifts.find((x) => x.space === sp.name && x.start === a && x.end === b);
          const staffHere = staffToday.filter((x) => x.space === sp.name && x.start === a && x.end === b).map((x) => {
            const w = worker(x.workerId);
            return `<div class="person"><span class="who">${esc(w ? w.name : x.workerId)}</span><div><span class="badge staff" title="Fixed staff hours; rebuilding never changes them">Staff</span></div></div>`;
          }).join('');
          if (!sh) return staffHere ? `<td>${staffHere}</td>` : '<td></td>';
          const entry = byShift.get(sh.id);
          const people = entry.people.map((p) => {
            const w = worker(p.workerId);
            const badges = p.notes.map((n) => `<span class="badge ${n.startsWith('preferred') ? 'pref' : 'near'}" title="${esc(n)}">${n.startsWith('preferred') ? '★ preferred' : '⇄ near class'}</span>`).join('');
            return `<div class="person" title="${esc(p.notes.join('; '))}"><span class="who">${esc(w ? w.name : p.workerId)}</span>${badges ? `<div>${badges}</div>` : ''}</div>`;
          }).join('');
          const u = unfilledById.get(sh.id);
          if (u) {
            return `<td class="unfilled">${staffHere}${people}<strong>${u.missing} open</strong>${demandNote(sh)}
              <details><summary>Why?</summary><ul>${u.reasons.map((r) => `<li><b>${esc(r.name)}</b>: ${esc(r.reason)}</li>`).join('')}</ul></details></td>`;
          }
          return `<td>${staffHere}${people}${demandNote(sh)}</td>`;
        }).join('');
        return `<tr><th scope="row" style="white-space:nowrap">${C.fmtRange(a, b)}</th>${cells}</tr>`;
      }).join('');
      const load = result.dayLoads ? result.dayLoads[C.weekday(date)] : null;
      return `<div class="card"><h3>${esc(longDayLabel(date))} ${loadTag(load)}</h3>
        <table><thead><tr><th style="width:92px"></th>${s.spaces.map((sp) => `<th>${esc(sp.name)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }).join('');

    const byName = (x, y) => Number(isStaff(y)) - Number(isStaff(x)) || 0;
    const people = state.workers.slice().sort(byName).map((w) => {
      if (isStaff(w)) {
        const list = staffAll.filter((x) => x.workerId === w.id).map((x) => `${dayLabel(x.date)} ${C.fmtRange(x.start, x.end)} ${esc(x.space)}`).join('<br>');
        return `<tr><td class="who">${esc(w.name)} <span class="badge staff">Staff</span></td><td>${hours(result.hours[w.id] || 0)} <span class="small muted">fixed</span></td><td>${list || '<span class="muted">—</span>'}</td></tr>`;
      }
      const mine = result.assignments.filter((a) => a.workerId === w.id).map((a) => ({ a, sh: byShift.get(a.shiftId).shift }));
      const limit = C.weeklyCap(w, s);
      const list = mine.map(({ a, sh }) => `${dayLabel(sh.date)} ${C.fmtRange(sh.start, sh.end)} ${sh.space}${a.notes.length ? ` <span class="small muted">(${esc(a.notes.join('; '))})</span>` : ''}`).join('<br>');
      return `<tr><td class="who">${esc(w.name)}</td><td>${hours(result.hours[w.id] || 0)} <span class="small muted">of ${hours(limit)}</span></td><td>${list || '<span class="muted">—</span>'}</td></tr>`;
    }).join('');

    return `
      <div class="stack">
        <div class="toolbar no-print">
          <button class="btn primary go" data-action="rebuild">Rebuild schedule</button>
          <button class="btn" data-action="export-shifts">Download shifts CSV</button>
          <button class="btn" data-action="export-people">Download people CSV</button>
          <button class="btn" data-action="export-conflicts">Download conflicts CSV</button>
          <button class="btn" data-action="print">Print schedule</button>
          <span class="small muted">Built in ${result.ms} ms</span>
        </div>
        ${problems}${banner}
        <div class="stats">
          <div class="stat"><div class="num">${hours(st.staffHours || 0)}</div><div class="muted">staff hours placed first</div></div>
          <div class="stat"><div class="num">${st.filled}/${st.slots}</div><div class="muted">student spots filled</div></div>
          <div class="stat"><div class="num">${st.preferredTimeMet}</div><div class="muted">shifts at a preferred time</div></div>
          <div class="stat"><div class="num">${st.nextToClass}</div><div class="muted">shifts next to a class</div></div>
          <div class="stat"><div class="num">${hours(st.hoursSpread)}</div><div class="muted">gap between students’ most and fewest hours</div></div>
        </div>
        <h2>Week of ${esc(longDayLabel(s.weekStart))}</h2>
        <div class="days">${grid}</div>
        <div class="card"><h2>By person</h2>
          <table><thead><tr><th>Person</th><th>Hours</th><th>Shifts</th></tr></thead><tbody>${people}</tbody></table></div>
      </div>`;
  }

  function exportRows(kind) {
    const byId = new Map(result.shifts.map((x) => [x.id, x]));
    const name = (id) => (worker(id) || { name: id }).name;
    const staffRows = result.staffShifts || [];
    const order = (x, y) => x.date.localeCompare(y.date) || x.start.localeCompare(y.start) || x.space.localeCompare(y.space);
    if (kind === 'shifts') {
      const staff = staffRows.map((x) => ({ date: x.date, day: C.DAY_NAMES[x.day], start: C.fmt(x.start), end: C.fmt(x.end), space: x.space,
        type: 'staff', needed: 1, assigned: 1, people: name(x.workerId), status: 'STAFF (FIXED)' }));
      const students = result.shifts.map((sh) => {
        const ppl = result.assignments.filter((a) => a.shiftId === sh.id);
        return { date: sh.date, day: C.DAY_NAMES[sh.day], start: C.fmt(sh.start), end: C.fmt(sh.end), space: sh.space,
          type: 'student', needed: sh.headcount, assigned: ppl.length, people: ppl.map((a) => name(a.workerId)).join('; '),
          status: ppl.length < sh.headcount ? 'UNFILLED' : 'FILLED' };
      });
      return staff.concat(students).sort(order);
    }
    if (kind === 'people') {
      const staff = staffRows.map((x) => ({ person: name(x.workerId), role: 'staff', date: x.date, day: C.DAY_NAMES[x.day], start: C.fmt(x.start), end: C.fmt(x.end),
        space: x.space, hours: (x.end - x.start) / 60, notes: 'fixed staff hours' }));
      const students = result.assignments.map((a) => {
        const sh = byId.get(a.shiftId);
        return { person: name(a.workerId), role: 'student', date: sh.date, day: C.DAY_NAMES[sh.day], start: C.fmt(sh.start), end: C.fmt(sh.end),
          space: sh.space, hours: (sh.end - sh.start) / 60, notes: a.notes.join('; ') };
      });
      return staff.concat(students).sort((x, y) => x.person.localeCompare(y.person) || x.date.localeCompare(y.date) || x.start.localeCompare(y.start));
    }
    const rows = [];
    for (const u of result.unfilled) {
      const sh = byId.get(u.shiftId);
      for (const r of u.reasons) {
        rows.push({ date: sh.date, start: C.fmt(sh.start), end: C.fmt(sh.end), space: sh.space, open_spots: u.missing, person: r.name, reason: r.reason });
      }
      if (!u.reasons.length) rows.push({ date: sh.date, start: C.fmt(sh.start), end: C.fmt(sh.end), space: sh.space, open_spots: u.missing, person: '', reason: 'no workers' });
    }
    return rows.length ? rows : [{ date: '', start: '', end: '', space: '', open_spots: 0, person: '', reason: 'No conflicts' }];
  }

  // ------------------------------------------------------------ events

  function setTab(tab) { ui.tab = tab; render(); window.scrollTo(0, 0); }

  function setWeek(date) {
    if (!validDate(date)) return;
    state.settings.weekStart = C.mondayOf(date);
    save();
    render();
  }

  document.addEventListener('click', (e) => {
    const menu = $('#data-menu');
    if (menu && menu.open && (!e.target.closest('#data-menu') || e.target.closest('.menu-panel [data-action]'))) menu.open = false;
    const el = e.target.closest('[data-tab],[data-action]');
    if (!el) return;
    if (el.dataset.tab) return setTab(el.dataset.tab);
    const action = el.dataset.action;
    const w = worker(ui.selected);
    switch (action) {
      case 'week-prev': return setWeek(C.addDays(state.settings.weekStart, -7));
      case 'week-next': return setWeek(C.addDays(state.settings.weekStart, 7));
      case 'select-worker': ui.selected = el.dataset.id; ui.form = null; ui.formError = ''; ui.staffError = ''; return render();
      case 'add-worker':
      case 'add-staff': {
        const nw = newWorker(action === 'add-staff' ? 'staff' : 'student');
        state.workers.push(nw); ui.selected = nw.id; ui.form = null; ui.staffError = ''; save(); render();
        const input = $('[data-field="worker-name"]'); if (input) { input.focus(); input.select(); }
        return;
      }
      case 'delete-worker':
        if (w && confirm(isStaff(w) ? `Delete ${w.name} and their regular hours?` : `Delete ${w.name} and all their busy times?`)) {
          state.workers = state.workers.filter((x) => x.id !== w.id);
          ui.selected = state.workers[0] ? state.workers[0].id : null; ui.form = null; save(); render();
        }
        return;
      case 'cal-click': {
        if (e.target.closest('.ev')) return;
        const rect = el.getBoundingClientRect();
        const [lo] = calendarRange(w);
        const min = Math.max(0, Math.min(23 * 60, Math.round(((e.clientY - rect.top) / HOUR * 60 + lo * 60) / 30) * 30));
        ui.form = blankForm(Number(el.dataset.day), C.fmt(min), C.fmt(Math.min(min + 60, 24 * 60 - 1)));
        ui.formError = ''; render();
        const label = $('#commitment-form [name=label]'); if (label) label.focus();
        return;
      }
      case 'edit-commitment': {
        const c = w && w.commitments.find((x) => x.id === el.dataset.id);
        if (!c) return;
        ui.form = { id: c.id, label: c.label, day: c.repeat === 'once' ? C.weekday(c.date) : c.day, start: c.start, end: c.end, location: c.location, repeat: c.repeat };
        if (c.repeat === 'once' && (c.date < state.settings.weekStart || c.date > C.addDays(state.settings.weekStart, 6))) {
          state.settings.weekStart = C.mondayOf(c.date); // jump to the week it happens in
          save();
        }
        ui.formError = ''; render();
        return;
      }
      case 'cancel-commitment': ui.form = null; ui.formError = ''; return render();
      case 'delete-commitment':
        if (w && ui.form && ui.form.id) {
          w.commitments = w.commitments.filter((c) => c.id !== ui.form.id);
          ui.form = null; save(); render();
        }
        return;
      case 'add-space': state.settings.spaces.push({ name: `Space ${state.settings.spaces.length + 1}`, headcount: 1 }); save(); return render();
      case 'remove-space': {
        const [gone] = state.settings.spaces.splice(Number(el.dataset.index), 1);
        const first = state.settings.spaces[0].name;
        const moved = state.workers.filter((x) => isStaff(x) && x.workSpace === gone.name);
        moved.forEach((x) => { x.workSpace = first; });
        if (moved.length) alert(`${moved.map((x) => x.name).join(', ')} worked in ${gone.name}; they now work in ${first}. Change it on the Workers page if needed.`);
        save(); return render();
      }
      case 'rebuild': build(); return render();
      case 'volume-use':
        if (!ui.upload) return;
        try {
          state.callVolume = C.aggregateCalls(ui.upload.data, ui.upload.mapping, ui.upload.name);
          ui.upload = null; save();
        } catch (err) {
          ui.upload.error = err.message;
        }
        return render();
      case 'volume-cancel': ui.upload = null; return render();
      case 'volume-choose': return $('#volume-file').click();
      case 'volume-remove':
        if (confirm('Remove the imported call data? Staffing goes back to the fixed headcount.')) { state.callVolume = null; save(); render(); }
        return;
      case 'print': return window.print();
      case 'export-shifts': return download('schedule_by_shift.csv', csv(exportRows('shifts')), 'text/csv');
      case 'export-people': return download('schedule_by_person.csv', csv(exportRows('people')), 'text/csv');
      case 'export-conflicts': return download('conflicts.csv', csv(exportRows('conflicts')), 'text/csv');
      case 'export-json': return download(`shift-scheduler-data-${state.settings.weekStart}.json`, JSON.stringify(state, null, 2), 'application/json');
      case 'import-json': return $('#import-file').click();
      case 'load-sample':
        if (!state.workers.length || confirm('Replace all workers and settings with made-up sample data?')) {
          state = sampleState(); ui.selected = state.workers[0].id; ui.form = null; save(); render();
        }
        return;
      case 'clear-all':
        if (confirm('Delete all workers and reset settings? Export first if you want to keep them.')) {
          state = emptyState(); ui.selected = null; ui.form = null; result = null; save(); render();
        }
        return;
      default:
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ev[data-action]')) { e.preventDefault(); e.target.click(); }
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    const w = worker(ui.selected);
    const s = state.settings;
    if (el.id === 'week-start') return setWeek(el.value);
    if (el.id === 'volume-file') {
      const file = el.files && el.files[0];
      if (!file) return;
      file.text().then((text) => {
        try {
          const rows = C.parseCsv(text);
          if (rows.length < 2) throw new Error('The file has no data rows.');
          const hi = C.findHeaderRow(rows);
          const headers = rows[hi];
          ui.upload = { name: file.name, headers, data: rows.slice(hi + 1), mapping: C.detectColumns(headers), error: '' };
          if (ui.upload.mapping.datetime < 0 && ui.upload.mapping.date < 0) ui.upload.error = 'Could not find a date or time column. Pick one below.';
        } catch (err) {
          ui.upload = { name: file.name, headers: [], data: [], mapping: C.detectColumns([]), error: `Could not read that file: ${err.message}` };
        }
        el.value = '';
        render();
      });
      return;
    }
    if (el.dataset.map && ui.upload) {
      const key = el.dataset.map;
      ui.upload.mapping[key] = key === 'directionValue' || key === 'dateOrder' ? el.value : Number(el.value);
      if (key === 'direction' && Number(el.value) >= 0 && !ui.upload.mapping.directionValue) ui.upload.mapping.directionValue = 'inbound';
      ui.upload.error = '';
      return render();
    }
    if (el.dataset.cv) {
      const key = el.dataset.cv, cv = s.callVolume;
      if (key === 'enabled') cv.enabled = el.checked;
      else if (key === 'space') cv.space = el.value;
      else {
        const v = Number(el.value);
        if (!(v >= 0)) return render();
        cv[key] = key === 'busyThresholdPct' ? v : Math.max(1, Math.round(v));
        if (cv.minStaff > cv.maxStaff) cv.maxStaff = cv.minStaff;
      }
      save(); return render();
    }
    if (el.id === 'import-file') {
      const file = el.files && el.files[0];
      if (!file) return;
      file.text().then((text) => {
        try {
          state = sanitize(JSON.parse(text));
          ui.selected = state.workers[0] ? state.workers[0].id : null; ui.form = null; save(); render();
        } catch (err) {
          alert(`Could not import that file: ${err.message}`);
        }
        el.value = '';
      });
      return;
    }
    if (el.dataset.field === 'worker-name' && w) { w.name = el.value.trim() || 'Unnamed'; save(); return render(); }
    if (el.dataset.action === 'set-role' && w) { w.role = el.value === 'staff' ? 'staff' : 'student'; ui.form = null; ui.staffError = ''; save(); return render(); }
    if (el.dataset.action === 'toggle-workday' && w) {
      const d = Number(el.dataset.day);
      w.workDays = el.checked ? [...new Set([...w.workDays, d])].sort() : w.workDays.filter((x) => x !== d);
      save(); return render();
    }
    if ((el.dataset.field === 'work-start' || el.dataset.field === 'work-end') && w) {
      const key = el.dataset.field === 'work-start' ? 'workStart' : 'workEnd';
      const next = Object.assign({}, w, { [key]: el.value });
      if (!validTime(el.value)) ui.staffError = 'Enter a start and end time.';
      else if (C.toMin(next.workEnd) <= C.toMin(next.workStart)) ui.staffError = 'The end time must be after the start time.';
      else { w[key] = el.value; ui.staffError = ''; save(); }
      return render();
    }
    if (el.dataset.field === 'work-space' && w) { w.workSpace = el.value; save(); return render(); }
    if (el.dataset.field === 'worker-max' && w) { const v = Number(el.value); w.maxHoursPerWeek = v > 0 ? v : null; save(); return; }
    if (el.dataset.action === 'toggle-pref' && w) {
      const b = el.dataset.band;
      w.preferredTimes = el.checked ? [...new Set([...w.preferredTimes, b])] : w.preferredTimes.filter((x) => x !== b);
      save(); return render();
    }
    if (el.dataset.action === 'toggle-day') {
      const d = Number(el.dataset.day);
      s.openDays = el.checked ? [...new Set([...s.openDays, d])].sort() : s.openDays.filter((x) => x !== d);
      save(); return render();
    }
    if (el.closest('#commitment-form')) {
      // keep the draft in sync so a re-render doesn't lose typing
      const f = new FormData(el.closest('form'));
      ui.form = Object.assign(ui.form || blankForm(), { label: f.get('label'), day: Number(f.get('day')), start: f.get('start'), end: f.get('end'), location: f.get('location'), repeat: f.get('repeat') });
      if (el.name === 'day') render(); // the "Only <date>" label depends on the day
      return;
    }
    if (el.dataset.setting) {
      const key = el.dataset.setting;
      if (el.type === 'time') {
        if (!validTime(el.value)) return render();
        const next = Object.assign({}, s, { [key]: el.value });
        if (C.toMin(next.officeClose) <= C.toMin(next.officeOpen)) { alert('Closing time must be after opening time.'); return render(); }
        s[key] = el.value;
      } else {
        const v = Number(el.value);
        if (!(v >= 0)) return render();
        s[key] = v;
        if (key === 'shiftLengthMin' || key === 'shiftLengthMax') {
          if (s.shiftLengthMin >= s.shiftLengthMax) s.shiftLengthMax = s.shiftLengthMin + 1;
          s.targetShiftHours = Math.min(Math.max(s.targetShiftHours, s.shiftLengthMin), s.shiftLengthMax);
        }
        if (key === 'maxShiftHours' && !(v > 0)) s[key] = 8;
      }
      save(); return render();
    }
    if (el.dataset.band) {
      if (validTime(el.value)) { s.bandStarts[el.dataset.band] = el.value; save(); }
      return render();
    }
    if (el.dataset.weight) { const v = Number(el.value); if (v >= 0) { s.weights[el.dataset.weight] = v; save(); } return render(); }
    if (el.dataset.space !== undefined) {
      const sp = s.spaces[Number(el.dataset.space)];
      if (el.dataset.key === 'name') {
        const old = sp.name;
        sp.name = el.value.trim() || sp.name;
        if (s.callVolume.space === old) s.callVolume.space = sp.name;
        state.workers.forEach((x) => { if (x.workSpace === old) x.workSpace = sp.name; });
      }
      else sp.headcount = Math.max(1, Math.round(Number(el.value)) || 1);
      const names = s.spaces.map((x) => x.name);
      if (new Set(names).size !== names.length) { alert('Each space needs a different name.'); sp.name = `${sp.name} 2`; }
      save(); return render();
    }
  });

  // Slider: update the preview live without re-rendering (keeps the thumb under the pointer).
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'shift-slider') return;
    state.settings.targetShiftHours = Number(e.target.value);
    $('#slider-value').textContent = hours(state.settings.targetShiftHours);
    $('#blocks-preview').innerHTML = blocksPreview(state.settings);
    save();
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'commitment-form') return;
    e.preventDefault();
    const w = worker(ui.selected);
    if (!w) return;
    const f = new FormData(e.target);
    const start = String(f.get('start') || ''), end = String(f.get('end') || '');
    if (!validTime(start) || !validTime(end)) { ui.formError = 'Enter a start and end time.'; return render(); }
    if (C.toMin(end) <= C.toMin(start)) { ui.formError = 'End time must be after the start time.'; return render(); }
    const day = Number(f.get('day'));
    const repeat = f.get('repeat') === 'once' ? 'once' : 'weekly';
    const c = {
      id: (ui.form && ui.form.id) || uid(),
      label: String(f.get('label') || '').trim().slice(0, 80),
      start, end, day,
      location: f.get('location') === 'off' ? 'off' : 'on',
      repeat,
      date: repeat === 'once' ? C.addDays(state.settings.weekStart, day) : null,
    };
    const i = w.commitments.findIndex((x) => x.id === c.id);
    if (i >= 0) w.commitments[i] = c; else w.commitments.push(c);
    ui.form = null; ui.formError = '';
    save(); render();
  });

  render();
})();
