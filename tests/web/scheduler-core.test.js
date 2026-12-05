// Run: node --test tests/web
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../web/scheduler-core.js');

const MON = '2026-12-07';
const settings = (over = {}) => Object.assign(core.defaultSettings(MON), { restarts: 10 }, over);

let nextId = 0;
const worker = (name, extra = {}) => Object.assign({ id: `w${++nextId}`, name, preferredTimes: [], commitments: [] }, extra);
const weekly = (day, start, end, location = 'on', label = 'Class') => ({ id: `c${++nextId}`, label, day, start, end, location, repeat: 'weekly' });
const shift = (id, start, end, day = 0, extra = {}) => Object.assign({
  id, date: core.addDays(MON, day), day, start: core.toMin(start), end: core.toMin(end), space: 'Walk-in', headcount: 1, band: 'morning',
}, extra);

function solved(workers, s, opts) {
  const r = core.solve(workers, s, opts);
  assert.deepEqual(core.audit(r, workers), [], 'hard-rule audit must be clean');
  return r;
}
const on = (r, sid) => r.assignments.filter((a) => a.shiftId === sid).map((a) => a.workerId);

// ---- the example from the request ---------------------------------------

test('on-campus class 10-11: a shift may start at 11:00', () => {
  const w = worker('A', { commitments: [weekly(0, '10:00', '11:00', 'on', 'Biology class')] });
  const s = settings();
  assert.equal(core.busyConflict(w, shift('x', '11:00', '14:00'), s), null);
  assert.equal(core.busyConflict(w, shift('x', '07:00', '10:00'), s), null);
  assert.equal(core.busyConflict(w, shift('x', '10:30', '12:00'), s).kind, 'busy');
});

test('off-campus 10-11 with 30 min buffer: earlier shift ends by 9:30, next starts 11:30 at the earliest', () => {
  const w = worker('A', { commitments: [weekly(0, '10:00', '11:00', 'off', "Doctor's appointment")] });
  const s = settings({ travelBufferMinutes: 30 });
  assert.equal(core.busyConflict(w, shift('x', '07:30', '09:30'), s), null);
  assert.equal(core.busyConflict(w, shift('x', '07:30', '09:45'), s).kind, 'travel');
  assert.equal(core.busyConflict(w, shift('x', '11:30', '14:00'), s), null);
  assert.equal(core.busyConflict(w, shift('x', '11:15', '14:00'), s).kind, 'travel');
  assert.equal(core.busyConflict(w, shift('x', '11:00', '14:00'), s).kind, 'travel');
});

test('travel buffer is configurable', () => {
  const w = worker('A', { commitments: [weekly(0, '10:00', '11:00', 'off')] });
  assert.equal(core.busyConflict(w, shift('x', '11:15', '14:00'), settings({ travelBufferMinutes: 15 })), null);
  assert.ok(core.busyConflict(w, shift('x', '11:15', '14:00'), settings({ travelBufferMinutes: 45 })));
});

test('solver puts the worker on the 11:00 shift after an on-campus class, not when off campus', () => {
  const shifts = [shift('s11', '11:00', '14:00')];
  const onCampus = worker('A', { commitments: [weekly(0, '10:00', '11:00', 'on')] });
  assert.deepEqual(on(solved([onCampus], settings(), { shifts }), 's11'), [onCampus.id]);
  const offCampus = worker('B', { commitments: [weekly(0, '10:00', '11:00', 'off')] });
  const r = solved([offCampus], settings({ travelBufferMinutes: 30 }), { shifts });
  assert.deepEqual(on(r, 's11'), []);
  assert.match(r.unfilled[0].reasons[0].reason, /travel time/);
});

// ---- busy blocks --------------------------------------------------------

test('never schedules over a busy block; unfilled shift explains why', () => {
  const w = worker('A', { commitments: [weekly(0, '08:00', '12:00', 'on', 'Chemistry lab')] });
  const r = solved([w], settings(), { shifts: [shift('s', '07:30', '12:45')] });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.unfilled.length, 1);
  assert.match(r.unfilled[0].reasons[0].reason, /busy: Chemistry lab/);
});

test('one-time commitments only block their own date', () => {
  const once = { id: 'o', label: 'Dentist', date: core.addDays(MON, 1), start: '09:00', end: '10:00', location: 'off', repeat: 'once' };
  const w = worker('A', { commitments: [once] });
  const s = settings();
  assert.equal(core.busyConflict(w, shift('mon', '08:00', '12:00', 0), s), null);
  assert.ok(core.busyConflict(w, shift('tue', '08:00', '12:00', 1), s));
});

// ---- preferences and one trip to campus ---------------------------------

test('preferred shift times are honored when possible', () => {
  const shifts = [shift('am', '07:30', '12:45', 0, { band: 'morning' }), shift('aft', '12:45', '18:00', 1, { band: 'afternoon' })];
  const a = worker('A', { preferredTimes: ['afternoon'], maxHoursPerWeek: 6 });
  const b = worker('B', { preferredTimes: ['morning'], maxHoursPerWeek: 6 });
  const r = solved([a, b], settings(), { shifts });
  assert.deepEqual(on(r, 'am'), [b.id]);
  assert.deepEqual(on(r, 'aft'), [a.id]);
});

