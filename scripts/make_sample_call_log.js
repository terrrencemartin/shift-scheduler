// Writes data/sample/zoom_call_log.sample.csv: FAKE call log in the style of a
// Zoom Phone call-log export (fictional 555-01xx numbers, "Sample" names).
// Pattern: Mondays busy, Fridays slow, peaks late morning and mid-afternoon.
// Usage: node scripts/make_sample_call_log.js
const fs = require('fs');
const path = require('path');

let seed = 20261102;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const poisson = (lambda) => { let k = 0, p = 1; const L = Math.exp(-lambda); do { k++; p *= rnd(); } while (p > L); return k - 1; };

const perHour = { 7: 2, 8: 4, 9: 7, 10: 10, 11: 11, 12: 7, 13: 8, 14: 10, 15: 9, 16: 6, 17: 3 };
const dayFactor = [1.6, 1.0, 1.0, 1.1, 0.6, 0, 0]; // Mon..Sun
const results = ['Answered', 'Answered', 'Answered', 'Answered', 'Missed', 'Voicemail'];
const pad = (n) => String(n).padStart(2, '0');
const us = (d, h, m, s) => {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()} ${pad(h12)}:${pad(m)}:${pad(s)} ${h < 12 ? 'AM' : 'PM'}`;
};

const rows = [['Call ID', 'Direction', 'Caller Name', 'Caller Number', 'Callee Name', 'Callee Number', 'Date & Time', 'Duration', 'Result']];
let id = 1;
for (let day = 0; day < 28; day++) {
  const d = new Date(Date.UTC(2026, 10, 2 + day)); // starts Mon 2 Nov 2026
  const wd = (d.getUTCDay() + 6) % 7;
  for (const [hStr, base] of Object.entries(perHour)) {
    const h = Number(hStr);
    const n = poisson(base * dayFactor[wd] * (h === 7 ? 0.5 : 1));
    for (let i = 0; i < n; i++) {
      const m = h === 7 ? 30 + Math.floor(rnd() * 30) : Math.floor(rnd() * 60);
      const inbound = rnd() < 0.85;
      const caller = `+1 555-01${pad(Math.floor(rnd() * 100))}`;
      const line = '+1 555-0100';
      const dur = `00:${pad(1 + Math.floor(rnd() * 12))}:${pad(Math.floor(rnd() * 60))}`;
      rows.push([`SAMPLE-${id++}`, inbound ? 'Inbound' : 'Outbound',
        inbound ? 'Caller Sample' : 'Call Center', inbound ? caller : line,
        inbound ? 'Call Center' : 'Caller Sample', inbound ? line : caller,
        us(d, h, m, Math.floor(rnd() * 60)), dur, results[Math.floor(rnd() * results.length)]]);
    }
  }
}
const out = path.join(__dirname, '..', 'data', 'sample', 'zoom_call_log.sample.csv');
fs.writeFileSync(out, rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n');
console.log(`wrote ${out} (${rows.length - 1} fake calls)`);
