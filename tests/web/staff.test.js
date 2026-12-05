// Staff (fixed schedules) and students (generated shifts). Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../web/scheduler-core.js');

const MON = '2026-12-07';
const m = core.toMin;

// One desk open 09:00-12:00 that needs two people, as in the request's example.
const desk = (over = {}) => Object.assign(core.defaultSettings(MON), {
  officeOpen: '09:00', officeClose: '12:00', openDays: [0, 1, 2, 3, 4],
  spaces: [{ name: 'Desk', headcount: 2 }], targetShiftHours: 3, restarts: 10,
}, over);

let n = 0;
const student = (name, extra = {}) => Object.assign({ id: `s${++n}`, name, role: 'student', preferredTimes: [], commitments: [] }, extra);
const staff = (name, extra = {}) => Object.assign({ id: `t${++n}`, name, role: 'staff', workDays: [0, 1, 2, 3, 4], workStart: '09:00', workEnd: '12:00', workSpace: 'Desk', preferredTimes: [], commitments: [] }, extra);
const weekly = (day, start, end, location = 'on', label = 'Class') => ({ id: `c${++n}`, label, day, start, end, location, repeat: 'weekly' });

function solved(workers, s, opts) {
  const r = core.solve(workers, s, opts);
  assert.deepEqual(core.audit(r, workers), [], 'audit must be clean');
  return r;
}
const monday = (r) => r.shifts.filter((x) => x.day === 0);

test('example: desk needs 2 from 9 to 12, one staff member works it, so one student is scheduled alongside', () => {
  const pat = staff('Pat', { workDays: [0] });
  const ana = student('Ana');
  const r = solved([pat, ana], desk({ openDays: [0] }));
  assert.equal(r.staffShifts.length, 1);
  assert.deepEqual([r.staffShifts[0].start, r.staffShifts[0].end], [m('09:00'), m('12:00')]);
  const mon = monday(r);
  assert.equal(mon.length, 1);
  assert.deepEqual([mon[0].start, mon[0].end, mon[0].headcount], [m('09:00'), m('12:00'), 1]);
  assert.deepEqual(r.assignments.map((a) => a.workerId), [ana.id]);
  assert.equal(r.unfilled.length, 0);
});

test('example: no student free for part of the window, so that time is flagged as open', () => {
  const pat = staff('Pat', { workDays: [0] });
  const ana = student('Ana', { commitments: [weekly(0, '10:00', '11:00', 'on', 'Biology')] });
  const r = solved([pat, ana], desk({ openDays: [0] }));
  assert.equal(r.unfilled.length, 1);
  const open = r.shifts.find((x) => x.id === r.unfilled[0].shiftId);
  assert.deepEqual([open.start, open.end], [m('09:00'), m('12:00')]);
  assert.equal(r.unfilled[0].missing, 1);
  assert.match(r.unfilled[0].reasons.find((x) => x.workerId === ana.id).reason, /busy: Biology/);
  assert.equal(r.staffShifts.length, 1, 'the staff shift is still placed');
});

test('staff cover part of the window: students fill the rest, layered by how many are still needed', () => {
  const pat = staff('Pat', { workDays: [0], workStart: '09:00', workEnd: '10:30' });
  const r = solved([pat, student('Ana'), student('Ben')], desk({ openDays: [0] }));
  const mon = monday(r).map((x) => [core.fmt(x.start), core.fmt(x.end), x.headcount]);
  // 09:00-10:30 needs 1 more, 10:30-12:00 needs 2 more
  assert.deepEqual(mon, [['09:00', '12:00', 1], ['10:30', '12:00', 1]]);
  assert.equal(r.unfilled.length, 0);
});

test('staff covering the whole need leaves no student shifts that day', () => {
  const r = solved([staff('Pat', { workDays: [0] }), staff('Lee', { workDays: [0] }), student('Ana')], desk({ openDays: [0] }));
  assert.equal(monday(r).length, 0);
  assert.equal(r.assignments.length, 0);
  assert.equal(r.unfilled.length, 0);
});

test('staff only count toward their own space', () => {
  const s = desk({ openDays: [0], spaces: [{ name: 'Desk', headcount: 1 }, { name: 'Phones', headcount: 1 }] });
  const r = solved([staff('Pat', { workDays: [0] }), student('Ana')], s);
  assert.deepEqual(monday(r).map((x) => x.space), ['Phones']);
});