test('among preferred shifts, favors the one next to an on-campus class', () => {
  // Both shifts are mornings (preferred). Tuesday's starts right when class ends.
  const w = worker('A', { preferredTimes: ['morning'], commitments: [weekly(1, '07:00', '08:00', 'on', 'Biology class')] });
  const shifts = [shift('mon', '08:00', '11:00', 0), shift('tue', '08:00', '11:00', 1)];
  const r = solved([w], settings({ maxHoursPerWeek: 3 }), { shifts });
  assert.deepEqual(on(r, 'tue'), [w.id]);
  assert.match(r.assignments[0].notes.join(' '), /right after Biology class/);
});

test('preference outweighs class adjacency', () => {
  const w = worker('A', { preferredTimes: ['afternoon'], commitments: [weekly(0, '07:00', '08:00', 'on')] });
  const shifts = [shift('am', '08:00', '11:00', 0, { band: 'morning' }), shift('pm', '14:00', '17:00', 1, { band: 'afternoon' })];
  const r = solved([w], settings({ maxHoursPerWeek: 3 }), { shifts });
  assert.deepEqual(on(r, 'pm'), [w.id]);
});

// ---- other hard rules ---------------------------------------------------

test('no overlapping shifts and minimum rest', () => {
  const w = worker('A');
  const r = solved([w], settings({ minRestHours: 8 }), {
    shifts: [shift('a', '07:30', '12:45', 0, { space: 'Call Center' }), shift('b', '07:30', '12:45', 0), shift('c', '12:45', '18:00', 0)],
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.unfilled.length, 2);
});

test('weekly hours limit uses the stricter of worker and global limits', () => {
  const w = worker('A', { maxHoursPerWeek: 10 });
  const shifts = [0, 1, 2, 3, 4].map((d) => shift(`d${d}`, '07:30', '12:45', d));
  const r = solved([w], settings({ maxHoursPerWeek: 20 }), { shifts });
  assert.equal(r.hours[w.id], 5.25); // a second 5.25h shift would make 10.5h > 10h
  assert.match(r.unfilled[0].reasons[0].reason, /weekly limit/);
});

test('hours spread fairly between equally available workers', () => {
  const ws = [worker('A'), worker('B')];
  const shifts = [0, 1, 2, 3].map((d) => shift(`d${d}`, '08:00', '12:00', d));
  const r = solved(ws, settings(), { shifts });
  assert.deepEqual(Object.values(r.hours).sort(), [8, 8]);
});

test('repair moves people to fill a shift only one person can take', () => {
  // B can only do Monday; a greedy pick of B elsewhere would leave Monday empty.
  const a = worker('A');
  const b = worker('B', { commitments: [1, 2, 3, 4].map((d) => weekly(d, '00:00', '23:59', 'off')) });
  const shifts = [shift('mon1', '08:00', '12:00', 0, { space: 'Call Center' }), shift('mon2', '08:00', '12:00', 0), shift('tue', '08:00', '12:00', 1)];
  const r = solved([a, b], settings(), { shifts, restarts: 1 });
  assert.equal(r.unfilled.length, 0);
});

// ---- shift generation ---------------------------------------------------

test('slider target splits the office day into equal shifts', () => {
  const blocks = (h) => core.splitDay(core.toMin('07:30'), core.toMin('18:00'), h, 8, 15).map(([a, b]) => core.fmtRange(a, b));
  assert.deepEqual(blocks(5.25), ['07:30–12:45', '12:45–18:00']);
  assert.deepEqual(blocks(3.5), ['07:30–11:00', '11:00–14:30', '14:30–18:00']);
  assert.deepEqual(blocks(12), ['07:30–12:45', '12:45–18:00']); // capped by 8h max
});

test('default settings generate Mon-Fri shifts for Call Center and Walk-in', () => {
  const shifts = core.generateShifts(settings());
  assert.equal(shifts.length, 5 * 2 * 2);
  assert.deepEqual([...new Set(shifts.map((s) => s.space))], ['Call Center', 'Walk-in']);
  assert.deepEqual([...new Set(shifts.map((s) => s.band))], ['morning', 'afternoon']);
});

// ---- robustness ---------------------------------------------------------

test('random scenarios never break a hard rule and are deterministic', () => {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let trial = 0; trial < 25; trial++) {
    const ws = Array.from({ length: 3 + Math.floor(rnd() * 6) }, (_, i) => worker(`W${i}`, {
      maxHoursPerWeek: rnd() < 0.3 ? 8 : undefined,
      preferredTimes: core.BANDS.filter(() => rnd() < 0.4).map((b) => b.key),
      commitments: Array.from({ length: Math.floor(rnd() * 6) }, () => {
        const start = 7 * 60 + Math.floor(rnd() * 20) * 30;
        return weekly(Math.floor(rnd() * 5), core.fmt(start), core.fmt(start + 60 + Math.floor(rnd() * 4) * 30), rnd() < 0.5 ? 'on' : 'off');
      }),
    }));
    const s = settings({ targetShiftHours: [3, 3.5, 5.25][trial % 3], minRestHours: trial % 2 ? 0 : 8 });
    const r1 = solved(ws, s, { seed: trial });
    const r2 = core.solve(ws, s, { seed: trial });
    assert.deepEqual(r1.assignments, r2.assignments);
    assert.equal(r1.stats.filled + r1.unfilled.reduce((n, u) => n + u.missing, 0), r1.stats.slots);
  }
});
