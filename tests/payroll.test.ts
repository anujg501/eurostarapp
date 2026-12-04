import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePayroll, daysOfMonth, diwaliBonus, PayrollEmployee } from '../src/services/payroll';

const emp = (o: Partial<PayrollEmployee> = {}): PayrollEmployee => ({
  id: 'E1', name: 'Test', salary: 10000, dutyIn: '10:00', dutyOut: '19:00', ...o,
});
const isSun = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay() === 0;
// Every working day punched on time, with per-date overrides.
function month(m: string, o: Record<string, string[]> = {}, inT = '10:00', outT = '19:00') {
  const p: Record<string, string[]> = {};
  for (const d of daysOfMonth(m)) if (!isSun(d)) p[d] = [inT, outT];
  return { ...p, ...o };
}

test('December 2026: 31 days, 4 Sundays', () => {
  const r = computePayroll({ month: '2026-12', employee: emp(), punches: month('2026-12') });
  assert.equal(r.daysInMonth, 31);
  assert.equal(r.counts.sundays, 4);
  assert.equal(r.counts.workingDays, 27);
});

test('full attendance pays the full salary', () => {
  const r = computePayroll({ month: '2026-12', employee: emp(), punches: month('2026-12') });
  assert.equal(r.net, 10000);
  assert.equal(r.fullAttendance, true);
  assert.equal(r.counts.paidSundays, 4);
});

test("owner's example: ₹10,000, 30-day month, left at 5 pm → day pays ₹259 (cut ₹74)", () => {
  const r = computePayroll({ month: '2026-11', employee: emp(), punches: month('2026-11', { '2026-11-12': ['10:00', '17:00'] }) });
  const d = r.days.find((x) => x.date === '2026-11-12')!;
  assert.equal(d.kind, 'short');
  assert.equal(d.earlyTreatment, 'charged'); // 2 h early is over 1 h, never free
  assert.equal(Math.round(r.dayRate * d.paidFraction), 259);
  assert.equal(r.net, 10000 - 74);
});

test('first 2 lates up to 1 h are free; the 3rd is charged by minutes', () => {
  const r = computePayroll({
    month: '2026-11', employee: emp(),
    punches: month('2026-11', {
      '2026-11-02': ['10:40', '19:00'], '2026-11-03': ['10:40', '19:00'], '2026-11-04': ['10:40', '19:00'],
    }),
  });
  assert.equal(r.counts.freeLatesUsed, 2);
  assert.equal(r.counts.chargedLates, 1);
  // 40 min of a 9 h day at 333.33/day = 24.69
  assert.equal(r.net, Math.round(10000 - (10000 / 30) * (40 / 540)));
});

test('late and early allowances are separate', () => {
  const r = computePayroll({
    month: '2026-11', employee: emp(),
    punches: month('2026-11', {
      '2026-11-02': ['10:30', '19:00'], '2026-11-03': ['10:30', '19:00'],
      '2026-11-04': ['10:00', '18:30'], '2026-11-05': ['10:00', '18:30'],
    }),
  });
  assert.equal(r.counts.freeLatesUsed, 2);
  assert.equal(r.counts.freeEarliesUsed, 2);
  assert.equal(r.net, 10000);
});

test('up to 15 minutes is ignored and does not use a free allowance', () => {
  const r = computePayroll({ month: '2026-11', employee: emp(), punches: month('2026-11', { '2026-11-02': ['10:15', '18:45'] }) });
  assert.equal(r.counts.freeLatesUsed, 0);
  assert.equal(r.counts.freeEarliesUsed, 0);
  assert.equal(r.net, 10000);
});

test('owner-late day excuses late arrival only', () => {
  const r = computePayroll({
    month: '2026-11', employee: emp(), ownerLateDays: ['2026-11-02'],
    punches: month('2026-11', { '2026-11-02': ['12:00', '19:00'] }),
  });
  assert.equal(r.days.find((d) => d.date === '2026-11-02')!.lateTreatment, 'owner');
  assert.equal(r.net, 10000);
});

test('penalty-exempt staff are not charged for late or early', () => {
  const r = computePayroll({
    month: '2026-11', employee: emp({ penaltyExempt: true }),
    punches: month('2026-11', { '2026-11-02': ['13:00', '16:00'] }),
  });
  assert.equal(r.net, 10000);
});

test('one punch = half day, and breaks full attendance', () => {
  const r = computePayroll({ month: '2026-11', employee: emp(), punches: month('2026-11', { '2026-11-02': ['10:00'] }) });
  assert.equal(r.counts.half, 1);
  assert.equal(r.fullAttendance, false);
  // Nov 2026: 25 working days, 5 Sundays. 24 full (the half day does not
  // count) → 4 blocks → 4 of 5 Sundays; full attendance would have paid all 5.
  assert.equal(r.counts.sundays, 5);
  assert.equal(r.counts.paidSundays, 4);
  assert.equal(r.net, Math.round((10000 / 30) * (24 + 0.5 + 4)));
});

test('no punch = absent; Sundays by blocks of 6', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000 }),
    punches: month('2026-12', { '2026-12-01': [], '2026-12-02': [], '2026-12-03': [], '2026-12-04': [] }),
  });
  // 27 working − 4 absent = 23 → 3 Sundays; ₹1,000/day
  assert.equal(r.counts.absent, 4);
  assert.equal(r.counts.paidSundays, 3);
  assert.equal(r.net, 26000);
});

