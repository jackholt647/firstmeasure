import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/* Scheduled work is shown in the company's zone (platform-scheduling/company-time.js). Its Date must answer exactly what
 * the browser's own Date answers on a computer in that zone, so the same checks run twice: on a device in another zone
 * with the company's set, and natively on a device in the company's zone. */
const script = `
const { readFileSync } = await import('node:fs');
globalThis.window = globalThis;
new Function(readFileSync(process.argv[1], 'utf8'))();
const C = globalThis.FirstMateCompanyTime, native = process.argv[2] === 'native';
if (!native && !C.setZoneForTests(process.argv[2])) throw new Error('zone');
const D = native ? Date : C.Date, I = native ? Intl : C.Intl;
const out = [];
const show = (d) => [d.getTime(), d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), d.getTimezoneOffset(), d.toDateString(),
  d.toLocaleString('en-US'), d.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' }), d.toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' }), JSON.stringify(d)].join('|');
let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
for (let i = 0; i < 300; i++) {
  const d = new D(Date.UTC(2024, 0, 1) + rnd(100000000) * 1000 + rnd(1000));
  out.push(show(d));
  const e = new D(d); e.setDate(e.getDate() + rnd(60) - 30); out.push(show(e));
  e.setHours(rnd(24), rnd(60), 0, 0); out.push(show(e));
  e.setMonth(rnd(14)); e.setMinutes(rnd(200)); out.push(show(e));
  out.push(show(new D(2024 + rnd(4), rnd(12), 1 + rnd(31), rnd(24), rnd(60))));
  out.push(show(new D(2024 + rnd(4), rnd(12))));
}
// Around both daylight-saving changes, every quarter hour and by wall clock.
for (const [m, day] of [[2, 8], [10, 1]]) for (let q = 0; q < 110; q++) {
  out.push(show(new D(2026, m, day, 0, q * 15)));
  out.push(show(new D(Date.UTC(2026, m, day, 4) + q * 900000)));
  const d = new D(2026, m, day - 1, 2, q); d.setDate(day); out.push(show(d));
}
for (const t of ['2026-12-17T07:00', '2026-12-17T07:00:30', '2026-12-17', '2026-12-17T12:00:00Z', '2026-12-17T12:00:00.000-05:00']) out.push(show(new D(t)), String(D.parse(t)));
out.push(String(new D('nonsense').getTime()), String(new D(NaN).getHours()), new I.DateTimeFormat('en-US', { dateStyle:'medium', timeStyle:'short' }).format(new Date(1797508800000)));
out.push(I.DateTimeFormat().resolvedOptions().timeZone, String(new I.NumberFormat('en-US').format(1234)), String(new D() instanceof Date));
console.log(out.join('\\n'));`;
const file = fileURLToPath(new URL('../../libraries/platform-scheduling/company-time.js', import.meta.url));
const exec = promisify(execFile);
const node = async (TZ, code, ...args) => (await exec(process.execPath, ['--input-type=module', '-e', code, file, ...args], { env: { ...process.env, TZ }, maxBuffer: 1e8 })).stdout;

for (const [device, zone] of [['America/Los_Angeles', 'America/New_York'], ['Asia/Tokyo', 'America/New_York'], ['UTC', 'Europe/London'], ['America/New_York', 'America/Phoenix']]) {
  test(`on a device in ${device}, a company in ${zone} reads as it does there`, async () => {
    const [ours, theirs] = (await Promise.all([node(device, script, zone), node(zone, script, 'native')])).map((text) => text.split('\n'));
    assert.ok(theirs.length > 2000);
    assert.equal(ours.length, theirs.length);
    for (let i = 0; i < theirs.length; i++) assert.equal(ours[i], theirs[i], `line ${i}`);
  });
}

test('a device already in the company zone uses the plain Date and shows no zone label', async () => {
  const code = `const { readFileSync } = await import('node:fs'); globalThis.window = globalThis; new Function(readFileSync(process.argv[1], 'utf8'))();
    const C = FirstMateCompanyTime; C.setZoneForTests('America/New_York'); console.log(JSON.stringify([C.zone(), C.label(new Date(2026, 0, 5)), new C.Date(2026, 0, 5, 7).toISOString()]));`;
  const [same, other] = (await Promise.all([node('America/New_York', code), node('America/Los_Angeles', code)])).map((text) => JSON.parse(text));
  assert.deepEqual(same, ['America/New_York', '', '2026-01-05T12:00:00.000Z']);
  assert.deepEqual(other, ['America/New_York', 'EST', '2026-01-05T12:00:00.000Z']);
});
