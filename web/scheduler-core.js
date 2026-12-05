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
    };
  }

  /** Fill in anything missing (e.g. from an older export) with defaults. */
  function normalizeSettings(s) {
    const d = defaultSettings(s && s.weekStart);
    const out = Object.assign({}, d, s || {});
    out.bandStarts = Object.assign({}, d.bandStarts, (s && s.bandStarts) || {});
    out.weights = Object.assign({}, d.weights, (s && s.weights) || {});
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

  function generateShifts(settings) {
    const blocks = dayBlocks(settings);
    const shifts = [];
    for (let d = 0; d < 7; d++) {
      if (!settings.openDays.includes(d)) continue;
      const date = addDays(settings.weekStart, d);
      settings.spaces.forEach((space, si) => {
        blocks.forEach(([start, end], k) => {
          shifts.push({
            id: `${date}#${si}#${k}`,
            date,
            day: d,
            start,
            end,
            space: space.name,
            headcount: Math.max(1, Number(space.headcount) || 1),
            band: bandOf(start, end, settings),
          });
        });
      });
    }
    return shifts;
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

  function prepare(workers, settings, shiftsOverride) {
    settings = normalizeSettings(settings);
    const shifts = shiftsOverride || generateShifts(settings);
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
    const opts = Object.assign({ seed: 1, shifts: null }, options || {});
    const ctx = prepare(workers, settings, opts.shifts);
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
    return summarize(best, bestScore);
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
    return problems;
  }

  return {
    DAY_NAMES, BANDS,
    toMin, fmt, fmtRange, addDays, weekday, mondayOf,
    defaultSettings, normalizeSettings,
    splitDay, dayBlocks, bandOf, generateShifts, shiftLabel,
    occurrences, describeCommitment, busyConflict, nearClass, weeklyCap,
    solve, audit,
  };
});
