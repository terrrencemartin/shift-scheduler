/*
 * UI for the shift scheduler. Everything is kept in this browser's localStorage;
 * nothing is sent anywhere. Use Export/Import to move data between machines.
 */
(function () {
  'use strict';
  const C = window.SchedulerCore;
  const STORAGE_KEY = 'shift-scheduler-web-v1';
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
  const ui = { tab: 'workers', selected: state.workers[0] ? state.workers[0].id : null, form: null, formError: '' };

  function todayMonday() {
    const d = new Date();
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return C.mondayOf(iso);
  }

  function emptyState() {
    return { version: 1, settings: C.defaultSettings(todayMonday()), workers: [] };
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
    const workers = data.workers.map((w) => ({
      id: String(w.id || uid()),
      name: String(w.name || 'Unnamed').slice(0, 80),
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
    return { version: 1, settings, workers };
  }

  function validTime(t) { try { C.toMin(t); return true; } catch (e) { return false; } }
  function validDate(d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && !Number.isNaN(Date.parse(d)); }

  function sampleState() {
    const s = C.defaultSettings(state.settings.weekStart);
    const wk = (day, start, end, location, label) => ({ id: uid(), label, day, start, end, location, repeat: 'weekly', date: null });
    const once = (day, start, end, location, label) => ({ id: uid(), label, day, start, end, location, repeat: 'once', date: C.addDays(s.weekStart, day) });
    const w = (name, preferredTimes, commitments, maxHoursPerWeek = null) => ({ id: uid(), name, preferredTimes, commitments, maxHoursPerWeek });
    return {
      version: 1,
      settings: s,
      workers: [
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
    document.querySelectorAll('nav.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab)));
    $('#week-start').value = state.settings.weekStart;
    const app = $('#app');
    const warn = storageOk ? '' : '<div class="banner warn no-print">This browser is not letting the page save. Your changes last until you close the tab; use Export data to keep them.</div>';
    if (ui.tab === 'workers') app.innerHTML = warn + renderWorkers();
    else if (ui.tab === 'settings') app.innerHTML = warn + renderSettings();
    else {
      if (stale && state.workers.length) build();
      app.innerHTML = warn + renderSchedule();
    }
  }

  // ---- workers tab

  function renderWorkers() {
    const list = state.workers.map((w) => `
      <button class="item" data-action="select-worker" data-id="${esc(w.id)}" aria-current="${w.id === ui.selected}">
        <div class="who">${esc(w.name)}</div>
        <div>${w.preferredTimes.map((b) => `<span class="tag">${esc(b)}</span>`).join('') || '<span class="small muted">no preferred times</span>'}</div>
        <div class="small muted">${w.commitments.length} busy time${w.commitments.length === 1 ? '' : 's'}</div>
      </button>`).join('');
    const w = worker(ui.selected);
    return `
      <div class="workers-layout">
        <div class="worker-list">
          ${list}
          <button class="btn primary" data-action="add-worker">+ Add worker</button>
        </div>
        <div class="stack">${w ? renderWorkerEditor(w) : `<div class="card empty">Add a worker to get started, or use <b>Load sample</b> to explore with made-up people.</div>`}</div>
      </div>`;
  }

  function renderWorkerEditor(w) {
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
          <button class="btn danger" data-action="delete-worker">Delete worker</button>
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
            <div class="legend"><span><i style="background:var(--on-soft);border-color:var(--on)"></i>On campus</span>
              <span><i style="background:var(--off-soft);border-color:var(--off)"></i>Off campus</span>
              <span><i style="background:repeating-linear-gradient(45deg,rgba(181,87,27,.3) 0 3px,transparent 3px 6px);border-color:transparent"></i>Travel buffer</span>
              <span><i style="background:rgba(31,122,77,.08);border-color:rgba(31,122,77,.4);border-style:dashed"></i>Office hours</span></div>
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
    const px = 40 / 60; // must match --hour
    const height = (hi - lo) * 40;
    const y = (min) => (min - lo * 60) * px;
    const buffer = Number(s.travelBufferMinutes) || 0;
    let html = '<div class="cal" role="grid" aria-label="Weekly busy times"><div class="head"></div>';
    for (let d = 0; d < 7; d++) {
      const date = C.addDays(s.weekStart, d);
      html += `<div class="head ${s.openDays.includes(d) ? '' : 'closed'}">${esc(dayLabel(date))}</div>`;
    }
    html += `<div class="axis" style="height:${height}px">`;
    for (let h = lo + 1; h < hi; h++) html += `<span style="top:${(h - lo) * 40}px">${String(h).padStart(2, '0')}:00</span>`;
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
          <b>${esc(c.label || 'Busy')}</b><br>${esc(c.start)}–${esc(c.end)}${c.repeat === 'once' ? ' · once' : ''}</div>`;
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
          <button class="btn primary" type="submit">${f.id ? 'Save changes' : 'Add'}</button>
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
      <div class="row" style="margin-bottom:8px">
        <label class="field" style="flex:1"><span>Name</span><input type="text" data-space="${i}" data-key="name" value="${esc(sp.name)}" maxlength="60"></label>
        <label class="field"><span>People at a time</span><input type="number" min="1" step="1" data-space="${i}" data-key="headcount" value="${esc(sp.headcount)}"></label>
        <button class="btn small danger" data-action="remove-space" data-index="${i}" ${s.spaces.length === 1 ? 'disabled' : ''}>Remove</button>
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
          <div><h3>Spaces to staff</h3>${spaces}<button class="btn small" data-action="add-space">+ Add space</button></div>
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

  // ---- schedule tab

  function build() {
    const t0 = performance.now();
    result = C.solve(state.workers, state.settings);
    result.problems = C.audit(result, state.workers);
    result.ms = Math.round(performance.now() - t0);
    stale = false;
  }

  function renderSchedule() {
    if (!state.workers.length) return '<div class="card empty">Add workers first (or Load sample), then come back here.</div>';
    if (!result) return '';
    const s = result.settings;
    const st = result.stats;
    const byShift = new Map(result.shifts.map((x) => [x.id, { shift: x, people: [] }]));
    for (const a of result.assignments) byShift.get(a.shiftId).people.push(a);
    const unfilledById = new Map(result.unfilled.map((u) => [u.shiftId, u]));

    const problems = result.problems.length
      ? `<div class="banner bad" role="alert"><b>Rule check failed.</b> This is a bug; please don't use this schedule.<ul>${result.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : '';
    const banner = result.unfilled.length
      ? `<div class="banner warn">${result.unfilled.length} shift${result.unfilled.length === 1 ? '' : 's'} could not be filled without breaking a rule. Reasons are below.</div>`
      : '<div class="banner ok">Every shift is covered.</div>';

    const days = [...new Set(result.shifts.map((x) => x.date))];
    const grid = days.map((date) => {
      const shifts = result.shifts.filter((x) => x.date === date);
      const times = [...new Set(shifts.map((x) => `${x.start}-${x.end}`))];
      const rows = times.map((t) => {
        const [a, b] = t.split('-').map(Number);
        const cells = s.spaces.map((sp) => {
          const sh = shifts.find((x) => x.space === sp.name && x.start === a && x.end === b);
          if (!sh) return '<td></td>';
          const entry = byShift.get(sh.id);
          const people = entry.people.map((p) => {
            const w = worker(p.workerId);
            const badges = p.notes.map((n) => `<span class="badge ${n.startsWith('preferred') ? 'pref' : 'near'}" title="${esc(n)}">${n.startsWith('preferred') ? '★ preferred' : '⇄ near class'}</span>`).join('');
            return `<div class="person" title="${esc(p.notes.join('; '))}"><span class="who">${esc(w ? w.name : p.workerId)}</span>${badges ? `<div>${badges}</div>` : ''}</div>`;
          }).join('');
          const u = unfilledById.get(sh.id);
          if (u) {
            return `<td class="unfilled">${people}<strong>${u.missing} open</strong>
              <details><summary>Why?</summary><ul>${u.reasons.map((r) => `<li><b>${esc(r.name)}</b>: ${esc(r.reason)}</li>`).join('')}</ul></details></td>`;
          }
          return `<td>${people}</td>`;
        }).join('');
        return `<tr><th scope="row" style="white-space:nowrap">${C.fmtRange(a, b)}</th>${cells}</tr>`;
      }).join('');
      return `<div class="card"><h3>${esc(longDayLabel(date))}</h3>
        <table><thead><tr><th style="width:92px"></th>${s.spaces.map((sp) => `<th>${esc(sp.name)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }).join('');

    const people = state.workers.map((w) => {
      const mine = result.assignments.filter((a) => a.workerId === w.id).map((a) => ({ a, sh: byShift.get(a.shiftId).shift }));
      const limit = C.weeklyCap(w, s);
      const list = mine.map(({ a, sh }) => `${dayLabel(sh.date)} ${C.fmtRange(sh.start, sh.end)} ${sh.space}${a.notes.length ? ` <span class="small muted">(${esc(a.notes.join('; '))})</span>` : ''}`).join('<br>');
      return `<tr><td class="who">${esc(w.name)}</td><td>${hours(result.hours[w.id] || 0)} <span class="small muted">of ${hours(limit)}</span></td><td>${list || '<span class="muted">—</span>'}</td></tr>`;
    }).join('');

    return `
      <div class="stack">
        <div class="row no-print">
          <button class="btn primary" data-action="rebuild">Rebuild schedule</button>
          <button class="btn" data-action="export-shifts">Download by shift (CSV)</button>
          <button class="btn" data-action="export-people">Download by person (CSV)</button>
          <button class="btn" data-action="export-conflicts">Download conflicts (CSV)</button>
          <button class="btn" data-action="print">Print</button>
          <span class="small muted">Built in ${result.ms} ms</span>
        </div>
        ${problems}${banner}
        <div class="stats">
          <div class="card stat"><div class="num">${st.filled}/${st.slots}</div><div class="muted">spots filled</div></div>
          <div class="card stat"><div class="num">${st.preferredTimeMet}</div><div class="muted">shifts at a preferred time</div></div>
          <div class="card stat"><div class="num">${st.nextToClass}</div><div class="muted">shifts next to a class</div></div>
          <div class="card stat"><div class="num">${hours(st.hoursSpread)}</div><div class="muted">gap between most and fewest hours</div></div>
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
    if (kind === 'shifts') {
      return result.shifts.map((sh) => {
        const ppl = result.assignments.filter((a) => a.shiftId === sh.id);
        return { date: sh.date, day: C.DAY_NAMES[sh.day], start: C.fmt(sh.start), end: C.fmt(sh.end), space: sh.space,
          needed: sh.headcount, assigned: ppl.length, people: ppl.map((a) => name(a.workerId)).join('; '),
          status: ppl.length < sh.headcount ? 'UNFILLED' : 'FILLED' };
      });
    }
    if (kind === 'people') {
      return result.assignments.map((a) => {
        const sh = byId.get(a.shiftId);
        return { person: name(a.workerId), date: sh.date, day: C.DAY_NAMES[sh.day], start: C.fmt(sh.start), end: C.fmt(sh.end),
          space: sh.space, hours: (sh.end - sh.start) / 60, notes: a.notes.join('; ') };
      }).sort((x, y) => x.person.localeCompare(y.person) || x.date.localeCompare(y.date) || x.start.localeCompare(y.start));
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
    const el = e.target.closest('[data-tab],[data-action]');
    if (!el) return;
    if (el.dataset.tab) return setTab(el.dataset.tab);
    const action = el.dataset.action;
    const w = worker(ui.selected);
    switch (action) {
      case 'week-prev': return setWeek(C.addDays(state.settings.weekStart, -7));
      case 'week-next': return setWeek(C.addDays(state.settings.weekStart, 7));
      case 'select-worker': ui.selected = el.dataset.id; ui.form = null; ui.formError = ''; return render();
      case 'add-worker': {
        const nw = { id: uid(), name: `Worker ${state.workers.length + 1}`, maxHoursPerWeek: null, preferredTimes: [], commitments: [] };
        state.workers.push(nw); ui.selected = nw.id; ui.form = null; save(); render();
        const input = $('[data-field="worker-name"]'); if (input) { input.focus(); input.select(); }
        return;
      }
      case 'delete-worker':
        if (w && confirm(`Delete ${w.name} and all their busy times?`)) {
          state.workers = state.workers.filter((x) => x.id !== w.id);
          ui.selected = state.workers[0] ? state.workers[0].id : null; ui.form = null; save(); render();
        }
        return;
      case 'cal-click': {
        if (e.target.closest('.ev')) return;
        const rect = el.getBoundingClientRect();
        const [lo] = calendarRange(w);
        const min = Math.max(0, Math.min(23 * 60, Math.round(((e.clientY - rect.top) / 40 * 60 + lo * 60) / 30) * 30));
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
      case 'remove-space': state.settings.spaces.splice(Number(el.dataset.index), 1); save(); return render();
      case 'rebuild': build(); return render();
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
      if (el.dataset.key === 'name') sp.name = el.value.trim() || sp.name;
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
