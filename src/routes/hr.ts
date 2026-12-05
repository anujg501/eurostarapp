import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, ok, fail } from '../util/http';
import { authenticate, requireRole, AuthedRequest } from '../auth/middleware';
import { computePayroll, daysOfMonth, PayrollResult } from '../services/payroll';
import { buildIciciFile } from '../services/iciciBulk';
import { buildPayslip, Lang } from '../services/payslip';
import { queueSlips } from './whatsapp';

// ---------------------------------------------------------------------------
// HR: staff, holidays, owner-late days, attendance, monthly payroll.
// Salaries and bank details → owner (admin role) only.
// ---------------------------------------------------------------------------
export const hrRouter = Router();
hrRouter.use(authenticate, requireRole('admin'));

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const TIME = /^\d{1,2}:\d{2}$/;
const SETTINGS_KEY = 'hr.settings';

interface HrSettings {
  ganeshAccount: string; // 12-digit ICICI current account
  stellarAccount: string;
  contact: string; // number staff call with questions
}
const DEFAULT_SETTINGS: HrSettings = { ganeshAccount: '', stellarAccount: '', contact: '' };

async function getSettings(): Promise<HrSettings> {
  const row = await prisma.setting.findUnique({ where: { key: SETTINGS_KEY } });
  try {
    return { ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

hrRouter.get('/settings', asyncHandler(async (_req, res) => ok(res, await getSettings())));
hrRouter.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const s = z
      .object({
        ganeshAccount: z.string().regex(/^(\d{12})?$/, 'Must be 12 digits').optional(),
        stellarAccount: z.string().regex(/^(\d{12})?$/, 'Must be 12 digits').optional(),
        contact: z.string().max(40).optional(),
      })
      .safeParse(req.body);
    if (!s.success) return fail(res, 400, s.error.issues[0].message);
    const next = { ...(await getSettings()), ...s.data };
    await prisma.setting.upsert({
      where: { key: SETTINGS_KEY },
      create: { key: SETTINGS_KEY, value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    });
    return ok(res, next);
  })
);

// --- Staff ------------------------------------------------------------------
const employeeSchema = z.object({
  code: z.string().min(1).max(20),
  name: z.string().min(1).max(80),
  salary: z.number().int().min(0).max(10_000_000),
  dutyIn: z.string().regex(TIME),
  dutyOut: z.string().regex(TIME),
  penaltyExempt: z.boolean().optional(),
  singlePunchOk: z.boolean().optional(),
  alias: z.string().max(60).nullable().optional(),
  active: z.boolean().optional(),
  machinePin: z.string().max(32).nullable().optional(),
  mobile: z.string().max(20).nullable().optional(),
  language: z.enum(['en', 'hi', 'mr']).optional(),
  joinedOn: z.string().regex(DATE).nullable().optional(),
  bankHolder: z.string().max(80).nullable().optional(),
  bankAccount: z.string().regex(/^[A-Za-z0-9]{6,34}$/, 'Account number looks wrong').nullable().optional(),
  ifsc: z
    .string()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC must be 11 characters, 5th is 0')
    .nullable()
    .optional(),
  payLabel: z.string().max(12).optional(),
  notes: z.string().max(300).nullable().optional(),
});

hrRouter.get(
  '/employees',
  asyncHandler(async (_req, res) => ok(res, await prisma.hrEmployee.findMany({ orderBy: { code: 'asc' } })))
);

hrRouter.post(
  '/employees',
  asyncHandler(async (req, res) => {
    const p = employeeSchema.safeParse(req.body);
    if (!p.success) return fail(res, 400, `${p.error.issues[0].path.join('.')}: ${p.error.issues[0].message}`);
    return ok(res, await prisma.hrEmployee.create({ data: p.data }), 201);
  })
);

hrRouter.put(
  '/employees/:id',
  asyncHandler(async (req, res) => {
    const p = employeeSchema.partial().safeParse(req.body);
    if (!p.success) return fail(res, 400, `${p.error.issues[0].path.join('.')}: ${p.error.issues[0].message}`);
    const e = await prisma.hrEmployee.update({ where: { id: req.params.id }, data: p.data }).catch(() => null);
    return e ? ok(res, e) : fail(res, 404, 'Employee not found');
  })
);

// Bulk import (upsert by code). Used once to load the staff master.
hrRouter.post(
  '/employees/import',
  asyncHandler(async (req, res) => {
    const p = z.array(employeeSchema).max(500).safeParse(req.body?.employees);
    if (!p.success) {
      const i = p.error.issues[0];
      return fail(res, 400, `Row ${Number(i.path[0]) + 1} ${i.path.slice(1).join('.')}: ${i.message}`);
    }
    let created = 0;
    let updated = 0;
    for (const e of p.data) {
      const ex = await prisma.hrEmployee.findUnique({ where: { code: e.code } });
      if (ex) {
        await prisma.hrEmployee.update({ where: { code: e.code }, data: e });
        updated++;
      } else {
        await prisma.hrEmployee.create({ data: e });
        created++;
      }
    }
    return ok(res, { created, updated });
  })
);

// --- Holidays & owner-late days --------------------------------------------
hrRouter.get('/holidays', asyncHandler(async (_req, res) => ok(res, await prisma.hrHoliday.findMany({ orderBy: { date: 'asc' } }))));
hrRouter.post(
  '/holidays',
  asyncHandler(async (req, res) => {
    const p = z.object({ date: z.string().regex(DATE), name: z.string().min(1).max(60) }).safeParse(req.body);
    if (!p.success) return fail(res, 400, 'Give a date (YYYY-MM-DD) and a name');
    return ok(res, await prisma.hrHoliday.upsert({ where: { date: p.data.date }, create: p.data, update: { name: p.data.name } }));
  })
);
hrRouter.delete(
  '/holidays/:date',
  asyncHandler(async (req, res) => {
    await prisma.hrHoliday.delete({ where: { date: req.params.date } }).catch(() => null);
    return ok(res, { ok: true });
  })
);

hrRouter.get('/owner-late', asyncHandler(async (_req, res) => ok(res, await prisma.hrOwnerLateDay.findMany({ orderBy: { date: 'asc' } }))));
hrRouter.post(
  '/owner-late',
  asyncHandler(async (req, res) => {
    const p = z.object({ date: z.string().regex(DATE), owner: z.string().max(40).optional() }).safeParse(req.body);
    if (!p.success) return fail(res, 400, 'Give a date (YYYY-MM-DD)');
    return ok(
      res,
      await prisma.hrOwnerLateDay.upsert({ where: { date: p.data.date }, create: p.data, update: { owner: p.data.owner } })
    );
  })
);
hrRouter.delete(
  '/owner-late/:date',
  asyncHandler(async (req, res) => {
    await prisma.hrOwnerLateDay.delete({ where: { date: req.params.date } }).catch(() => null);
    return ok(res, { ok: true });
  })
);

// --- Attendance ---------------------------------------------------------------
type Cell = { times: string[]; source: 'machine' | 'manual'; note?: string | null };

// Machine punches (by eSSL User ID) merged with manual entries (which win).
async function attendanceFor(month: string) {
  const dates = daysOfMonth(month);
  const [emps, manual, punches] = await Promise.all([
    prisma.hrEmployee.findMany({ where: { active: true }, orderBy: { code: 'asc' } }),
    prisma.hrManualPunch.findMany({ where: { date: { gte: dates[0], lte: dates[dates.length - 1] } } }),
    prisma.bioPunch.findMany({ where: { date: { gte: dates[0], lte: dates[dates.length - 1] } }, orderBy: { ts: 'asc' } }),
  ]);
  const byPin = new Map<string, Map<string, string[]>>();
  for (const p of punches) {
    const m = byPin.get(p.pin) ?? new Map<string, string[]>();
    const list = m.get(p.date) ?? [];
    list.push(p.ts.slice(11, 16));
    m.set(p.date, list);
    byPin.set(p.pin, m);
  }
  const cells: Record<string, Record<string, Cell>> = {};
  for (const e of emps) {
    const c: Record<string, Cell> = {};
    const machine = e.machinePin ? byPin.get(e.machinePin) : undefined;
    if (machine) for (const [d, t] of machine) c[d] = { times: t, source: 'machine' };
    cells[e.id] = c;
  }
  for (const m of manual) {
    if (!cells[m.employeeId]) continue;
    let times: string[] = [];
    try {
      times = JSON.parse(m.times);
    } catch {
      /* treat as absent */
    }
    cells[m.employeeId][m.date] = { times, source: 'manual', note: m.note };
  }
  return { employees: emps, dates, cells };
}

hrRouter.get(
  '/attendance',
  asyncHandler(async (req, res) => {
    const month = String(req.query.month || '');
    if (!MONTH.test(month)) return fail(res, 400, 'month must be YYYY-MM');
    const a = await attendanceFor(month);
    return ok(res, {
      dates: a.dates,
      employees: a.employees.map((e) => ({ id: e.id, code: e.code, name: e.name, dutyIn: e.dutyIn, dutyOut: e.dutyOut })),
      cells: a.cells,
    });
  })
);

// Set one day by hand. times: ["10:32","19:05"]; [] = absent; null = remove
// the manual entry (fall back to the machine).
hrRouter.put(
  '/attendance',
  asyncHandler(async (req, res) => {
    const p = z
      .object({
        employeeId: z.string(),
        date: z.string().regex(DATE),
        times: z.array(z.string().regex(TIME)).max(10).nullable(),
        note: z.string().max(120).optional(),
      })
      .safeParse(req.body);
    if (!p.success) return fail(res, 400, 'Invalid attendance entry');
    const { employeeId, date, times, note } = p.data;
    if (await isLocked(date.slice(0, 7))) return fail(res, 409, 'That month is locked (already paid)');
    if (times === null) {
      await prisma.hrManualPunch.deleteMany({ where: { employeeId, date } });
      return ok(res, { ok: true });
    }
    await prisma.hrManualPunch.upsert({
      where: { employeeId_date: { employeeId, date } },
      create: { employeeId, date, times: JSON.stringify(times), note },
      update: { times: JSON.stringify(times), note },
    });
    return ok(res, { ok: true });
  })
);

// Bulk upload: rows of { code, date, in, out } (in/out blank = absent).
hrRouter.post(
  '/attendance/import',
  asyncHandler(async (req, res) => {
    const p = z
      .array(
        z.object({
          code: z.string(),
          date: z.string().regex(DATE),
          in: z.string().regex(TIME).or(z.literal('')).optional(),
          out: z.string().regex(TIME).or(z.literal('')).optional(),
        })
      )
      .max(10000)
      .safeParse(req.body?.rows);
    if (!p.success) {
      const i = p.error.issues[0];
      return fail(res, 400, `Row ${Number(i.path[0]) + 1}: ${i.path.slice(1).join('.')} is not valid`);
    }
    const emps = new Map((await prisma.hrEmployee.findMany()).map((e) => [e.code.toUpperCase(), e.id]));
    const unknown = new Set<string>();
    let saved = 0;
    for (const r of p.data) {
      const id = emps.get(r.code.toUpperCase());
      if (!id) {
        unknown.add(r.code);
        continue;
      }
      if (await isLocked(r.date.slice(0, 7))) return fail(res, 409, `${r.date.slice(0, 7)} is locked (already paid)`);
      const times = [r.in, r.out].filter((t): t is string => !!t);
      await prisma.hrManualPunch.upsert({
        where: { employeeId_date: { employeeId: id, date: r.date } },
        create: { employeeId: id, date: r.date, times: JSON.stringify(times), note: 'upload' },
        update: { times: JSON.stringify(times), note: 'upload' },
      });
      saved++;
    }
    return ok(res, { saved, unknownCodes: [...unknown] });
  })
);

// --- Payroll -----------------------------------------------------------------
async function isLocked(month: string) {
  const r = await prisma.hrPayrollRun.findUnique({ where: { month } });
  return r?.status === 'locked';
}

interface RunLine extends PayrollResult {
  code: string;
  mobile: string | null;
  language: string;
  payLabel: string;
  bankHolder: string | null;
  bankAccount: string | null;
  ifsc: string | null;
  missingBank: boolean;
}
interface RunResult {
  month: string;
  computedAt: string;
  lines: RunLine[];
  totals: { salary: number; net: number; bank: number; ganesh: number; stellar: number; cash: number; sundayExtra: number };
  warnings: string[];
}

async function calculate(month: string): Promise<RunResult> {
  const a = await attendanceFor(month);
  const dates = a.dates;
  const [hol, late] = await Promise.all([
    prisma.hrHoliday.findMany({ where: { date: { gte: dates[0], lte: dates[dates.length - 1] } } }),
    prisma.hrOwnerLateDay.findMany({ where: { date: { gte: dates[0], lte: dates[dates.length - 1] } } }),
  ]);
  const warnings: string[] = [];
  const lines: RunLine[] = [];
  for (const e of a.employees) {
    const punches: Record<string, string[]> = {};
    for (const [d, c] of Object.entries(a.cells[e.id] || {})) punches[d] = c.times;
    if (!Object.keys(punches).length) warnings.push(`${e.name}: no attendance at all this month`);
    const r = computePayroll({
      month,
      employee: { id: e.id, name: e.name, salary: e.salary, dutyIn: e.dutyIn, dutyOut: e.dutyOut, penaltyExempt: e.penaltyExempt, singlePunchFullDay: e.singlePunchOk, joinedOn: e.joinedOn },
      punches,
      holidays: hol.map((h) => h.date),
      ownerLateDays: late.map((l) => l.date),
    });
    const missingBank = r.bank > 0 && !(e.bankAccount && e.ifsc);
    if (missingBank) {
      // No account on file: the whole amount is paid in cash this month.
      warnings.push(`${e.name}: no bank details, so the full ₹${r.net.toLocaleString('en-IN')} is on the cash sheet`);
      r.cash = r.net;
      r.bank = r.ganesh = r.stellar = 0;
    }
    lines.push({
      ...r,
      code: e.code,
      mobile: e.mobile,
      language: e.language,
      payLabel: e.payLabel,
      bankHolder: e.bankHolder,
      bankAccount: e.bankAccount,
      ifsc: e.ifsc,
      missingBank,
    });
  }
  const sum = (k: keyof PayrollResult) => lines.reduce((s, l) => s + (l[k] as number), 0);
  return {
    month,
    computedAt: new Date().toISOString(),
    lines,
    totals: {
      salary: sum('salary'),
      net: sum('net'),
      bank: sum('bank'),
      ganesh: sum('ganesh'),
      stellar: sum('stellar'),
      cash: sum('cash'),
      sundayExtra: sum('sundayExtra'),
    },
    warnings,
  };
}

async function loadRun(month: string) {
  const r = await prisma.hrPayrollRun.findUnique({ where: { month } });
  return r ? { status: r.status, lockedAt: r.lockedAt, lockedBy: r.lockedBy, ...(JSON.parse(r.result) as RunResult) } : null;
}

hrRouter.get(
  '/payroll/:month',
  asyncHandler(async (req, res) => {
    if (!MONTH.test(req.params.month)) return fail(res, 400, 'month must be YYYY-MM');
    return ok(res, await loadRun(req.params.month));
  })
);

// (Re)calculate and save as a draft. A locked month is never recalculated.
hrRouter.post(
  '/payroll/:month/calculate',
  asyncHandler(async (req, res) => {
    const month = req.params.month;
    if (!MONTH.test(month)) return fail(res, 400, 'month must be YYYY-MM');
    if (await isLocked(month)) return fail(res, 409, 'This month is locked (already paid)');
    const result = await calculate(month);
    await prisma.hrPayrollRun.upsert({
      where: { month },
      create: { month, result: JSON.stringify(result) },
      update: { result: JSON.stringify(result), status: 'draft' },
    });
    return ok(res, await loadRun(month));
  })
);

hrRouter.post(
  '/payroll/:month/lock',
  asyncHandler(async (req: AuthedRequest, res) => {
    const month = req.params.month;
    const run = await prisma.hrPayrollRun.findUnique({ where: { month } });
    if (!run) return fail(res, 404, 'Calculate the payroll first');
    if (run.status === 'locked') return fail(res, 409, 'Already locked');
    await prisma.hrPayrollRun.update({
      where: { month },
      data: { status: 'locked', lockedAt: new Date(), lockedBy: req.user?.sub ?? null },
    });
    return ok(res, await loadRun(month));
  })
);

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// ICICI upload file for one company: ?date=YYYY-MM-DD (payment date)
hrRouter.get(
  '/payroll/:month/bank/:company',
  asyncHandler(async (req, res) => {
    const { month, company } = req.params;
    if (company !== 'ganesh' && company !== 'stellar') return fail(res, 400, 'company must be ganesh or stellar');
    const run = await loadRun(month);
    if (!run) return fail(res, 404, 'Calculate the payroll first');
    const s = await getSettings();
    const debit = company === 'ganesh' ? s.ganeshAccount : s.stellarAccount;
    if (!debit) return fail(res, 400, `Set the ${company === 'ganesh' ? 'Ganesh' : 'Stellar'} ICICI account in HR settings first`);
    const dateStr = String(req.query.date || '');
    const date = DATE.test(dateStr) ? new Date(`${dateStr}T00:00:00`) : new Date();
    const tag = `${MON[Number(month.slice(5, 7)) - 1]}${month.slice(2, 4)}`; // DEC26
    const payments = run.lines
      .filter((l) => !l.missingBank)
      .map((l) => ({
        beneficiaryName: l.bankHolder || l.name,
        beneficiaryAccount: l.bankAccount || '',
        ifsc: l.ifsc || '',
        amount: company === 'ganesh' ? l.ganesh : l.stellar,
        remark: `${l.payLabel} ${l.name.split(' ')[0]} ${tag}`,
        beneRemark: `SALARY ${tag}`,
      }));
    const f = buildIciciFile({ debitAccount: debit, date, fileRef: `${company === 'ganesh' ? 'G' : 'S'}${tag}`, payments });
    if (f.errors.length) return fail(res, 400, 'The bank file has problems', f.errors);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ICICI_${company.toUpperCase()}_${tag}.txt"`);
    return res.send(f.text);
  })
);

// Cash sheet (CSV opens in Excel), with a signature column.
hrRouter.get(
  '/payroll/:month/cash',
  asyncHandler(async (req, res) => {
    const run = await loadRun(req.params.month);
    if (!run) return fail(res, 404, 'Calculate the payroll first');
    const q = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
    const rows = [['Code', 'Name', 'Total salary', 'Paid by bank', 'CASH', 'Signature'].map(q).join(',')];
    let total = 0;
    for (const l of run.lines) {
      if (l.cash <= 0) continue;
      total += l.cash;
      rows.push([l.code, l.name, l.net, l.bank, l.cash, ''].map((v) => q(String(v))).join(','));
    }
    rows.push(['', 'TOTAL CASH', '', '', String(total), ''].map(q).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="CASH_${req.params.month}.csv"`);
    return res.send('﻿' + rows.join('\r\n') + '\r\n');
  })
);

// Salary explanations for every staff member, in their own language.
hrRouter.get(
  '/payroll/:month/slips',
  asyncHandler(async (req, res) => {
    const run = await loadRun(req.params.month);
    if (!run) return fail(res, 404, 'Calculate the payroll first');
    const s = await getSettings();
    const force = ['en', 'hi', 'mr'].includes(String(req.query.lang)) ? (String(req.query.lang) as Lang) : null;
    return ok(
      res,
      run.lines.map((l) => {
        const lang = force ?? ((['en', 'hi', 'mr'].includes(l.language) ? l.language : 'en') as Lang);
        return { code: l.code, name: l.name, mobile: l.mobile, lang, text: buildPayslip(l, lang, s.contact) };
      })
    );
  })
);

// Send the month's slips on WhatsApp. Only after the month is approved & locked.
hrRouter.post(
  '/payroll/:month/send-slips',
  asyncHandler(async (req, res) => {
    const run = await loadRun(req.params.month);
    if (!run) return fail(res, 404, 'Calculate the payroll first');
    // Slips go out while the month is still a draft: staff can raise problems,
    // the owner corrects and recalculates, then locks and pays.
    const s = await getSettings();
    const emps = new Map((await prisma.hrEmployee.findMany()).map((e) => [e.code, e]));
    const slips = run.lines
      .filter((l) => emps.has(l.code))
      .map((l) => {
        const lang = (['en', 'hi', 'mr'].includes(emps.get(l.code)!.language) ? emps.get(l.code)!.language : 'en') as Lang;
        return { employeeId: emps.get(l.code)!.id, text: buildPayslip(l, lang, s.contact) };
      });
    try {
      return ok(res, await queueSlips(req.params.month, slips));
    } catch (e) {
      return fail(res, 400, (e as Error).message);
    }
  })
);