test('holidays are paid and count towards Sundays', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000 }), holidays: ['2026-12-25'],
    punches: month('2026-12', { '2026-12-01': [], '2026-12-02': [], '2026-12-03': [], '2026-12-25': [] }),
  });
  // 23 present + 1 holiday = 24 → 4 Sundays
  assert.equal(r.counts.paidSundays, 4);
  assert.equal(r.net, 28000);
});

test('bank cap ₹25,000 and Ganesh 75 / Stellar 25 split', () => {
  const r = computePayroll({ month: '2026-12', employee: emp({ salary: 35000 }), punches: month('2026-12') });
  assert.equal(r.net, 35000);
  assert.equal(r.bank, 25000);
  assert.equal(r.ganesh, 18750);
  assert.equal(r.stellar, 6250);
  assert.equal(r.cash, 10000);
});

test('own duty hours are used (10:30–20:00 = 9.5 h)', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000, dutyIn: '10:30', dutyOut: '20:00' }),
    punches: month('2026-12', { '2026-12-01': ['10:30', '18:00'] }, '10:30', '20:00'),
  });
  // 2 h early on a 9.5 h day: cut = 1000 × 2/9.5 = 210.53
  assert.equal(r.net, 31000 - 211);
});

test('Diwali bonus rules', () => {
  assert.equal(diwaliBonus({ isNew: true, monthsSinceJoining: 4, lastSalary: 12000 }), 0);
  assert.equal(diwaliBonus({ isNew: true, monthsSinceJoining: 8, lastSalary: 12000 }), 8000);
  assert.equal(diwaliBonus({ isNew: false, daysWorked: 305, lastSalary: 10000, averageSalary: 9333 }), 10000);
  assert.equal(diwaliBonus({ isNew: false, daysWorked: 250, lastSalary: 10000, averageSalary: 9333 }), 7778);
});

test('working on a Sunday earns a full extra day, whatever the hours', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000 }),
    punches: month('2026-12', { '2026-12-06': ['10:00', '19:00'], '2026-12-13': ['10:00', '12:00'], '2026-12-20': ['11:00'] }),
  });
  // 9 h = +₹1,000; 2 h = +₹1,000; single punch = +₹500
  assert.equal(r.counts.sundaysWorked, 3);
  assert.equal(r.sundayExtra, 2500);
  assert.equal(r.net, 33500);
  assert.equal(r.deduction, 0);
});

test('a full Sunday worked counts towards the 6-day blocks', () => {
  // 7 absences → 20 days present → 3 blocks; working Sun 6 Dec makes 21 → still 3;
  // working two Sundays makes 22 → 3; use 6 absences (21 present) + 3 Sundays = 24 → 4.
  const abs = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07'];
  const p = month('2026-12', Object.fromEntries(abs.map((d) => [d, []])));
  const base = computePayroll({ month: '2026-12', employee: emp({ salary: 31000 }), punches: p });
  assert.equal(base.counts.paidSundays, 3); // 21 present
  const worked = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000 }),
    punches: { ...p, '2026-12-06': ['10:00', '19:00'], '2026-12-13': ['10:00', '19:00'], '2026-12-20': ['10:00', '19:00'] },
  });
  assert.equal(worked.counts.paidSundays, 4); // 21 + 3 Sundays = 24
  assert.equal(worked.sundayExtra, 3000);
  assert.equal(worked.net, 1000 * (21 + 4 + 3));
});

test('working on a holiday earns a full extra day', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000 }), holidays: ['2026-12-25'],
    punches: month('2026-12', { '2026-12-25': ['10:00', '13:00'] }),
  });
  assert.equal(r.counts.holidaysWorked, 1);
  assert.equal(r.sundayExtra, 1000);
  assert.equal(r.net, 32000);
});

test('a mid-month joiner is paid from the joining date only', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000, joinedOn: '2026-12-14' }),
    punches: month('2026-12'),
  });
  // 14–31 Dec: 16 working days present, Sundays 20 & 27 → full attendance → 2 paid
  assert.equal(r.counts.sundays, 2);
  assert.equal(r.counts.paidSundays, 2);
  assert.equal(r.counts.absent, 0);
  assert.equal(r.fullAttendance, true);
  assert.equal(r.net, 18000);
});

test('off-site staff: one punch a day counts as a full day', () => {
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000, singlePunchFullDay: true }),
    punches: month('2026-12', { '2026-12-02': ['12:15'], '2026-12-03': ['09:00'] }),
  });
  assert.equal(r.counts.half, 0);
  assert.equal(r.fullAttendance, true);
  assert.equal(r.net, 31000);
});

test('leaving up to 15 min early is not cut, but the slip lists the days as a reminder', async () => {
  const { buildPayslip } = await import('../src/services/payslip');
  const r = computePayroll({
    month: '2026-12', employee: emp({ salary: 31000, dutyIn: '10:30', dutyOut: '19:30' }),
    punches: month('2026-12', { '2026-12-01': ['10:30', '19:15'], '2026-12-02': ['10:30', '19:20'] }, '10:30', '19:30'),
  });
  assert.equal(r.net, 31000);
  const slip = buildPayslip(r, 'en');
  assert.match(slip, /left a little early/);
  assert.match(slip, /1 Dec 19:15, 2 Dec 19:20/);
});
