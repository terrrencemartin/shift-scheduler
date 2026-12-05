// Run: node --test tests/web/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../../web/scheduler-core.js');

const settings = (over = {}) => Object.assign(C.defaultSettings('2026-12-07'), { restarts: 5 }, over);
const csvToVolume = (text) => {
  const rows = C.parseCsv(text);
  const hi = C.findHeaderRow(rows);
  return C.aggregateCalls(rows.slice(hi + 1), C.detectColumns(rows[hi]), 'test');
};

test('parses the timestamp formats exports commonly use', () => {
  const cases = {
    '2026-11-02 09:15:30': ['2026-11-02', 555],
    '2026-11-02T14:05:00Z': ['2026-11-02', 845],
    '11/02/2026 09:15:30 AM': ['2026-11-02', 555],
    '11/02/2026 12:05 PM': ['2026-11-02', 725],
    '11/02/2026 12:05 AM': ['2026-11-02', 5],
    'Nov 2, 2026 3:45:00 PM': ['2026-11-02', 945],
    'Monday, November 2, 2026 08:00': ['2026-11-02', 480],
    '2 Nov 2026 17:30': ['2026-11-02', 1050],
    '25/11/2026 10:00': ['2026-11-25', 600], // day > 12, so day/month/year
  };
  for (const [text, [date, minute]] of Object.entries(cases)) {
    assert.deepEqual(C.parseTimestamp(text, 'mdy'), { date, minute }, text);
  }
  assert.deepEqual(C.parseTimestamp('03/04/2026 10:00', 'dmy'), { date: '2026-04-03', minute: 600 });
  assert.equal(C.parseTimestamp('02/30/2026 10:00', 'mdy'), null);
  assert.equal(C.parseTimestamp('not a date', 'mdy'), null);
});

test('CSV parser handles quotes, commas in fields, CRLF, BOM and semicolons', () => {
  assert.deepEqual(C.parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
  assert.deepEqual(C.parseCsv('a;b\n1;2\n'), [['a', 'b'], ['1', '2']]);
});

test('detects Zoom-style columns, skips preamble lines, and filters to inbound calls', () => {
  const text = [
    'Call Logs Report',
    'From 2026-11-02 to 2026-11-08',
    'Call ID,Direction,Caller Number,Date & Time,Duration',
    'A1,Inbound,+1 555-0101,11/02/2026 09:10:00 AM,00:03:00',
    'A2,Inbound,+1 555-0102,11/02/2026 09:50:00 AM,00:03:00',
    'A3,Outbound,+1 555-0103,11/02/2026 09:55:00 AM,00:03:00',
    'A4,Inbound,+1 555-0104,garbage,00:03:00',
  ].join('\n');
  const rows = C.parseCsv(text);
  const hi = C.findHeaderRow(rows);
  assert.equal(hi, 2);
  const m = C.detectColumns(rows[hi]);
  assert.equal(m.datetime, 3);
  assert.equal(m.direction, 1);
  const v = C.aggregateCalls(rows.slice(hi + 1), m, 'x');
  assert.equal(v.totalCalls, 2);
  assert.equal(v.rowsFiltered, 1);
  assert.equal(v.rowsSkipped, 1);
  assert.equal(v.avg[0][9], 2);
});

test('keeps only hourly totals, never phone numbers or names', () => {
  const v = csvToVolume('Caller Name,Caller Number,Start Time\nPat Sample,+1 555-0199,2026-11-02 10:00\n');
  const stored = JSON.stringify(v);
  assert.ok(!stored.includes('555-0199'));
  assert.ok(!stored.includes('Pat Sample'));
});

test('pre-aggregated exports (date, hour, count) are supported', () => {
  const v = csvToVolume('Date,Hour,Total Calls\n2026-11-02,9,12\n2026-11-02,10,"1,000"\n2026-11-09,9,8\n');
  assert.equal(v.avg[0][9], 10); // (12 + 8) / 2 Mondays
  assert.equal(v.avg[0][10], 500); // (1000 + 0) / 2 Mondays
});

test('averages count weekdays with no calls as zero', () => {
  // Two Mondays in range, calls only on the first
  const v = csvToVolume('Start Time\n2026-11-02 09:00\n2026-11-02 09:30\n2026-11-09 08:00\n');
  assert.equal(v.avg[0][9], 1);
});

test('busy and slow days, and call-center headcount from volume', () => {
  const v = csvToVolume(fs.readFileSync(path.join(__dirname, '../../data/sample/zoom_call_log.sample.csv'), 'utf8'));
  const s = settings();
  const loads = C.classifyDays(v, s);
  assert.equal(loads[0].label, 'busy'); // sample Mondays are busy
  assert.equal(loads[4].label, 'slow'); // sample Fridays are slow
  const shifts = C.generateShifts(s, v);
  for (const x of shifts.filter((sh) => sh.space === 'Call Center')) {
    assert.equal(x.headcount, C.staffForCalls(x.expectedCallsPerHour, s.callVolume), 'headcount matches the shown calls/hour');
  }
  assert.equal(shifts.find((x) => x.day === 0 && x.space === 'Call Center').headcount, 2, 'busy Monday morning needs two people');
  assert.ok(shifts.filter((x) => x.day === 4 && x.space === 'Call Center').every((x) => x.headcount === 1), 'slow Friday needs one');
  assert.ok(shifts.filter((x) => x.space === 'Walk-in').every((x) => x.headcount === 1), 'walk-in unaffected');
  s.callVolume.enabled = false;
  assert.ok(C.generateShifts(s, v).every((x) => x.headcount === 1));
});

test('staffing is clamped between min and max', () => {
  const cv = { callsPerPersonHour: 10, minStaff: 1, maxStaff: 3 };
  assert.equal(C.staffForCalls(0, cv), 1);
  assert.equal(C.staffForCalls(10, cv), 1);
  assert.equal(C.staffForCalls(10.5, cv), 2);
  assert.equal(C.staffForCalls(99, cv), 3);
});

test('solver uses volume-based headcount and still respects every rule', () => {
  const v = csvToVolume(fs.readFileSync(path.join(__dirname, '../../data/sample/zoom_call_log.sample.csv'), 'utf8'));
  const workers = Array.from({ length: 8 }, (_, i) => ({ id: `w${i}`, name: `W${i}`, preferredTimes: [], commitments: [] }));
  const r = C.solve(workers, settings(), { volume: v });
  assert.deepEqual(C.audit(r, workers), []);
  const extra = C.generateShifts(settings(), v).reduce((n, x) => n + x.headcount - 1, 0);
  assert.ok(extra >= 1, 'busy hours add people');
  assert.equal(r.stats.slots, 20 + extra);
  assert.equal(r.dayLoads[0].label, 'busy');
});
