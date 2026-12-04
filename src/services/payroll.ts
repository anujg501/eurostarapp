// ---------------------------------------------------------------------------
// HR payroll engine — pure functions, no database. One employee, one month.
//
// Rulebook (agreed with the owner):
//  • Day rate = monthly salary ÷ days in the month.
//  • Each person has their own duty time (e.g. 10:30–20:00 = 9.5 h).
//  • Up to 15 min late / early is ignored (not told to staff).
//  • Late and early are counted SEPARATELY: each month the first 2 lates of
//    up to 1 hour are free, and the first 2 earlies of up to 1 hour are free.
//  • Any other late/early is charged: the day is paid only for the hours
//    actually worked (to the minute) ÷ the person's duty hours.
//  • Owner-late day (an owner messaged): nobody's late arrival is charged
//    (early leaving still is). Free late allowances are not used up.
//  • Penalty-exempt staff (off-site work): no late/early charge at all.
//  • Only one punch that day (forgot IN or OUT): half day — except staff
//    flagged singlePunchFullDay (off-site work), for whom it is a full day.
//  • No punch: absent (unpaid). There is no paid leave.
//  • Holidays are paid and count as days worked for the Sunday rule.
//  • Sundays: 1 paid Sunday per 6 days (full + short days + holidays; half
//    days do not count), capped at the Sundays in the month. Present on every
//    working day with no half day → all Sundays paid.
//  • Working on a Sunday or a holiday earns ONE FULL extra day's pay,
//    whatever the hours, on top of that day's normal pay. Like any day, a
//    single punch (forgot IN or OUT) counts as half: ½ day extra.
//    A full Sunday worked also counts as a day worked for the 6-day blocks
//    (a holiday already counts, so working it does not count twice).
//  • New joiner: days before the joining date are not paid (no Sundays,
//    holidays or absences before joining); full attendance counts from then.
//  • Net is rounded to the rupee. Bank ≤ ₹25,000, the rest cash.
//    Bank split: Stellar = 25% (rounded), Ganesh = the rest.
// ---------------------------------------------------------------------------

export interface PayrollRules {
  graceMin: number; // ignored lateness / earliness
  freeMaxMin: number; // a free instance is at most this long
  freeLatesPerMonth: number;
  freeEarliesPerMonth: number;
  sundayBlockDays: number; // 1 Sunday per this many days
  bankCap: number;
  stellarShare: number; // 0.25 → Ganesh 75 / Stellar 25
  singlePunchWindowMin: number; // punches closer than this = only one punch
}

export const DEFAULT_RULES: PayrollRules = {
  graceMin: 15,
  freeMaxMin: 60,
  freeLatesPerMonth: 2,
  freeEarliesPerMonth: 2,
  sundayBlockDays: 6,
  bankCap: 25000,
  stellarShare: 0.25,
  singlePunchWindowMin: 30,
};

export interface PayrollEmployee {
  id: string;
  name: string;
  salary: number; // monthly, ₹
  dutyIn: string; // "10:30" (24h)
  dutyOut: string; // "20:00" (24h)
  penaltyExempt?: boolean;
  singlePunchFullDay?: boolean; // off-site staff: one punch in a day = full day
  joinedOn?: string | null; // YYYY-MM-DD; days before this are not paid
}

export interface PayrollInput {
  month: string; // "2026-12"
  employee: PayrollEmployee;
  // date "YYYY-MM-DD" → punch times "HH:MM" or "HH:MM:SS" (any order)
  punches: Record<string, string[]>;
  holidays?: string[]; // dates
  ownerLateDays?: string[]; // dates an owner messaged "late today"
  rules?: Partial<PayrollRules>;
}

export type DayKind = 'sunday' | 'holiday' | 'absent' | 'half' | 'full' | 'short' | 'notjoined';

export interface DayLine {
  date: string;
  kind: DayKind;
  in?: string;
  out?: string;
  lateMin?: number;
  earlyMin?: number;
  lateTreatment?: 'none' | 'grace' | 'owner' | 'exempt' | 'free' | 'charged';
  earlyTreatment?: 'none' | 'grace' | 'exempt' | 'free' | 'charged';
  paidFraction: number; // share of a day's pay earned (0..1); Sundays filled in later
  extraFraction?: number; // Sunday work: extra share of a day's pay
  workedMin?: number; // minutes paid for, on a short day
  dutyMin?: number;
}