test('staff hours repeat on the selected days only, and carry forward to every week', () => {
  const pat = staff('Pat', { workDays: [0, 2, 4], workStart: '08:00', workEnd: '16:30' });
  for (const week of [MON, '2026-12-14', '2027-03-01']) {
    const list = core.staffShifts([pat], core.normalizeSettings(desk({ weekStart: week })));
    assert.deepEqual(list.map((x) => x.date), [week, core.addDays(week, 2), core.addDays(week, 4)]);
    assert.ok(list.every((x) => x.start === m('08:00') && x.end === m('16:30') && x.space === 'Desk'));
  }
});

test('regenerating never changes the staff schedule or gives staff a student shift', () => {
  const pat = staff('Pat', { workStart: '10:00', workEnd: '12:00' });
  const team = [pat, student('Ana'), student('Ben'), student('Cy')];
  const first = solved(team, desk(), { seed: 1 });
  for (const seed of [2, 3, 17]) {
    const again = solved(team, desk(), { seed });
    assert.deepEqual(again.staffShifts, first.staffShifts);
    assert.ok(again.assignments.every((a) => a.workerId !== pat.id));
  }
  // changing a student does not move staff either
  team[1].commitments.push(weekly(1, '09:00', '12:00', 'off', 'Job'));
  assert.deepEqual(solved(team, desk(), { seed: 5 }).staffShifts, first.staffShifts);
});

test('staff hours are reported; staff are not part of the student hours fairness', () => {
  const pat = staff('Pat');
  const r = solved([pat, student('Ana'), student('Ben')], desk({ maxHoursPerWeek: 20 }));
  assert.equal(r.hours[pat.id], 15);
  assert.equal(r.stats.staffHours, 15);
  assert.equal(r.stats.staffShifts, 5);
});

test('students still keep busy times, travel buffers, preferences and nearness to class', () => {
  const s = desk({ openDays: [0], officeOpen: '09:00', officeClose: '17:00', targetShiftHours: 4, travelBufferMinutes: 30,
    spaces: [{ name: 'Desk', headcount: 2 }] });
  const pat = staff('Pat', { workDays: [0], workStart: '09:00', workEnd: '17:00' });
  // one student spot per half-day remains
  const commuter = student('Commuter', { preferredTimes: ['morning', 'afternoon'], commitments: [weekly(0, '13:15', '14:00', 'off', 'Job')] });
  const morning = student('Morning', { preferredTimes: ['morning'] });
  const afternoon = student('Afternoon', { preferredTimes: ['afternoon'], commitments: [weekly(0, '12:00', '13:00', 'on', 'Lab')] });
  const r = solved([pat, commuter, morning, afternoon], s);
  const who = (start) => r.assignments.filter((a) => r.shifts.find((x) => x.id === a.shiftId).start === m(start)).map((a) => a.workerId);
  assert.deepEqual(who('09:00'), [morning.id]);
  assert.deepEqual(who('13:00'), [afternoon.id]);
  assert.ok(r.assignments.every((a) => a.workerId !== commuter.id), 'the off-campus job plus travel blocks both shifts');
  assert.ok(r.assignments.find((a) => a.workerId === afternoon.id).notes.some((x) => /right after Lab/.test(x)));
});

test('with no staff, shift generation is unchanged', () => {
  const s = core.normalizeSettings(core.defaultSettings(MON));
  assert.deepEqual(core.generateShifts(s, null, []), core.generateShifts(s));
  assert.deepEqual(core.generateShifts(s, null, core.staffShifts([student('Ana')], s)), core.generateShifts(s));
});

test('the audit catches a staff shift that was moved or dropped', () => {
  const pat = staff('Pat', { workDays: [0] });
  const team = [pat, student('Ana')];
  const r = core.solve(team, desk({ openDays: [0] }));
  r.staffShifts = r.staffShifts.map((x) => Object.assign({}, x, { start: x.start + 60 }));
  const problems = core.audit(r, team);
  assert.ok(problems.some((p) => /staff shift missing or moved/.test(p)));
  assert.ok(problems.some((p) => /needs 2, staff 0, student spots 1/.test(p)), 'coverage re-check also notices');
});
