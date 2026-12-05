/*
 * Scheduling engine for the web app. Pure functions, no DOM, no dependencies.
 * Works in the browser (window.SchedulerCore) and in Node (require) for tests.
 *
 * Hard rules (never broken; a shift that can't be filled is left open and explained):
 *   - no shift overlaps a worker's busy block
 *   - off-campus commitments also block a travel buffer before and after
 *   - on-campus commitments block only their own time (a shift may touch them)
 *   - no overlapping shifts for one worker, minimum rest between shifts
 *   - max hours per week (the stricter of the worker's own limit and the global one)
 * Soft goals, in order of weight: preferred shift times, shifts next to an on-campus
 * class (one trip to campus), and evenly spread hours.
 *
 * Search: randomized greedy construction (most-constrained shift first), a repair
 * pass that moves people to fill open shifts, then local search (replace / swap)
 * on the soft score. Repeated from several seeds; the best result is kept, with
 * filled slots always ranked above the soft score. Results are deterministic for a
 * given seed.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SchedulerCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const BANDS = [
    { key: 'morning', label: 'Morning' },
    { key: 'midday', label: 'Midday' },
    { key: 'afternoon', label: 'Afternoon' },
    { key: 'evening', label: 'Evening' },
  ];

  // ------------------------------------------------------------ time helpers

  function toMin(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim());
    if (!m) throw new Error(`Expected a time like 09:30, got "${hhmm}"`);
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 24 || mi > 59 || (h === 24 && mi > 0)) throw new Error(`Not a valid time: "${hhmm}"`);
    return h * 60 + mi;
  }

  function fmt(min) {
    const h = Math.floor(min / 60), m = Math.round(min % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function fmtRange(start, end) {
    return `${fmt(start)}–${fmt(end)}`;
  }

  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
    if (!m) throw new Error(`Expected a date like 2026-12-07, got "${s}"`);
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function addDays(s, n) {
    return new Date(parseDate(s) + n * 86400000).toISOString().slice(0, 10);
  }

  /** 0 = Monday ... 6 = Sunday */
  function weekday(s) {
    return (new Date(parseDate(s)).getUTCDay() + 6) % 7;
  }

  function mondayOf(s) {
    return addDays(s, -weekday(s));
  }

  // ------------------------------------------------------------ settings

  function defaultSettings(weekStart) {
    return {
      weekStart: weekStart || '2026-12-07',
      officeOpen: '07:30',
      officeClose: '18:00',
      openDays: [0, 1, 2, 3, 4],
      spaces: [
        { name: 'Call Center', headcount: 1 },
        { name: 'Walk-in', headcount: 1 },
      ],
      targetShiftHours: 5.25,
      shiftLengthMin: 2,
      shiftLengthMax: 8,
      shiftLengthStep: 0.25,
      roundToMinutes: 15,
      maxShiftHours: 8,
      maxHoursPerWeek: 20,
      minRestHours: 8,
      travelBufferMinutes: 30,
      nearClassMinutes: 60,
      bandStarts: { midday: '11:00', afternoon: '14:00', evening: '17:00' },
      weights: { preferredTime: 3, nextToClass: 2, fairHours: 1 },
      restarts: 30,
      callVolume: defaultCallVolumeSettings(),
    };
  }

  /** How imported call volume turns into staffing for one space. */
  function defaultCallVolumeSettings() {
    return {
      enabled: true,
      space: 'Call Center', // which space's headcount follows call volume
      callsPerPersonHour: 10, // calls one person can handle in an hour
      minStaff: 1,
      maxStaff: 3,
      busyThresholdPct: 20, // a day this much above/below average counts as busy/slow
    };
  }

  /** Fill in anything missing (e.g. from an older export) with defaults. */
  function normalizeSettings(s) {
    const d = defaultSettings(s && s.weekStart);
    const out = Object.assign({}, d, s || {});
    out.bandStarts = Object.assign({}, d.bandStarts, (s && s.bandStarts) || {});
    out.weights = Object.assign({}, d.weights, (s && s.weights) || {});
    out.callVolume = Object.assign({}, d.callVolume, (s && s.callVolume) || {});
    out.spaces = (out.spaces || []).map((sp) => ({ name: String(sp.name || 'Space'), headcount: Math.max(1, Number(sp.headcount) || 1) }));
    return out;
  }

  // ------------------------------------------------------------ shifts

  /** Split [open, close) into equal blocks whose average is closest to targetHours. */
  function splitDay(openMin, closeMin, targetHours, maxShiftHours, roundTo) {
    const span = closeMin - openMin;
    if (span <= 0) throw new Error('Office closing time must be after opening time');
    if (!(targetHours > 0)) throw new Error('Shift length must be positive');
    let n = Math.max(1, Math.floor(span / (targetHours * 60) + 0.5));
    if (maxShiftHours > 0) n = Math.max(n, Math.ceil(span / (maxShiftHours * 60)));
    const step = roundTo || 15;
    const cuts = [0];
    for (let i = 1; i < n; i++) cuts.push(Math.floor((span * i) / n / step + 0.5) * step);
    cuts.push(span);
    const blocks = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      if (cuts[i + 1] > cuts[i]) blocks.push([openMin + cuts[i], openMin + cuts[i + 1]]);
    }
    return blocks;
  }

  function dayBlocks(settings) {
    return splitDay(toMin(settings.officeOpen), toMin(settings.officeClose), Number(settings.targetShiftHours), Number(settings.maxShiftHours), Number(settings.roundToMinutes));
  }

  function bandOf(start, end, settings) {
    const mid = (start + end) / 2;
    const b = settings.bandStarts;
    if (mid < toMin(b.midday)) return 'morning';
    if (mid < toMin(b.afternoon)) return 'midday';
    if (mid < toMin(b.evening)) return 'afternoon';
    return 'evening';
  }

  // ------------------------------------------------------------ staff (fixed schedules)

  function isStaff(w) { return !!w && w.role === 'staff'; }

  /**
   * The fixed shifts of staff members for settings.weekStart's week: the same start
   * and end on every selected workday, every week. Only editing the staff member
   * changes them; the scheduler never moves them.
   * staff worker: {role: 'staff', workDays: [0-6], workStart "HH:MM", workEnd "HH:MM", workSpace}
   */
  function staffShifts(workers, settings) {
    const out = [];
    const fallback = settings.spaces.length ? settings.spaces[0].name : '';
    for (const w of workers) {
      if (!isStaff(w)) continue;
      let start, end;
      try { start = toMin(w.workStart); end = toMin(w.workEnd); } catch (e) { continue; }
      if (!(end > start)) continue;
      const days = [...new Set((w.workDays || []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
      for (const d of days) {
        const date = addDays(settings.weekStart, d);
        out.push({ id: `staff#${w.id}#${date}`, workerId: w.id, date, day: d, start, end,
          space: w.workSpace || fallback, staff: true, band: bandOf(start, end, settings) });
      }
    }
    return out;
  }

  /**
   * Student shifts for one day and space once staff are counted.
   * blocks: that day's demand blocks for the space (from the shift-length split, each
   * with its headcount); staff: staff shifts on that day in that space.
   * The remaining need (headcount minus staff present) is a step function over the day.
   * It is peeled into layers (need >= 1, need >= 2, ...); each unbroken run of a layer
   * is split into shifts near the target length, and identical pieces are merged into
   * one shift with a higher headcount.
   * Returns [{start, end, headcount}].
   */
  function studentPieces(blocks, staff, settings) {
    const open = blocks[0].start, close = blocks[blocks.length - 1].end;
    const clamp = (t) => Math.min(close, Math.max(open, t));
    const pts = new Set([open, close]);
    for (const b of blocks) { pts.add(b.start); pts.add(b.end); }
    for (const x of staff) { pts.add(clamp(x.start)); pts.add(clamp(x.end)); }
    const t = [...pts].sort((a, b) => a - b);
    const segs = [];
    for (let i = 0; i < t.length - 1; i++) {
      const a = t[i], b = t[i + 1];
      const block = blocks.find((x) => x.start <= a && b <= x.end);
      const need = block ? block.headcount : 0;
      const present = staff.filter((x) => x.start <= a && b <= x.end).length;
      segs.push({ a, b, left: Math.max(0, need - present) });
    }
    const top = Math.max(0, ...segs.map((x) => x.left));
    const pieces = new Map();
    for (let k = 1; k <= top; k++) {
      let i = 0;
      while (i < segs.length) {
        if (segs[i].left < k) { i++; continue; }
        let j = i;
        while (j + 1 < segs.length && segs[j + 1].left >= k) j++;
        for (const [a, b] of splitDay(segs[i].a, segs[j].b, Number(settings.targetShiftHours), Number(settings.maxShiftHours), Number(settings.roundToMinutes))) {
          const key = `${a}-${b}`;
          pieces.set(key, (pieces.get(key) || 0) + 1);
        }
        i = j + 1;
      }
    }
    return [...pieces].map(([key, n]) => { const [a, b] = key.split('-').map(Number); return { start: a, end: b, headcount: n }; })
      .sort((x, y) => x.start - y.start || x.end - y.end);
  }

  /**
   * volume (optional): a call-volume profile from aggregateCalls(). When present and
   * enabled, the headcount of settings.callVolume.space follows expected calls.
   * staff (optional): staff shifts from staffShifts(). Their hours count toward each
   * space's need first; the shifts returned are what students still have to cover.
   */
  function generateShifts(settings, volume, staff) {
    const blocks = dayBlocks(settings);
    const cv = settings.callVolume || defaultCallVolumeSettings();
    const useVolume = !!(volume && cv.enabled);
    const loads = volume ? classifyDays(volume, settings) : null;
    const shifts = [];
    for (let d = 0; d < 7; d++) {
      if (!settings.openDays.includes(d)) continue;
      const date = addDays(settings.weekStart, d);
      settings.spaces.forEach((space, si) => {
        blocks.forEach(([start, end], k) => {
          const shift = {
            id: `${date}#${si}#${k}`,
            date,
            day: d,
            start,
            end,
            space: space.name,
            headcount: Math.max(1, Number(space.headcount) || 1),
            band: bandOf(start, end, settings),
          };
          if (loads) shift.dayLoad = loads[d].label;
          if (useVolume && space.name === cv.space) {
            // staff from the same rounded figure the page shows, so the numbers agree
            shift.expectedCallsPerHour = Math.round(expectedCallsPerHour(volume, d, start, end) * 10) / 10;
            shift.headcount = staffForCalls(shift.expectedCallsPerHour, cv);
          }
          shifts.push(shift);
        });
      });
    }
    if (!staff || !staff.length) return shifts;
    // count staff first: replace each day/space's blocks with what students still need
    const out = [];
    for (let d = 0; d < 7; d++) {
      settings.spaces.forEach((space, si) => {
        const blocks = shifts.filter((x) => x.day === d && x.space === space.name);
        if (!blocks.length) return;
        const here = staff.filter((x) => x.day === d && x.space === space.name && x.start < blocks[blocks.length - 1].end && x.end > blocks[0].start);
        if (!here.length) { out.push(...blocks); return; }
        for (const piece of studentPieces(blocks, here, settings)) {
          const shift = {
            id: `${blocks[0].date}#${si}#${piece.start}-${piece.end}`,
            date: blocks[0].date,
            day: d,
            start: piece.start,
            end: piece.end,
            space: space.name,
            headcount: piece.headcount,
            band: bandOf(piece.start, piece.end, settings),
            afterStaff: true,
          };
          if (loads) shift.dayLoad = loads[d].label;
          if (useVolume && space.name === cv.space) {
            shift.expectedCallsPerHour = Math.round(expectedCallsPerHour(volume, d, piece.start, piece.end) * 10) / 10;
          }
          out.push(shift);
        }
      });
    }
    return out;
  }

  // ------------------------------------------------------------ call volume (Zoom export)

  /** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF, BOM; , ; or tab). */
  function parseCsv(text) {
    text = String(text).replace(/^\uFEFF/, '');
    const sample = text.split(/\r?\n/).slice(0, 10);
    const delim = [',', ';', '\t']
      .map((d) => [d, Math.max(...sample.map((l) => l.split(d).length))])
      .sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [], field = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += ch;
      } else if (ch === '"' && field === '') inQuotes = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((c) => c.trim() !== '')) rows.push(row);
        row = [];
      } else field += ch;
    }
    row.push(field);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    return rows.map((r) => r.map((c) => c.trim()));
  }

  const norm = (h) => String(h).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const COLUMN_NAMES = {
    datetime: ['dateandtime', 'datetime', 'starttime', 'callstarttime', 'startdatetime', 'startdateandtime', 'calltime',
      'timestamp', 'createdtime', 'createdat', 'calldateandtime', 'calldatetime', 'engagementstarttime', 'receivedtime'],
    date: ['date', 'calldate', 'day', 'startdate'],
    clock: ['time', 'hour', 'calltimeofday', 'starthour', 'timeofday'],
    count: ['calls', 'callcount', 'count', 'totalcalls', 'numberofcalls', 'volume', 'inboundcalls', 'totalinboundcalls'],
    direction: ['direction', 'calldirection', 'calltype', 'type', 'inboundoutbound'],
  };

  function findColumn(headers, kind) {
    const n = headers.map(norm);
    for (const name of COLUMN_NAMES[kind]) {
      const i = n.indexOf(name);
      if (i >= 0) return i;
    }
    return -1;
  }

  /** Find the header row (exports sometimes start with a title or filter lines). */
  function findHeaderRow(rows) {
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      if (findColumn(rows[i], 'datetime') >= 0 || findColumn(rows[i], 'date') >= 0) return i;
    }
    return 0;
  }

  /** Best-guess column mapping for a Zoom (or similar) export. Indices are -1 when absent. */
  function detectColumns(headers) {
    const m = {
      datetime: findColumn(headers, 'datetime'),
      date: -1,
      clock: -1,
      count: findColumn(headers, 'count'),
      direction: findColumn(headers, 'direction'),
      directionValue: '',
      dateOrder: 'mdy',
    };
    if (m.datetime < 0) {
      m.date = findColumn(headers, 'date');
      m.clock = findColumn(headers, 'clock');
    }
    if (m.direction >= 0) m.directionValue = 'inbound';
    return m;
  }

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const pad2 = (n) => String(n).padStart(2, '0');

  function clockMinutes(h, m, ampm) {
    h = Number(h); m = Number(m || 0);
    if (ampm) {
      const pm = /p/i.test(ampm);
      if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12;
    }
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  }

  /** Parse a time of day ("9:15 AM", "14:00:05", "14"); returns minutes or null. */
  function parseClock(str) {
    const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2}(?:\.\d+)?)?\s*([ap]\.?m\.?)?$/i.exec(String(str).trim());
    return m ? clockMinutes(m[1], m[2], m[3]) : null;
  }

  /**
   * Parse a date or date-time as written (wall-clock time; a trailing Z or UTC offset
   * is ignored, assuming the export already uses the office's time zone).
   * Returns {date: "YYYY-MM-DD", minute: number|null} or null.
   */
  function parseTimestamp(str, dateOrder) {
    const t = String(str).trim();
    let y, mo, d, rest;
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(.*)$/.exec(t);
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4]; }
    if (!m && (m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(.*)$/.exec(t))) {
      let a = +m[1], b = +m[2];
      if (dateOrder === 'dmy' || a > 12) [a, b] = [b, a];
      mo = a; d = b; y = +m[3]; rest = m[4];
      if (y < 100) y += 2000;
    }
    if (!m && (m = /^(?:[a-z]+,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(.*)$/i.exec(t))) {
      mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1; d = +m[2]; y = +m[3]; rest = m[4];
    }
    if (!m && (m = /^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})(.*)$/i.exec(t))) {
      d = +m[1]; mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1; y = +m[3]; rest = m[4];
    }
    if (!m || !(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) return null;
    const date = `${y}-${pad2(mo)}-${pad2(d)}`;
    if (new Date(`${date}T00:00:00Z`).getUTCDate() !== d) return null; // e.g. Feb 30
    let minute = null;
    const tm = /(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*([ap]\.?m\.?)?/i.exec(rest || '');
    if (tm) {
      minute = clockMinutes(tm[1], tm[2], tm[3]);
      if (minute === null) return null;
    }
    return { date, minute };
  }

  /**
   * Turn export rows into average calls per weekday and hour. Only these totals are
   * kept: phone numbers, names and other columns in the file are never stored.
   * rows: data rows (header excluded). mapping: from detectColumns (possibly edited).
   */
  function aggregateCalls(rows, mapping, source) {
    const perDate = new Map(); // date -> number[24]
    let used = 0, skipped = 0, filtered = 0, total = 0;
    const want = String(mapping.directionValue || '').trim().toLowerCase();
    for (const r of rows) {
      if (mapping.direction >= 0 && want && !String(r[mapping.direction] || '').toLowerCase().includes(want)) { filtered++; continue; }
      let ts = null;
      if (mapping.datetime >= 0) ts = parseTimestamp(r[mapping.datetime] || '', mapping.dateOrder);
      else if (mapping.date >= 0) {
        ts = parseTimestamp(r[mapping.date] || '', mapping.dateOrder);
        if (ts && mapping.clock >= 0) ts.minute = parseClock(r[mapping.clock] || '');
      }
      if (!ts || ts.minute === null || ts.minute === undefined) { skipped++; continue; }
      let n = 1;
      if (mapping.count >= 0) {
        n = Number(String(r[mapping.count]).replace(/,/g, ''));
        if (!(n >= 0)) { skipped++; continue; }
      }
      if (!perDate.has(ts.date)) perDate.set(ts.date, new Array(24).fill(0));
      perDate.get(ts.date)[Math.floor(ts.minute / 60)] += n;
      used++; total += n;
    }
    if (!perDate.size) throw new Error('No rows with a readable date and time were found. Check the column choices.');
    const dates = [...perDate.keys()].sort();
    const first = dates[0], last = dates[dates.length - 1];
    // Average over every calendar day of that weekday in the range, so days with no calls count as zero.
    const dayCount = new Array(7).fill(0);
    for (let dt = first; dt <= last; dt = addDays(dt, 1)) dayCount[weekday(dt)]++;
    const sum = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const [dt, hours] of perDate) hours.forEach((n, h) => { sum[weekday(dt)][h] += n; });
    const avg = sum.map((hours, wd) => hours.map((n) => (dayCount[wd] ? Math.round((n / dayCount[wd]) * 100) / 100 : 0)));
    return {
      version: 1,
      source: String(source || '').slice(0, 120),
      firstDate: first,
      lastDate: last,
      totalCalls: total,
      rowsUsed: used,
      rowsSkipped: skipped,
      rowsFiltered: filtered,
      daysPerWeekday: dayCount,
      avg, // avg[weekday 0=Mon][hour 0-23] = average calls in that hour
    };
  }

  /** Average calls per hour expected during [start, end) minutes on a weekday. */
  function expectedCallsPerHour(volume, day, start, end) {
    let calls = 0;
    for (let h = Math.floor(start / 60); h * 60 < end; h++) {
      const overlap = Math.min(end, (h + 1) * 60) - Math.max(start, h * 60);
      if (overlap > 0 && h < 24) calls += ((volume.avg[day] || [])[h] || 0) * (overlap / 60);
    }
    return end > start ? calls / ((end - start) / 60) : 0;
  }

  function staffForCalls(perHour, cv) {
    const min = Math.max(1, Math.round(Number(cv.minStaff) || 1));
    const max = Math.max(min, Math.round(Number(cv.maxStaff) || min));
    const per = Number(cv.callsPerPersonHour) > 0 ? Number(cv.callsPerPersonHour) : Infinity;
    return Math.min(max, Math.max(min, Math.ceil(perHour / per - 1e-9)));
  }

  /** Label each weekday busy / normal / slow from calls during office hours. */
  function classifyDays(volume, settings) {
    const open = toMin(settings.officeOpen), close = toMin(settings.officeClose);
    const threshold = (Number((settings.callVolume || {}).busyThresholdPct) || 0) / 100;
    const totals = Array.from({ length: 7 }, (_, d) => expectedCallsPerHour(volume, d, open, close) * ((close - open) / 60));
    const openDays = settings.openDays.filter((d) => volume.daysPerWeekday ? volume.daysPerWeekday[d] > 0 : true);
    const mean = openDays.length ? openDays.reduce((n, d) => n + totals[d], 0) / openDays.length : 0;
    return totals.map((t, d) => {
      const pct = mean > 0 ? (t - mean) / mean : 0;
      const label = !settings.openDays.includes(d) || mean === 0 ? 'normal' : pct >= threshold ? 'busy' : pct <= -threshold ? 'slow' : 'normal';
      return { day: d, calls: Math.round(t * 10) / 10, pct: Math.round(pct * 100), label };
    });
  }

  function shiftLabel(s) {
    return `${DAY_NAMES[s.day].slice(0, 3)} ${fmtRange(s.start, s.end)} ${s.space}`;
  }

  // ------------------------------------------------------------ busy time

  /** Commitments that happen on a given date. */
  function occurrences(worker, date) {
    const wd = weekday(date);
    return (worker.commitments || []).filter((c) => (c.repeat === 'once' ? c.date === date : Number(c.day) === wd));
  }

  function describeCommitment(c) {
    const where = c.location === 'off' ? 'off campus' : 'on campus';
    return `${c.label || 'Busy'} (${where}, ${fmtRange(toMin(c.start), toMin(c.end))})`;
  }

  /**
   * Why a commitment rules out this shift, or null.
   * kind "busy" = the shift overlaps the commitment itself;
   * kind "travel" = it only overlaps the travel buffer of an off-campus commitment.
   */
  function busyConflict(worker, shift, settings) {
    const buffer = Number(settings.travelBufferMinutes) || 0;
    for (const c of occurrences(worker, shift.date)) {
      const s = toMin(c.start), e = toMin(c.end);
      const pad = c.location === 'off' ? buffer : 0;
      if (s - pad < shift.end && shift.start < e + pad) {
        const kind = s < shift.end && shift.start < e ? 'busy' : 'travel';
        return { commitment: c, kind };
      }
    }
    return null;
  }

  /** How close the shift is to an on-campus commitment that day (one trip to campus). */
  function nearClass(worker, shift, settings) {
    const win = Number(settings.nearClassMinutes) || 0;
    let best = null;
    for (const c of occurrences(worker, shift.date)) {
      if (c.location === 'off') continue;
      const s = toMin(c.start), e = toMin(c.end);
      let gap = null, side = null;
      if (shift.start >= e) { gap = shift.start - e; side = 'after'; }
      else if (shift.end <= s) { gap = s - shift.end; side = 'before'; }
      if (gap === null || gap > win) continue;
      const score = gap === 0 ? 1 : 0.5;
      if (!best || score > best.score || (score === best.score && gap < best.gap)) best = { score, gap, side, commitment: c };
    }
    return best;
  }

  function weeklyCap(worker, settings) {
    const caps = [Number(settings.maxHoursPerWeek), Number(worker.maxHoursPerWeek)].filter((x) => x > 0);
    return caps.length ? Math.min(...caps) : Infinity;
  }

  // ------------------------------------------------------------ solver

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function absStart(s) { return s.day * 1440 + s.start; }
  function absEnd(s) { return s.day * 1440 + s.end; }

  /** Hours of rest between two shifts (negative when they overlap). */
  function gapMinutes(a, b) {
    const [first, second] = absStart(a) <= absStart(b) ? [a, b] : [b, a];
    return absStart(second) - absEnd(first);
  }

  function prepare(workers, settings, shiftsOverride, volume) {
    settings = normalizeSettings(settings);
    const shifts = shiftsOverride || generateShifts(settings, volume);
    const shiftById = new Map(shifts.map((s) => [s.id, s]));
    const workerById = new Map(workers.map((w) => [w.id, w]));
    const w = settings.weights;
    const pair = new Map(); // `${wid}|${sid}` -> {eligible, reason, score, notes}
    const eligible = new Map(shifts.map((s) => [s.id, []]));
    for (const worker of workers) {
      const cap = weeklyCap(worker, settings);
      for (const s of shifts) {
        const key = `${worker.id}|${s.id}`;
        const conflict = busyConflict(worker, s, settings);
        if (conflict) {
          const what = describeCommitment(conflict.commitment);
          pair.set(key, { eligible: false, reason: conflict.kind === 'busy' ? `busy: ${what}` : `travel time around ${what}` });
          continue;
        }
        if ((s.end - s.start) / 60 > cap) {
          pair.set(key, { eligible: false, reason: `shift is longer than their ${cap}h weekly limit` });
          continue;
        }
        const notes = [];
        let score = 0;
        const prefs = worker.preferredTimes || [];
        if (prefs.includes(s.band)) {
          score += Number(w.preferredTime) || 0;
          notes.push(`preferred time (${s.band})`);
        }
        const near = nearClass(worker, s, settings);
        if (near) {
          score += (Number(w.nextToClass) || 0) * near.score;
          const rel = near.gap === 0 ? (near.side === 'after' ? 'right after' : 'right before') : `${near.gap} min ${near.side}`;
          notes.push(`${rel} ${near.commitment.label || 'class'}`);
        }
        pair.set(key, { eligible: true, score, notes });
        eligible.get(s.id).push(worker.id);
      }
    }
    const canWork = new Set();
    for (const ids of eligible.values()) ids.forEach((id) => canWork.add(id));
    return { settings, shifts, shiftById, workers, workerById, pair, eligible, canWork };
  }

  /** Mutable assignment state with incremental bookkeeping. */
  function makeState(ctx) {
    return {
      ctx,
      on: new Map(ctx.shifts.map((s) => [s.id, []])), // shiftId -> workerIds
      mine: new Map(ctx.workers.map((w) => [w.id, []])), // workerId -> shiftIds
      minutes: new Map(ctx.workers.map((w) => [w.id, 0])),
    };
  }

  function cloneState(st) {
    return {
      ctx: st.ctx,
      on: new Map([...st.on].map(([k, v]) => [k, v.slice()])),
      mine: new Map([...st.mine].map(([k, v]) => [k, v.slice()])),
      minutes: new Map(st.minutes),
    };
  }

  function add(st, wid, sid) {
    const s = st.ctx.shiftById.get(sid);
    st.on.get(sid).push(wid);
    st.mine.get(wid).push(sid);
    st.minutes.set(wid, st.minutes.get(wid) + (s.end - s.start));
  }

  function remove(st, wid, sid) {
    const s = st.ctx.shiftById.get(sid);
    const a = st.on.get(sid); a.splice(a.indexOf(wid), 1);
    const b = st.mine.get(wid); b.splice(b.indexOf(sid), 1);
    st.minutes.set(wid, st.minutes.get(wid) - (s.end - s.start));
  }

  /** Why `wid` can't be added to `sid` given the current state, or null if allowed. */
  function blocker(st, wid, sid) {
    const { ctx } = st;
    const info = ctx.pair.get(`${wid}|${sid}`);
    if (!info || !info.eligible) return { reason: info ? info.reason : 'unknown worker' };
    const s = ctx.shiftById.get(sid);
    if (st.on.get(sid).includes(wid)) return { reason: 'already on this shift' };
    if (st.on.get(sid).length >= s.headcount) return { reason: 'shift is full' };
    const restMin = (Number(ctx.settings.minRestHours) || 0) * 60;
    for (const tid of st.mine.get(wid)) {
      const t = ctx.shiftById.get(tid);
      const gap = gapMinutes(s, t);
      if (gap < 0) return { reason: `already working ${shiftLabel(t)}`, shift: tid };
      if (gap < restMin) return { reason: `less than ${ctx.settings.minRestHours}h rest next to ${shiftLabel(t)}`, shift: tid };
    }
    const cap = weeklyCap(ctx.workerById.get(wid), ctx.settings);
    const after = (st.minutes.get(wid) + (s.end - s.start)) / 60;
    if (after > cap + 1e-9) return { reason: `would reach ${round2(after)}h, over their ${cap}h weekly limit`, cap: true };
    return null;
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  function evaluate(st) {
    const { ctx } = st;
    let filled = 0, soft = 0;
    for (const [sid, wids] of st.on) {
      filled += wids.length;
      for (const wid of wids) soft += ctx.pair.get(`${wid}|${sid}`).score;
    }
    const hours = [];
    for (const w of ctx.workers) {
      if (ctx.canWork.has(w.id)) hours.push(st.minutes.get(w.id) / 60);
    }
    const spread = hours.length ? Math.max(...hours) - Math.min(...hours) : 0;
    soft -= (Number(ctx.settings.weights.fairHours) || 0) * spread;
    return { filled, soft, spread };
  }

  function better(a, b) {
    if (a.filled !== b.filled) return a.filled > b.filled;
    return a.soft > b.soft + 1e-9;
  }

  function construct(st, rng) {
    const { ctx } = st;
    const fair = Number(ctx.settings.weights.fairHours) || 0;
    const order = ctx.shifts
      .map((s) => ({ s, key: ctx.eligible.get(s.id).length / s.headcount + rng() * 0.5 }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.s);
    for (const s of order) {
      for (let slot = 0; slot < s.headcount; slot++) {
        let best = null, bestVal = -Infinity;
        for (const wid of ctx.eligible.get(s.id)) {
          if (blocker(st, wid, s.id)) continue;
          const val = ctx.pair.get(`${wid}|${s.id}`).score - (fair + 0.5) * (st.minutes.get(wid) / 60) / 4 + rng() * 1.5;
          if (val > bestVal) { bestVal = val; best = wid; }
        }
        if (best === null) break;
        add(st, best, s.id);
      }
    }
  }

  /** Fill open slots by moving someone off another shift that a third person can take. */
  function repair(st) {
    const { ctx } = st;
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (const s of ctx.shifts) {
        while (st.on.get(s.id).length < s.headcount) {
          const direct = ctx.eligible.get(s.id).find((wid) => !blocker(st, wid, s.id));
          if (direct) { add(st, direct, s.id); improved = true; continue; }
          if (!moveInto(st, s)) break;
          improved = true;
        }
      }
    }
  }

  function moveInto(st, s) {
    const { ctx } = st;
    for (const wid of ctx.eligible.get(s.id)) {
      if (st.on.get(s.id).includes(wid)) continue;
      for (const tid of st.mine.get(wid).slice()) {
        remove(st, wid, tid);
        if (!blocker(st, wid, s.id)) {
          const sub = ctx.eligible.get(tid).find((v) => v !== wid && !blocker(st, v, tid));
          if (sub) { add(st, wid, s.id); add(st, sub, tid); return true; }
        }
        add(st, wid, tid);
      }
    }
    return false;
  }

  /** Local search on the soft score; never lowers the number of filled slots. */
  function improve(st, maxPasses) {
    const { ctx } = st;
    let current = evaluate(st);
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      // replace one person on a shift with another
      for (const s of ctx.shifts) {
        for (const wid of st.on.get(s.id).slice()) {
          for (const v of ctx.eligible.get(s.id)) {
            if (v === wid || st.on.get(s.id).includes(v)) continue;
            remove(st, wid, s.id);
            if (!blocker(st, v, s.id)) {
              add(st, v, s.id);
              const score = evaluate(st);
              if (better(score, current)) { current = score; changed = true; break; }
              remove(st, v, s.id);
            }
            add(st, wid, s.id);
          }
        }
      }
      // swap two people between two shifts
      const pairs = [];
      for (const [sid, wids] of st.on) for (const wid of wids) pairs.push([sid, wid]);
      for (let i = 0; i < pairs.length; i++) {
        for (let j = i + 1; j < pairs.length; j++) {
          const [a, w1] = pairs[i], [b, w2] = pairs[j];
          if (a === b || w1 === w2) continue;
          if (!st.on.get(a).includes(w1) || !st.on.get(b).includes(w2)) continue;
          if (st.on.get(a).includes(w2) || st.on.get(b).includes(w1)) continue;
          remove(st, w1, a); remove(st, w2, b);
          let ok = !blocker(st, w2, a);
          if (ok) { add(st, w2, a); ok = !blocker(st, w1, b); if (ok) add(st, w1, b); else remove(st, w2, a); }
          if (ok) {
            const score = evaluate(st);
            if (better(score, current)) { current = score; changed = true; pairs[i] = [a, w2]; pairs[j] = [b, w1]; continue; }
            remove(st, w2, a); remove(st, w1, b);
          }
          add(st, w1, a); add(st, w2, b);
        }
      }
      if (!changed) break;
    }
    return current;
  }

  function diagnose(st, s) {
    const { ctx } = st;
    const missing = s.headcount - st.on.get(s.id).length;
    const reasons = [];
    for (const w of ctx.workers) {
      if (st.on.get(s.id).includes(w.id)) continue;
      const b = blocker(st, w.id, s.id);
      reasons.push({ workerId: w.id, name: w.name, reason: b ? b.reason : 'free, but every way of adding them leaves another shift open' });
    }
    const nobody = ctx.eligible.get(s.id).length === 0;
    const summary = nobody
      ? 'Nobody can work this shift: everyone is busy, travelling, or over their limit.'
      : 'Everyone who could work it is already scheduled at that time, needs rest, or is at their weekly limit.';
    return { shiftId: s.id, missing, summary, reasons };
  }

  /**
   * Build a schedule.
   * workers: [{id, name, maxHoursPerWeek?, preferredTimes: [band], commitments: [...]}]
   * commitment: {id, label, start "HH:MM", end "HH:MM", location "on"|"off",
   *              repeat "weekly"|"once", day 0-6 (weekly), date "YYYY-MM-DD" (once)}
   */
  function solve(workers, settings, options) {
    const opts = Object.assign({ seed: 1, shifts: null, volume: null }, options || {});
    settings = normalizeSettings(settings);
    const staff = staffShifts(workers, settings);
    const students = workers.filter((w) => !isStaff(w));
    const shifts = opts.shifts || generateShifts(settings, opts.volume, staff);
    const ctx = prepare(students, settings, shifts, opts.volume);
    const restarts = Math.max(1, Number(opts.restarts || ctx.settings.restarts) || 1);
    let best = null, bestScore = null;
    for (let r = 0; r < restarts; r++) {
      const rng = mulberry32(opts.seed * 7919 + r);
      const st = makeState(ctx);
      construct(st, rng);
      repair(st);
      const score = improve(st, 20);
      if (!best || better(score, bestScore)) { best = cloneState(st); bestScore = score; }
    }
    const result = summarize(best, bestScore);
    result.dayLoads = opts.volume ? classifyDays(opts.volume, ctx.settings) : null;
    // staff go on the calendar as entered; they count toward coverage but are never moved
    result.staffShifts = staff;
    for (const w of workers) if (isStaff(w)) result.hours[w.id] = 0;
    for (const x of staff) result.hours[x.workerId] = round2(result.hours[x.workerId] + (x.end - x.start) / 60);
    result.stats.staffShifts = staff.length;
    result.stats.staffHours = round2(staff.reduce((h, x) => h + (x.end - x.start) / 60, 0));
    // the demand before staff, so the audit can re-check the coverage arithmetic
    result.demand = opts.shifts ? null : generateShifts(ctx.settings, opts.volume);
    return result;
  }

  function summarize(st, score) {
    const { ctx } = st;
    const assignments = [];
    for (const s of ctx.shifts) {
      for (const wid of st.on.get(s.id)) {
        assignments.push({ shiftId: s.id, workerId: wid, notes: ctx.pair.get(`${wid}|${s.id}`).notes.slice() });
      }
    }
    const unfilled = ctx.shifts.filter((s) => st.on.get(s.id).length < s.headcount).map((s) => diagnose(st, s));
    const hours = {};
    for (const w of ctx.workers) hours[w.id] = round2(st.minutes.get(w.id) / 60);
    const slots = ctx.shifts.reduce((n, s) => n + s.headcount, 0);
    const prefMet = assignments.filter((a) => a.notes.some((n) => n.startsWith('preferred'))).length;
    const nearCls = assignments.filter((a) => a.notes.some((n) => !n.startsWith('preferred'))).length;
    return {
      settings: ctx.settings,
      shifts: ctx.shifts,
      assignments,
      unfilled,
      hours,
      stats: { slots, filled: score.filled, preferredTimeMet: prefMet, nextToClass: nearCls, hoursSpread: round2(score.spread) },
    };
  }

  /** Independent re-check of every hard rule. Returns a list of problems (empty = OK). */
  function audit(result, workers) {
    const settings = result.settings;
    const byId = new Map(result.shifts.map((s) => [s.id, s]));
    const wById = new Map(workers.map((w) => [w.id, w]));
    const problems = [];
    const per = new Map();
    for (const a of result.assignments) {
      const s = byId.get(a.shiftId), w = wById.get(a.workerId);
      if (!s || !w) { problems.push(`unknown shift or worker in ${a.shiftId}/${a.workerId}`); continue; }
      const c = busyConflict(w, s, settings);
      if (c) problems.push(`${w.name} on ${shiftLabel(s)} conflicts with ${describeCommitment(c.commitment)}`);
      if (!per.has(w.id)) per.set(w.id, []);
      per.get(w.id).push(s);
    }
    for (const s of result.shifts) {
      const n = result.assignments.filter((a) => a.shiftId === s.id).length;
      if (n > s.headcount) problems.push(`${shiftLabel(s)} has ${n} people, headcount ${s.headcount}`);
    }
    const restMin = (Number(settings.minRestHours) || 0) * 60;
    for (const [wid, list] of per) {
      const w = wById.get(wid);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const gap = gapMinutes(list[i], list[j]);
          if (list[i].id === list[j].id) problems.push(`${w.name} assigned twice to ${shiftLabel(list[i])}`);
          else if (gap < 0) problems.push(`${w.name}: ${shiftLabel(list[i])} overlaps ${shiftLabel(list[j])}`);
          else if (gap < restMin) problems.push(`${w.name}: only ${gap} min rest between shifts`);
        }
      }
      const hrs = list.reduce((h, s) => h + (s.end - s.start) / 60, 0);
      if (hrs > weeklyCap(w, settings) + 1e-9) problems.push(`${w.name}: ${hrs}h is over the weekly limit`);
    }
    for (const a of result.assignments) {
      if (isStaff(wById.get(a.workerId))) problems.push(`staff member ${wById.get(a.workerId).name} was given a student shift`);
    }
    // staff schedules must be exactly what was entered
    const expected = staffShifts(workers, settings);
    const got = result.staffShifts || [];
    const key = (x) => `${x.workerId}|${x.date}|${x.start}|${x.end}|${x.space}`;
    const gotKeys = new Set(got.map(key)), wantKeys = new Set(expected.map(key));
    for (const x of expected) if (!gotKeys.has(key(x))) problems.push(`staff shift missing or moved: ${wById.get(x.workerId).name} ${shiftLabel(x)}`);
    for (const x of got) if (!wantKeys.has(key(x))) problems.push(`unexpected staff shift: ${shiftLabel(x)}`);
    // staff + student spots must equal the need at every moment (no gap, no double count)
    if (result.demand) {
      const groups = new Map();
      for (const x of result.demand) {
        const k = `${x.day}|${x.space}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(x);
      }
      for (const [k, blocks] of groups) {
        const [day, space] = [Number(k.split('|')[0]), k.slice(k.indexOf('|') + 1)];
        const mine = (list) => list.filter((x) => x.day === day && x.space === space);
        const staffHere = mine(got), studentsHere = mine(result.shifts);
        const pts = new Set();
        for (const x of [...blocks, ...staffHere, ...studentsHere]) { pts.add(x.start); pts.add(x.end); }
        const t = [...pts].sort((a, b) => a - b);
        for (let i = 0; i < t.length - 1; i++) {
          const a = t[i], b = t[i + 1];
          const cover = (x) => x.start <= a && b <= x.end;
          const need = blocks.filter(cover).reduce((n, x) => n + x.headcount, 0);
          const staffN = staffHere.filter(cover).length;
          const spots = studentsHere.filter(cover).reduce((n, x) => n + x.headcount, 0);
          if (spots !== Math.max(0, need - staffN)) {
            problems.push(`${DAY_NAMES[day].slice(0, 3)} ${fmtRange(a, b)} ${space}: needs ${need}, staff ${staffN}, student spots ${spots}`);
          }
        }
      }
    }
    return problems;
  }

  return {
    DAY_NAMES, BANDS,
    toMin, fmt, fmtRange, addDays, weekday, mondayOf,
    defaultSettings, normalizeSettings, defaultCallVolumeSettings,
    parseCsv, findHeaderRow, detectColumns, parseTimestamp, parseClock, aggregateCalls,
    expectedCallsPerHour, staffForCalls, classifyDays,
    splitDay, dayBlocks, bandOf, generateShifts, shiftLabel,
    isStaff, staffShifts, studentPieces,
    occurrences, describeCommitment, busyConflict, nearClass, weeklyCap,
    solve, audit,
  };
});