export interface PayrollResult {
  month: string;
  employeeId: string;
  name: string;
  salary: number;
  daysInMonth: number;
  dayRate: number;
  dutyMin: number;
  days: DayLine[];
  counts: {
    workingDays: number;
    full: number;
    short: number;
    half: number;
    absent: number;
    holidays: number;
    sundays: number;
    paidSundays: number;
    sundaysWorked: number;
    holidaysWorked: number;
    freeLatesUsed: number;
    freeEarliesUsed: number;
    chargedLates: number;
    chargedEarlies: number;
  };
  fullAttendance: boolean;
  paidDays: number; // in day-rate units (incl. Sunday extra)
  sundayExtra: number; // ₹ extra for working on Sundays and holidays (rounded)
  net: number;
  deduction: number; // salary − net, excluding the Sunday extra
  bank: number;
  ganesh: number;
  stellar: number;
  cash: number;
}

const toMin = (t: string): number => {
  const m = /^(\d{1,2})[:.](\d{2})/.exec(t.trim());
  if (!m) throw new Error(`Bad time "${t}"`);
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
};
const fmt = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function daysOfMonth(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
const isSunday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

export function computePayroll(input: PayrollInput): PayrollResult {
  const r = { ...DEFAULT_RULES, ...(input.rules || {}) };
  const e = input.employee;
  const holidays = new Set(input.holidays || []);
  const ownerLate = new Set(input.ownerLateDays || []);
  const dates = daysOfMonth(input.month);
  const dayRate = e.salary / dates.length;
  const dIn = toMin(e.dutyIn);
  const dOut = toMin(e.dutyOut);
  const dutyMin = dOut - dIn;
  if (dutyMin <= 0) throw new Error(`${e.name}: duty out must be after duty in`);

  let freeLates = 0;
  let freeEarlies = 0;
  let chargedLates = 0;
  let chargedEarlies = 0;
  const days: DayLine[] = [];

  const joined = e.joinedOn && /^\d{4}-\d{2}-\d{2}$/.test(e.joinedOn) ? e.joinedOn : null;
  for (const date of dates) {
    if (joined && date < joined) {
      days.push({ date, kind: 'notjoined', paidFraction: 0 });
      continue;
    }
    if (isSunday(date) || holidays.has(date)) {
      const st = (input.punches[date] || []).map(toMin).sort((a, b) => a - b);
      const span = st.length ? st[st.length - 1] - st[0] : 0;
      const line: DayLine = isSunday(date)
        ? { date, kind: 'sunday', paidFraction: 0 }
        : { date, kind: 'holiday', paidFraction: 1 };
      if (st.length) {
        line.in = fmt(st[0]);
        if (span >= r.singlePunchWindowMin) {
          line.out = fmt(st[st.length - 1]);
          line.extraFraction = 1; // full day, whatever the hours
        } else {
          line.extraFraction = e.singlePunchFullDay ? 1 : 0.5; // forgot IN or OUT
        }
      }
      days.push(line);
      continue;
    }
    const times = (input.punches[date] || []).map(toMin).sort((a, b) => a - b);
    if (!times.length) {
      days.push({ date, kind: 'absent', paidFraction: 0 });
      continue;
    }
    const first = times[0];
    const last = times[times.length - 1];
    if (last - first < r.singlePunchWindowMin) {
      // Only one real punch (or a double-tap): forgot IN or OUT.
      // Off-site staff (flagged) often punch once: that counts as a full day.
      if (e.singlePunchFullDay) days.push({ date, kind: 'full', in: fmt(first), paidFraction: 1 });
      else days.push({ date, kind: 'half', in: fmt(first), paidFraction: 0.5 });
      continue;
    }

    const lateMin = Math.max(0, first - dIn);
    const earlyMin = Math.max(0, dOut - last);
    let lateT: DayLine['lateTreatment'] = 'none';
    let earlyT: DayLine['earlyTreatment'] = 'none';
    let chargedMissing = 0;

    if (lateMin > 0) {
      if (lateMin <= r.graceMin) lateT = 'grace';
      else if (e.penaltyExempt) lateT = 'exempt';
      else if (ownerLate.has(date)) lateT = 'owner';
      else if (lateMin <= r.freeMaxMin && freeLates < r.freeLatesPerMonth) {
        lateT = 'free';
        freeLates++;
      } else {
        lateT = 'charged';
        chargedLates++;
        chargedMissing += lateMin;
      }
    }
    if (earlyMin > 0) {
      if (earlyMin <= r.graceMin) earlyT = 'grace';
      else if (e.penaltyExempt) earlyT = 'exempt';
      else if (earlyMin <= r.freeMaxMin && freeEarlies < r.freeEarliesPerMonth) {
        earlyT = 'free';
        freeEarlies++;
      } else {
        earlyT = 'charged';
        chargedEarlies++;
        chargedMissing += earlyMin;
      }
    }

    const workedMin = Math.max(0, dutyMin - chargedMissing);
    days.push({
      date,
      kind: chargedMissing > 0 ? 'short' : 'full',
      in: fmt(first),
      out: fmt(last),
      lateMin,
      earlyMin,
      lateTreatment: lateT,
      earlyTreatment: earlyT,
      paidFraction: workedMin / dutyMin,
      ...(chargedMissing > 0 ? { workedMin, dutyMin } : {}),
    });
  }

  const count = (k: DayKind) => days.filter((d) => d.kind === k).length;
  const full = count('full');
  const short = count('short');
  const half = count('half');
  const absent = count('absent');
  const hol = count('holiday');
  const sundays = count('sunday');
  const workingDays = dates.length - sundays - hol - count('notjoined');
  const fullAttendance = absent === 0 && half === 0;
  const fullSundaysWorked = days.filter((d) => d.kind === 'sunday' && d.extraFraction === 1).length;
  const blocks = Math.floor((full + short + hol + fullSundaysWorked) / r.sundayBlockDays);
  const paidSundays = fullAttendance ? sundays : Math.min(sundays, blocks);

  let left = paidSundays;
  for (const d of days) {
    if (d.kind === 'sunday' && left > 0) {
      d.paidFraction = 1;
      left--;
    }
  }

  const sundaysWorked = days.filter((d) => d.kind === 'sunday' && (d.extraFraction ?? 0) > 0).length;
  const holidaysWorked = days.filter((d) => d.kind === 'holiday' && (d.extraFraction ?? 0) > 0).length;
  const sundayExtraDays = days.reduce((s, d) => s + (d.extraFraction ?? 0), 0);
  const paidDays = days.reduce((s, d) => s + d.paidFraction, 0) + sundayExtraDays;
  const net = Math.round(dayRate * paidDays);
  const bank = Math.min(net, r.bankCap);
  const stellar = Math.round(bank * r.stellarShare);

  return {
    month: input.month,
    employeeId: e.id,
    name: e.name,
    salary: e.salary,
    daysInMonth: dates.length,
    dayRate,
    dutyMin,
    days,
    counts: {
      workingDays,
      full,
      short,
      half,
      absent,
      holidays: hol,
      sundays,
      paidSundays,
      sundaysWorked,
      holidaysWorked,
      freeLatesUsed: freeLates,
      freeEarliesUsed: freeEarlies,
      chargedLates,
      chargedEarlies,
    },
    fullAttendance,
    paidDays,
    sundayExtra: Math.round(dayRate * sundayExtraDays),
    net,
    deduction: Math.max(0, e.salary - (net - Math.round(dayRate * sundayExtraDays))),
    bank,
    ganesh: bank - stellar,
    stellar,
    cash: net - bank,
  };
}

// ---------------------------------------------------------------------------
// Diwali bonus (all current staff are "old", i.e. employed > 1 year).
//  • New (joined after last Diwali): < 6 months → 0; else last salary × months/12.
//  • Old: ≥ 300 days worked → last drawn salary;
//         else average salary × (days worked ÷ 25, whole months) / 12.
// ---------------------------------------------------------------------------
export function diwaliBonus(p: {
  isNew: boolean;
  monthsSinceJoining?: number; // whole months, new staff
  daysWorked?: number; // old staff, in the Diwali-to-Diwali year
  lastSalary: number;
  averageSalary?: number; // old staff
}): number {
  if (p.isNew) {
    const m = Math.floor(p.monthsSinceJoining ?? 0);
    return m < 6 ? 0 : Math.round((p.lastSalary * Math.min(m, 12)) / 12);
  }
  const days = p.daysWorked ?? 0;
  if (days >= 300) return Math.round(p.lastSalary);
  const months = Math.floor(days / 25);
  return Math.round(((p.averageSalary ?? p.lastSalary) * months) / 12);
}
