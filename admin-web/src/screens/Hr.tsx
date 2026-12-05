import { Fragment, useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { api, getToken } from '../lib/api';

// ---------------------------------------------------------------------------
// HR & Payroll (owner only). Staff · Attendance · Holidays · Payroll · Settings
// ---------------------------------------------------------------------------

interface Employee {
  id: string;
  code: string;
  name: string;
  salary: number;
  dutyIn: string;
  dutyOut: string;
  penaltyExempt: boolean;
  singlePunchOk: boolean;
  alias: string | null;
  active: boolean;
  machinePin: string | null;
  mobile: string | null;
  language: 'en' | 'hi' | 'mr';
  joinedOn: string | null;
  bankHolder: string | null;
  bankAccount: string | null;
  ifsc: string | null;
  payLabel: string;
  notes: string | null;
}
interface Cell {
  times: string[];
  source: 'machine' | 'manual';
  note?: string | null;
}
interface AttendanceMonth {
  dates: string[];
  employees: { id: string; code: string; name: string; dutyIn: string; dutyOut: string }[];
  cells: Record<string, Record<string, Cell>>;
}
interface RunLine {
  code: string;
  name: string;
  salary: number;
  net: number;
  bank: number;
  ganesh: number;
  stellar: number;
  cash: number;
  sundayExtra: number;
  deduction: number;
  missingBank: boolean;
  counts: Record<string, number>;
}
interface Run {
  month: string;
  status: 'draft' | 'locked';
  computedAt: string;
  lockedAt: string | null;
  lines: RunLine[];
  totals: Record<string, number>;
  warnings: string[];
}
interface Slip {
  code: string;
  name: string;
  mobile: string | null;
  lang: string;
  text: string;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

// Downloads need the auth header, so fetch → blob → save.
async function download(path: string, fallbackName: string) {
  const resp = await fetch(path, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!resp.ok) {
    let msg = `Download failed (${resp.status})`;
    try {
      const j = await resp.json();
      msg = j.error + (Array.isArray(j.details) ? `:\n• ${j.details.join('\n• ')}` : '');
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  const cd = resp.headers.get('content-disposition') || '';
  const name = /filename="([^"]+)"/.exec(cd)?.[1] || fallbackName;
  const url = URL.createObjectURL(await resp.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Minimal CSV reader (quoted fields, commas, CRLF). First row = headers.
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        f += '"';
        i++;
      } else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(f);
      f = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(f);
      rows.push(row);
      row = [];
      f = '';
    } else f += c;
  }
  if (f || row.length) {
    row.push(f);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  if (!head) return [];
  const keys = head.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

const readFile = (file: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error('Could not read the file'));
    r.readAsText(file);
  });

type Tab = 'payroll' | 'attendance' | 'staff' | 'kyc' | 'holidays' | 'whatsapp' | 'settings';

export function Hr() {
  const [tab, setTab] = useState<Tab>('payroll');
  const [month, setMonth] = useState(thisMonth());
  return (
    <div className="ad-body">
      <div className="ad-pagehead ad-head-row">
        <div>
          <h2>HR &amp; Payroll</h2>
          <p className="ad-muted">Staff, attendance and monthly salary. Visible to owners only.</p>
        </div>
        <label className="ad-label" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          Month
          <input className="ad-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {(
          [
            ['payroll', 'Payroll'],
            ['attendance', 'Attendance'],
            ['staff', 'Staff'],
            ['kyc', 'KYC'],
            ['holidays', 'Holidays & owner-late'],
            ['whatsapp', 'WhatsApp'],
            ['settings', 'Settings'],
          ] as [Tab, string][]
        ).map(([id, l]) => (
          <button key={id} className={`ad-btn ${tab === id ? 'ad-btn-pri' : 'ad-btn-ghost'}`} onClick={() => setTab(id)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'payroll' && <Payroll month={month} />}
      {tab === 'attendance' && <Attendance month={month} />}
      {tab === 'staff' && <Staff />}
      {tab === 'kyc' && <Kyc />}
      {tab === 'holidays' && <Holidays />}
      {tab === 'whatsapp' && <WhatsApp />}
      {tab === 'settings' && <HrSettings />}
    </div>
  );
}

// --- Payroll -------------------------------------------------------------------
function Payroll({ month }: { month: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [payDate, setPayDate] = useState(() => new Date(Date.now() + 864e5).toISOString().slice(0, 10));
  const [slips, setSlips] = useState<Slip[] | null>(null);

  const load = async () => {
    setErr('');
    setSlips(null);
    try {
      setRun(await api.get<Run | null>(`/hr/payroll/${month}`));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, [month]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const locked = run?.status === 'locked';
  return (
    <div>
      {err && <div className="ad-error" style={{ whiteSpace: 'pre-wrap' }}>{err}</div>}
      <div className="ad-card ad-card-pad" style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            className="ad-btn ad-btn-acc"
            disabled={busy || locked}
            onClick={() => act(async () => setRun(await api.post<Run>(`/hr/payroll/${month}/calculate`)))}
          >
            {run ? '↻ Recalculate' : 'Calculate salary'} for {month}
          </button>
          {run && (
            <span className="ad-pill">
              {locked ? `🔒 Locked ${run.lockedAt ? new Date(run.lockedAt).toLocaleDateString('en-IN') : ''}` : 'Draft: check, then lock'}
            </span>
          )}
          {run && !locked && (
            <button
              className="ad-btn ad-btn-ghost"
              disabled={busy}
              onClick={() =>
                confirm(`Lock ${month}? After locking, attendance and salary for this month can no longer change.`) &&
                act(async () => setRun(await api.post<Run>(`/hr/payroll/${month}/lock`)))
              }
            >
              🔒 Approve &amp; lock
            </button>
          )}
        </div>
        {!run && <p className="ad-hint">No payroll calculated for this month yet.</p>}
      </div>

      {run && (
        <>
          <div className="ad-card ad-card-pad" style={{ marginBottom: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
              {(
                [
                  ['Total salary', run.totals.net],
                  ['Ganesh (bank)', run.totals.ganesh],
                  ['Stellar (bank)', run.totals.stellar],
                  ['Cash', run.totals.cash],
                ] as [string, number][]
              ).map(([l, v]) => (
                <div key={l}>
                  <div className="ad-muted" style={{ fontSize: 12 }}>{l}</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{inr(v)}</div>
                </div>
              ))}
            </div>
            {run.warnings.length > 0 && (
              <div className="ad-error" style={{ marginTop: 12 }}>
                <b>Check before paying:</b>
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {run.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 14 }}>
              <label className="ad-label" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                Payment date
                <input className="ad-input" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
              </label>
              <button className="ad-btn" disabled={busy} onClick={() => act(() => download(`/hr/payroll/${month}/bank/ganesh?date=${payDate}`, 'ganesh.txt'))}>
                ⬇ ICICI file: Ganesh
              </button>
              <button className="ad-btn" disabled={busy} onClick={() => act(() => download(`/hr/payroll/${month}/bank/stellar?date=${payDate}`, 'stellar.txt'))}>
                ⬇ ICICI file: Stellar
              </button>
              <button className="ad-btn" disabled={busy} onClick={() => act(() => download(`/hr/payroll/${month}/cash`, 'cash.csv'))}>
                ⬇ Cash sheet
              </button>
              <button className="ad-btn ad-btn-ghost" disabled={busy} onClick={() => act(async () => setSlips(await api.get<Slip[]>(`/hr/payroll/${month}/slips`)))}>
                Salary slips
              </button>
              {(
                <button
                  className="ad-btn ad-btn-acc"
                  disabled={busy}
                  onClick={() =>
                    confirm(
                      locked
                        ? `Send ${month} salary slips to all staff on WhatsApp?`
                        : `Send ${month} salary slips to all staff on WhatsApp now?\n\nThe month stays open: if someone reports a mistake, correct the attendance, Recalculate (and send again), then Approve & lock and pay.`
                    ) &&
                    act(async () => {
                      const r = await api.post<{ name: string; ok: boolean; error?: string }[]>(`/hr/payroll/${month}/send-slips`);
                      const bad = r.filter((x) => !x.ok);
                      alert(`Sent to ${r.length - bad.length} staff.${bad.length ? `\nNot sent:\n${bad.map((b) => `• ${b.name}: ${b.error}`).join('\n')}` : ''}\n\nEach person gets a short message; their full slip is sent when they reply.`);
                    })
                  }
                >
                  📲 Send slips on WhatsApp
                </button>
              )}
            </div>
          </div>

          <div className="ad-card" style={{ overflowX: 'auto', marginBottom: 14 }}>
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Salary</th>
                  <th>Present</th>
                  <th>Absent</th>
                  <th>Half</th>
                  <th>Sundays</th>
                  <th>Late/early cut</th>
                  <th>Extra</th>
                  <th>Net</th>
                  <th>Ganesh</th>
                  <th>Stellar</th>
                  <th>Cash</th>
                </tr>
              </thead>
              <tbody>
                {run.lines.map((l) => (
                  <tr key={l.code}>
                    <td>{l.code}</td>
                    <td>
                      {l.name}
                      {l.missingBank && <span className="ad-tag" style={{ marginLeft: 6 }}>no bank</span>}
                    </td>
                    <td>{inr(l.salary)}</td>
                    <td>{l.counts.full + l.counts.short}</td>
                    <td>{l.counts.absent || ''}</td>
                    <td>{l.counts.half || ''}</td>
                    <td>
                      {l.counts.paidSundays}/{l.counts.sundays}
                    </td>
                    <td>{l.counts.chargedLates + l.counts.chargedEarlies || ''}</td>
                    <td>{l.sundayExtra ? inr(l.sundayExtra) : ''}</td>
                    <td><b>{inr(l.net)}</b></td>
                    <td>{inr(l.ganesh)}</td>
                    <td>{inr(l.stellar)}</td>
                    <td>{l.cash ? inr(l.cash) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {slips && (
        <div className="ad-card ad-card-pad">
          <div className="ad-sechead-h" style={{ marginBottom: 8 }}>Salary slips ({slips.length})</div>
          <p className="ad-hint">Each in the staff member's own language. Use “Copy” to paste into WhatsApp.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(300px,1fr))', gap: 12 }}>
            {slips.map((s) => (
              <div key={s.code} className="ad-card ad-card-pad">
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <b>{s.name}</b>
                  <button className="ad-btn ad-btn-ghost ad-btn-sm" onClick={() => void navigator.clipboard?.writeText(s.text)}>
                    Copy
                  </button>
                </div>
                <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, margin: 0 }}>{s.text}</pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// --- Attendance ------------------------------------------------------------------
function Attendance({ month }: { month: string }) {
  const [data, setData] = useState<AttendanceMonth | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const load = async () => {
    setErr('');
    try {
      setData(await api.get<AttendanceMonth>(`/hr/attendance?month=${month}`));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, [month]);

  const edit = async (empId: string, name: string, date: string, cell?: Cell) => {
    const cur = cell ? cell.times.join(' ') : '';
    const v = prompt(
      `${name}, ${date}\n\nType IN and OUT times, e.g. 10:32 19:05\n• leave empty = absent\n• type "reset" = use the machine's punches`,
      cur
    );
    if (v === null) return;
    const t = v.trim().toLowerCase();
    const times = t === 'reset' ? null : t.split(/[\s,]+/).filter(Boolean).map((x) => x.replace('.', ':'));
    if (times && times.some((x) => !/^\d{1,2}:\d{2}$/.test(x))) return setErr('Times must look like 10:30');
    try {
      await api.put('/hr/attendance', { employeeId: empId, date, times });
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const upload = async (file: File) => {
    setErr('');
    setMsg('');
    try {
      const rows = parseCsv(await readFile(file)).map((r) => ({
        code: r.code || r.Code || '',
        date: r.date || r.Date || '',
        in: (r.in || r.In || '').replace('.', ':'),
        out: (r.out || r.Out || '').replace('.', ':'),
      }));
      const res = await api.post<{ saved: number; unknownCodes: string[] }>('/hr/attendance/import', { rows });
      setMsg(`Saved ${res.saved} days.${res.unknownCodes.length ? ` Unknown codes: ${res.unknownCodes.join(', ')}` : ''}`);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const isSun = (d: string) => new Date(`${d}T00:00:00`).getDay() === 0;
  return (
    <div>
      {err && <div className="ad-error">{err}</div>}
      {msg && <div className="ad-reveal">{msg}</div>}
      <div className="ad-card ad-card-pad" style={{ marginBottom: 14 }}>
        <p className="ad-hint" style={{ marginTop: 0 }}>
          Punches from the eSSL machine appear automatically. Click any day to type or correct times by hand (shown in{' '}
          <b>blue</b>). Or upload a CSV with columns <code>code,date,in,out</code> (date as 2026-12-01, times as 10:30).
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
      </div>
      {data && (
        <div className="ad-card" style={{ overflowX: 'auto' }}>
          <table className="ad-table" style={{ fontSize: 11 }}>
            <thead>
              <tr>
                <th style={{ position: 'sticky', left: 0, background: 'var(--paper,#fff)' }}>Staff</th>
                {data.dates.map((d) => (
                  <th key={d} style={{ textAlign: 'center', color: isSun(d) ? '#b45309' : undefined }}>
                    {Number(d.slice(8))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.employees.map((e) => (
                <tr key={e.id}>
                  <td style={{ position: 'sticky', left: 0, background: 'var(--paper,#fff)', whiteSpace: 'nowrap' }}>
                    {e.name}
                    <div className="ad-muted">
                      {e.dutyIn}–{e.dutyOut}
                    </div>
                  </td>
                  {data.dates.map((d) => {
                    const c = data.cells[e.id]?.[d];
                    const sorted = c ? [...c.times].sort() : [];
                    const txt = !c ? (isSun(d) ? '' : '—') : sorted.length === 0 ? 'A' : sorted.length === 1 ? sorted[0] : `${sorted[0]}\n${sorted[sorted.length - 1]}`;
                    return (
                      <td
                        key={d}
                        onClick={() => void edit(e.id, e.name, d, c)}
                        title="Click to edit"
                        style={{
                          cursor: 'pointer',
                          whiteSpace: 'pre',
                          textAlign: 'center',
                          background: isSun(d) ? 'rgba(245,158,11,.08)' : undefined,
                          color: c?.source === 'manual' ? '#1d4ed8' : txt === 'A' ? '#b91c1c' : undefined,
                        }}
                      >
                        {txt}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// --- Staff -----------------------------------------------------------------------
const EMPTY: Omit<Employee, 'id'> = {
  code: '',
  name: '',
  salary: 0,
  dutyIn: '10:30',
  dutyOut: '19:30',
  penaltyExempt: false,
  singlePunchOk: false,
  alias: null,
  active: true,
  machinePin: null,
  mobile: null,
  language: 'en',
  joinedOn: null,
  bankHolder: null,
  bankAccount: null,
  ifsc: null,
  payLabel: 'SALARY',
  notes: null,
};

function Staff() {
  const [list, setList] = useState<Employee[] | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState<(Omit<Employee, 'id'> & { id?: string }) | null>(null);
  // After adding someone (or changing a mobile), the steps outside this panel.
  const [checklist, setChecklist] = useState<{ name: string; isNew: boolean; mobileChanged: boolean } | null>(null);
  const [teamLine, setTeamLine] = useState('');
  const [copied, setCopied] = useState(false);

  const buildTeamLine = async (emps: Employee[]) => {
    let owners: string[] = [];
    try {
      const w = await api.get<{ owners: { mobile: string }[] }>('/hr/whatsapp/settings');
      owners = w.owners.map((o) => o.mobile);
    } catch {
      /* owners unavailable */
    }
    const nums = [...emps.filter((e) => e.active).map((e) => (e.mobile || '').replace(/\D/g, '').slice(-10)), ...owners];
    return [...new Set(nums.filter((n) => n.length === 10))].join(',');
  };

  const load = async () => {
    try {
      setList(await api.get<Employee[]>('/hr/employees'));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const total = useMemo(() => (list ?? []).filter((e) => e.active).reduce((s, e) => s + e.salary, 0), [list]);

  const save = async () => {
    if (!editing) return;
    setErr('');
    const { id, ...body } = editing;
    const clean = {
      ...body,
      salary: Number(body.salary),
      machinePin: body.machinePin || null,
      mobile: body.mobile || null,
      joinedOn: body.joinedOn || null,
      bankHolder: body.bankHolder || null,
      bankAccount: body.bankAccount || null,
      ifsc: body.ifsc ? body.ifsc.toUpperCase() : null,
      notes: body.notes || null,
      alias: body.alias || null,
    };
    try {
      const before = id ? (list ?? []).find((x) => x.id === id) : undefined;
      if (id) await api.put(`/hr/employees/${id}`, clean);
      else await api.post('/hr/employees', clean);
      setEditing(null);
      const fresh = await api.get<Employee[]>('/hr/employees');
      setList(fresh);
      const mobileChanged = !id || (before?.mobile || '') !== (clean.mobile || '') || before?.active !== clean.active;
      if (!id || mobileChanged) {
        setTeamLine(await buildTeamLine(fresh));
        setCopied(false);
        setChecklist({ name: clean.name, isNew: !id, mobileChanged });
      }
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const importCsv = async (file: File) => {
    setErr('');
    setMsg('');
    try {
      const yes = (v: string) => /^(y|yes|true|1)$/i.test(v);
      const employees = parseCsv(await readFile(file)).map((r) => ({
        code: r.code,
        name: r.name,
        salary: Number(String(r.salary).replace(/[,₹\s]/g, '')),
        dutyIn: r.dutyIn,
        dutyOut: r.dutyOut,
        penaltyExempt: yes(r.penaltyExempt || ''),
        singlePunchOk: yes(r.singlePunchOk || ''),
        alias: r.alias || null,
        active: r.active ? yes(r.active) : true,
        machinePin: r.machinePin || null,
        mobile: r.mobile || null,
        language: (['en', 'hi', 'mr'].includes(r.language) ? r.language : 'en') as Employee['language'],
        joinedOn: r.joinedOn || null,
        bankHolder: r.bankHolder || null,
        bankAccount: r.bankAccount || null,
        ifsc: r.ifsc ? r.ifsc.toUpperCase() : null,
        payLabel: r.payLabel || 'SALARY',
        notes: r.notes || null,
      }));
      const res = await api.post<{ created: number; updated: number }>('/hr/employees/import', { employees });
      setMsg(`Imported: ${res.created} new, ${res.updated} updated.`);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const f = (k: keyof Omit<Employee, 'id'>, label: string, type = 'text', width = 160) =>
    editing && (
      <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {label}
        <input
          className="ad-input"
          style={{ width }}
          type={type}
          value={String(editing[k] ?? '')}
          onChange={(e) => setEditing({ ...editing, [k]: type === 'number' ? Number(e.target.value) : e.target.value })}
        />
      </label>
    );

  return (
    <div>
      {err && <div className="ad-error">{err}</div>}
      {checklist && (
        <div className="ad-card ad-card-pad" style={{ marginBottom: 14, border: '2px solid #b45309' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>✅ {checklist.name} saved. {checklist.isNew ? 'Finish these steps for the new staff member:' : 'Their mobile/status changed. Update Eurostar Social:'}</b>
            <button className="ad-btn ad-btn-ghost ad-btn-sm" onClick={() => setChecklist(null)}>Done</button>
          </div>
          <ol style={{ margin: '10px 0 0 18px', lineHeight: 1.7 }}>
            <li>
              <b>Vercel</b> (so Eurostar Social does not reply to them): copy the team list →{' '}
              <button
                className="ad-btn ad-btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(teamLine);
                  setCopied(true);
                }}
              >
                {copied ? '✓ Copied' : '📋 Copy team numbers'}
              </button>{' '}
              → open{' '}
              <a href="https://vercel.com/anujg501/parcel-desk/settings/environment-variables" target="_blank" rel="noreferrer">
                parcel-desk → Environment Variables
              </a>{' '}
              → <b>HR_TEAM_NUMBERS → Edit</b> → paste (replace all) → Save → <b>Deployments → ⋯ → Redeploy</b>.
            </li>
            {checklist.isNew && (
              <>
                <li>
                  <b>eSSL machine:</b> enrol their face/finger, then enter the machine's User ID here in <b>Edit → eSSL machine ID</b>.
                </li>
                <li>
                  <b>KYC:</b> ask them to send <b>HR</b> on WhatsApp to 80977 39114 (photo, Aadhaar front + back, cheque/passbook, rules).
                </li>
                <li>
                  <b>Joining date</b> set in Edit (pay starts from that date).
                </li>
              </>
            )}
          </ol>
        </div>
      )}
      {msg && <div className="ad-reveal">{msg}</div>}
      <div className="ad-card ad-card-pad" style={{ marginBottom: 14, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="ad-btn ad-btn-acc" onClick={() => setEditing({ ...EMPTY })}>
          ＋ Add staff
        </button>
        <label className="ad-btn ad-btn-ghost" style={{ cursor: 'pointer' }}>
          ⬆ Import staff CSV
          <input type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && void importCsv(e.target.files[0])} />
        </label>
        <button
          className="ad-btn ad-btn-ghost"
          onClick={async () => {
            setTeamLine(await buildTeamLine(list ?? []));
            setCopied(false);
            setChecklist({ name: 'Team list', isNew: false, mobileChanged: true });
          }}
        >
          Eurostar Social team list
        </button>
        <span className="ad-muted">
          {(list ?? []).filter((e) => e.active).length} active · monthly salary {inr(total)}
        </span>
      </div>

      {editing && (
        <div className="ad-card ad-card-pad" style={{ marginBottom: 14 }}>
          <div className="ad-sechead-h" style={{ marginBottom: 10 }}>{editing.id ? `Edit ${editing.name}` : 'New staff member'}</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {f('code', 'Code', 'text', 80)}
            {f('name', 'Name', 'text', 200)}
            {f('alias', 'Also known as', 'text', 140)}
            {f('salary', 'Monthly salary ₹', 'number', 120)}
            {f('dutyIn', 'Duty in (24h)', 'text', 80)}
            {f('dutyOut', 'Duty out (24h)', 'text', 80)}
            {f('machinePin', 'eSSL machine ID', 'text', 100)}
            {f('mobile', 'Mobile', 'text', 130)}
            <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              Language
              <select className="ad-input" value={editing.language} onChange={(e) => setEditing({ ...editing, language: e.target.value as Employee['language'] })}>
                <option value="en">English</option>
                <option value="hi">हिंदी</option>
                <option value="mr">मराठी</option>
              </select>
            </label>
            {f('joinedOn', 'Joined on', 'date', 150)}
            {f('bankHolder', 'Bank account name', 'text', 220)}
            {f('bankAccount', 'Account number', 'text', 180)}
            {f('ifsc', 'IFSC', 'text', 130)}
            {f('payLabel', 'Bank remark word', 'text', 110)}
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 10 }}>
            <label>
              <input type="checkbox" checked={editing.penaltyExempt} onChange={(e) => setEditing({ ...editing, penaltyExempt: e.target.checked })} /> No late/early cuts
              (off-site work)
            </label>
            <label>
              <input type="checkbox" checked={!!editing.singlePunchOk} onChange={(e) => setEditing({ ...editing, singlePunchOk: e.target.checked })} /> One punch a day = full day
            </label>
            <label>
              <input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /> Active
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button className="ad-btn ad-btn-pri" onClick={() => void save()}>
              Save
            </button>
            <button className="ad-btn ad-btn-ghost" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="ad-card" style={{ overflowX: 'auto' }}>
        <table className="ad-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Salary</th>
              <th>Duty</th>
              <th>Machine ID</th>
              <th>Mobile</th>
              <th>Bank</th>
              <th>Lang</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(list ?? []).map((e) => (
              <tr key={e.id} style={{ opacity: e.active ? 1 : 0.45 }}>
                <td>{e.code}</td>
                <td>
                  {e.name}
                  {e.alias && <span className="ad-muted"> ({e.alias})</span>}
                  {e.penaltyExempt && <span className="ad-tag" style={{ marginLeft: 6 }}>no late cut</span>}
                  {e.singlePunchOk && <span className="ad-tag" style={{ marginLeft: 6 }}>1 punch = full day</span>}
                </td>
                <td>{inr(e.salary)}</td>
                <td>
                  {e.dutyIn}–{e.dutyOut}
                </td>
                <td>{e.machinePin || <span className="ad-muted">—</span>}</td>
                <td>{e.mobile || <span className="ad-muted">—</span>}</td>
                <td>
                  {e.bankAccount ? (
                    `${e.ifsc} ·••${e.bankAccount.slice(-4)}`
                  ) : (
                    <span className="ad-tag">missing</span>
                  )}
                </td>
                <td>{e.language}</td>
                <td>
                  <button className="ad-btn ad-btn-ghost ad-btn-sm" onClick={() => setEditing({ ...e })}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- Holidays & owner-late days ------------------------------------------------
function Holidays() {
  const [hol, setHol] = useState<{ date: string; name: string }[]>([]);
  const [late, setLate] = useState<{ date: string; owner: string | null }[]>([]);
  const [err, setErr] = useState('');
  const [hDate, setHDate] = useState('');
  const [hName, setHName] = useState('');
  const [lDate, setLDate] = useState('');
  const [lOwner, setLOwner] = useState('');

  const load = async () => {
    try {
      setHol(await api.get('/hr/holidays'));
      setLate(await api.get('/hr/owner-late'));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 14 }}>
      {err && <div className="ad-error" style={{ gridColumn: '1/-1' }}>{err}</div>}
      <div className="ad-card ad-card-pad">
        <div className="ad-sechead-h">Holidays (paid)</div>
        <div style={{ display: 'flex', gap: 6, margin: '10px 0', flexWrap: 'wrap' }}>
          <input className="ad-input" type="date" value={hDate} onChange={(e) => setHDate(e.target.value)} />
          <input className="ad-input" placeholder="Name, e.g. Diwali" value={hName} onChange={(e) => setHName(e.target.value)} />
          <button className="ad-btn ad-btn-pri" onClick={() => run(() => api.post('/hr/holidays', { date: hDate, name: hName }))}>
            Add
          </button>
        </div>
        <table className="ad-table">
          <tbody>
            {hol.map((h) => (
              <tr key={h.date}>
                <td>{new Date(`${h.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td>{h.name}</td>
                <td>
                  <button className="ad-btn ad-btn-ghost ad-btn-sm ad-danger" onClick={() => confirm(`Remove ${h.name}?`) && run(() => api.del(`/hr/holidays/${h.date}`))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ad-card ad-card-pad">
        <div className="ad-sechead-h">Owner-late days</div>
        <p className="ad-hint">On these days nobody is cut for coming late (early leaving still counts).</p>
        <div style={{ display: 'flex', gap: 6, margin: '10px 0', flexWrap: 'wrap' }}>
          <input className="ad-input" type="date" value={lDate} onChange={(e) => setLDate(e.target.value)} />
          <select className="ad-input" value={lOwner} onChange={(e) => setLOwner(e.target.value)}>
            <option value="">Owner…</option>
            {['Anuj', 'Arun', 'Rajesh', 'Ashok', 'Yugal'].map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <button className="ad-btn ad-btn-pri" onClick={() => run(() => api.post('/hr/owner-late', { date: lDate, owner: lOwner || undefined }))}>
            Add
          </button>
        </div>
        <table className="ad-table">
          <tbody>
            {late.map((l) => (
              <tr key={l.date}>
                <td>{new Date(`${l.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                <td>{l.owner}</td>
                <td>
                  <button className="ad-btn ad-btn-ghost ad-btn-sm ad-danger" onClick={() => run(() => api.del(`/hr/owner-late/${l.date}`))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- Settings ----------------------------------------------------------------------
function HrSettings() {
  const [s, setS] = useState<{ ganeshAccount: string; stellarAccount: string; contact: string } | null>(null);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    api.get<{ ganeshAccount: string; stellarAccount: string; contact: string }>('/hr/settings').then(setS, (e) => setErr(errMsg(e)));
  }, []);
  if (!s) return err ? <div className="ad-error">{err}</div> : null;
  const save = async () => {
    setErr('');
    setSaved(false);
    try {
      setS(await api.put('/hr/settings', s));
      setSaved(true);
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <div className="ad-card ad-card-pad" style={{ maxWidth: 520 }}>
      {err && <div className="ad-error">{err}</div>}
      {saved && <div className="ad-reveal">Saved.</div>}
      {(
        [
          ['ganeshAccount', 'Ganesh: ICICI account paying salaries (12 digits)'],
          ['stellarAccount', 'Stellar: ICICI account paying salaries (12 digits)'],
          ['contact', 'Number staff call with salary questions'],
        ] as [keyof typeof s, string][]
      ).map(([k, l]) => (
        <label key={k} className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }}>
          {l}
          <input className="ad-input" value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value.trim() })} />
        </label>
      ))}
      <p className="ad-hint">Split: Ganesh 75% · Stellar 25% of each person's bank amount. Bank cap ₹25,000 per person, the rest in cash.</p>
      <button className="ad-btn ad-btn-pri" onClick={() => void save()}>
        Save
      </button>
    </div>
  );
}

// --- KYC -----------------------------------------------------------------------
interface KycRow {
  employeeId: string;
  code: string;
  name: string;
  mobile: string | null;
  bankHolder: string | null;
  bankAccount: string | null;
  ifsc: string | null;
  step: string;
  language: string | null;
  selfieDocId: string | null;
  idDocId: string | null;
  idBackDocId: string | null;
  checks?: Record<'selfie' | 'id' | 'idback' | 'cheque', DocCheck | null>;
  chequeDocId: string | null;
  rulesAcceptedAt: string | null;
  verifiedAt: string | null;
}
interface DocCheck {
  ok: boolean;
  checked: boolean;
  seen: string;
  nameOnDocument: string | null;
  bank: { holder: string | null; account: string | null; ifsc: string | null; bankName: string | null } | null;
}
const STEP_LABEL: Record<string, string> = {
  'not started': 'Not started',
  lang: 'Choosing language',
  selfie: 'Waiting: photo',
  id: 'Waiting: Aadhaar front',
  idback: 'Waiting: Aadhaar back',
  cheque: 'Waiting: cheque / passbook',
  rules: 'Waiting: I ACCEPT',
  done: 'Complete',
};

function DocImg({ id, label, check }: { id: string | null; label: string; check?: DocCheck | null }) {
  const [url, setUrl] = useState('');
  const [open, setOpen] = useState(false);
  const [rot, setRot] = useState(0);
  useEffect(() => {
    if (!id) return;
    let u = '';
    fetch(`/hr/whatsapp/doc/${id}`, { headers: { authorization: `Bearer ${getToken()}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b) {
          u = URL.createObjectURL(b);
          setUrl(u);
        }
      })
      .catch(() => {});
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id]);
  const box: React.CSSProperties = { width: '100%', height: 260, borderRadius: 8, background: '#f3f1ec', border: '1px solid #e5e0d6' };
  if (!id)
    return (
      <div>
        <div className="ad-muted" style={{ fontSize: 12, marginBottom: 4 }}>{label}</div>
        <div style={{ ...box, display: 'grid', placeItems: 'center', color: '#9a8f7d', fontSize: 13 }}>Not received</div>
      </div>
    );
  return (
    <div>
      <div className="ad-muted" style={{ fontSize: 12, marginBottom: 4 }}>{label} · click to enlarge</div>
      {url ? (
        <img
          src={url}
          alt={label}
          onClick={() => setOpen(true)}
          style={{ ...box, objectFit: 'contain', cursor: 'zoom-in', display: 'block' }}
        />
      ) : (
        <div style={box} />
      )}
      {check && (
        <div style={{ fontSize: 12, marginTop: 4, color: check.checked ? '#166534' : '#92400e' }}>
          {check.checked ? `✓ AI: ${check.seen}` : `⚠ ${check.seen}`}
          {check.nameOnDocument ? ` · Name: ${check.nameOnDocument}` : ''}
        </div>
      )}
      {open && (
        <div
          onClick={() => setOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', zIndex: 1000, display: 'grid', placeItems: 'center' }}
        >
          <img
            src={url}
            alt={label}
            style={{ maxWidth: '92vw', maxHeight: '86vh', objectFit: 'contain', transform: `rotate(${rot}deg)`, transition: 'transform .2s' }}
          />
          <div style={{ position: 'fixed', top: 16, right: 16, display: 'flex', gap: 8 }} onClick={(e) => e.stopPropagation()}>
            <button className="ad-btn" onClick={() => setRot((r) => r - 90)}>⟲ Rotate</button>
            <button className="ad-btn" onClick={() => setRot((r) => r + 90)}>⟳ Rotate</button>
            <a className="ad-btn" href={url} download={`${label}.jpg`}>⬇ Download</a>
            <button className="ad-btn ad-btn-pri" onClick={() => setOpen(false)}>✕ Close</button>
          </div>
          <div style={{ position: 'fixed', bottom: 16, color: '#fff', fontSize: 14 }}>{label}</div>
        </div>
      )}
    </div>
  );
}

function Kyc() {
  const [rows, setRows] = useState<KycRow[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string>('');
  const [bank, setBank] = useState<{ bankHolder: string; bankAccount: string; ifsc: string }>({ bankHolder: '', bankAccount: '', ifsc: '' });
  const [sel, setSel] = useState<Record<string, boolean>>({});

  const load = async () => {
    try {
      setRows(await api.get<KycRow[]>('/hr/whatsapp/kyc'));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const invite = () =>
    run(async () => {
      const ids = Object.keys(sel).filter((k) => sel[k]);
      if (!ids.length) throw new Error('Tick the staff to invite first');
      const r = await api.post<{ name: string; ok: boolean; error?: string }[]>('/hr/whatsapp/invite', { employeeIds: ids });
      const bad = r.filter((x) => !x.ok);
      alert(`Invited ${r.length - bad.length}.${bad.length ? `\nNot sent:\n${bad.map((b) => `• ${b.name}: ${b.error}`).join('\n')}` : ''}`);
      setSel({});
    });

  const done = (rows ?? []).filter((r) => r.step === 'done').length;
  return (
    <div>
      {err && <div className="ad-error" style={{ whiteSpace: 'pre-wrap' }}>{err}</div>}
      <div className="ad-card ad-card-pad" style={{ marginBottom: 14, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="ad-btn ad-btn-acc" onClick={() => void invite()}>
          📲 Invite ticked staff on WhatsApp
        </button>
        <button className="ad-btn ad-btn-ghost" onClick={() => setSel(Object.fromEntries((rows ?? []).filter((r) => r.step !== 'done').map((r) => [r.employeeId, true])))}>
          Tick everyone not complete
        </button>
        <span className="ad-muted">
          {done} of {(rows ?? []).length} complete
        </span>
      </div>
      <div className="ad-card" style={{ overflowX: 'auto' }}>
        <table className="ad-table">
          <thead>
            <tr>
              <th></th>
              <th>Name</th>
              <th>Mobile</th>
              <th>Status</th>
              <th>Rules accepted</th>
              <th>Checked</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(rows ?? []).map((r) => (
              <Fragment key={r.employeeId}>
                <tr>
                  <td>
                    <input type="checkbox" checked={!!sel[r.employeeId]} onChange={(e) => setSel({ ...sel, [r.employeeId]: e.target.checked })} />
                  </td>
                  <td>{r.name}</td>
                  <td>{r.mobile || <span className="ad-tag">no mobile</span>}</td>
                  <td>
                    {STEP_LABEL[r.step] ?? r.step}
                    {r.step === 'done' && !r.idBackDocId && <span className="ad-tag" style={{ marginLeft: 6 }}>Aadhaar back missing</span>}
                  </td>
                  <td>{r.rulesAcceptedAt ? new Date(r.rulesAcceptedAt).toLocaleString('en-IN') : ''}</td>
                  <td>{r.verifiedAt ? '✅' : ''}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {(r.selfieDocId || r.idDocId || r.idBackDocId || r.chequeDocId) && (
                      <button
                        className="ad-btn ad-btn-ghost ad-btn-sm"
                        onClick={() => {
                          setOpen(open === r.employeeId ? '' : r.employeeId);
                          setBank({ bankHolder: r.bankHolder || '', bankAccount: r.bankAccount || '', ifsc: r.ifsc || '' });
                        }}
                      >
                        {open === r.employeeId ? 'Close' : 'Review'}
                      </button>
                    )}
                    {r.step !== 'not started' && (
                      <button
                        className="ad-btn ad-btn-ghost ad-btn-sm ad-danger"
                        style={{ marginLeft: 6 }}
                        onClick={() =>
                          confirm(`Delete ALL KYC data of ${r.name} (photos, rules acceptance)? They will start fresh when they message HR.`) &&
                          run(async () => {
                            await api.del(`/hr/whatsapp/kyc/${r.employeeId}`);
                            if (open === r.employeeId) setOpen('');
                          })
                        }
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
                {open === r.employeeId && (
                  <tr>
                    <td colSpan={7}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, alignItems: 'start', padding: '8px 0' }}>
                        <DocImg id={r.selfieDocId} label="Photo" check={r.checks?.selfie} />
                        <DocImg id={r.idDocId} label="Aadhaar front" check={r.checks?.id} />
                        <DocImg id={r.idBackDocId} label="Aadhaar back" check={r.checks?.idback} />
                        <DocImg id={r.chequeDocId} label="Cheque / passbook" check={r.checks?.cheque} />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <b>Bank details (check against the cheque / passbook)</b>
                          {r.checks?.cheque?.bank && (
                            <div className="ad-hint" style={{ margin: 0 }}>
                              Read from photo: {r.checks.cheque.bank.holder ?? '?'} · {r.checks.cheque.bank.account ?? '?'} · {r.checks.cheque.bank.ifsc ?? 'IFSC not printed, enter it from the branch'}
                              {r.checks.cheque.bank.bankName ? ` (${r.checks.cheque.bank.bankName})` : ''}
                              <button
                                className="ad-btn ad-btn-ghost ad-btn-sm"
                                style={{ marginLeft: 6 }}
                                onClick={() =>
                                  setBank({
                                    bankHolder: r.checks?.cheque?.bank?.holder ?? bank.bankHolder,
                                    bankAccount: r.checks?.cheque?.bank?.account ?? bank.bankAccount,
                                    ifsc: r.checks?.cheque?.bank?.ifsc ?? bank.ifsc,
                                  })
                                }
                              >
                                Use these
                              </button>
                              {r.bankAccount && r.checks.cheque.bank.account && r.bankAccount !== r.checks.cheque.bank.account && (
                                <div style={{ color: '#b91c1c' }}>⚠ Different from the account on file ({r.bankAccount})</div>
                              )}
                            </div>
                          )}
                          <input className="ad-input" placeholder="Name on account" value={bank.bankHolder} onChange={(e) => setBank({ ...bank, bankHolder: e.target.value })} />
                          <input className="ad-input" placeholder="Account number" value={bank.bankAccount} onChange={(e) => setBank({ ...bank, bankAccount: e.target.value.replace(/\s/g, '') })} />
                          <input className="ad-input" placeholder="IFSC" value={bank.ifsc} onChange={(e) => setBank({ ...bank, ifsc: e.target.value.toUpperCase().trim() })} />
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              className="ad-btn ad-btn-pri"
                              onClick={() =>
                                run(async () => {
                                  await api.put(`/hr/employees/${r.employeeId}`, {
                                    bankHolder: bank.bankHolder || null,
                                    bankAccount: bank.bankAccount || null,
                                    ifsc: bank.ifsc || null,
                                  });
                                  await api.post(`/hr/whatsapp/kyc/${r.employeeId}/verify`, {});
                                  setOpen('');
                                })
                              }
                            >
                              Save &amp; mark checked
                            </button>
                            <button
                              className="ad-btn ad-btn-ghost"
                              onClick={() => confirm(`Ask ${r.name} to send the photos again?`) && run(() => api.post(`/hr/whatsapp/kyc/${r.employeeId}/restart`, {}))}
                            >
                              Ask again
                            </button>
                            <button
                              className="ad-btn ad-btn-ghost ad-danger"
                              onClick={() =>
                                confirm(`Delete ALL KYC data of ${r.name} (photos, rules acceptance)? They will start fresh when they message HR.`) &&
                                run(async () => {
                                  await api.del(`/hr/whatsapp/kyc/${r.employeeId}`);
                                  setOpen('');
                                })
                              }
                            >
                              🗑 Delete &amp; start fresh
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- WhatsApp settings & message log -------------------------------------------------
interface WaView {
  phoneNumberId: string;
  wabaId: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasAiKey: boolean;
  verifyToken: string;
  graphVersion: string;
  templateInvite: string;
  templateSlip: string;
  templateLang: string;
  owners: { name: string; mobile: string; canInstruct: boolean }[];
  staffEnabled: boolean;
}
interface WaMsg {
  id: string;
  direction: 'in' | 'out';
  phone: string;
  who: string | null;
  kind: string;
  body: string | null;
  status: string | null;
  error: string | null;
  createdAt: string;
}

function WhatsApp() {
  const [s, setS] = useState<WaView | null>(null);
  const [token, setTokenVal] = useState('');
  const [secret, setSecret] = useState('');
  const [aiKey, setAiKey] = useState('');
  const [ownersText, setOwnersText] = useState('');
  const [msgs, setMsgs] = useState<WaMsg[]>([]);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const [check, setCheck] = useState<{ step: string; ok: boolean; detail: string }[] | null>(null);
  const [checking, setChecking] = useState(false);

  const load = async () => {
    try {
      const v = await api.get<WaView>('/hr/whatsapp/settings');
      setS(v);
      setOwnersText(v.owners.map((o) => `${o.name}, ${o.mobile}, ${o.canInstruct ? 'Y' : 'N'}`).join('\n'));
      setMsgs(await api.get<WaMsg[]>('/hr/whatsapp/messages'));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);
  if (!s) return err ? <div className="ad-error">{err}</div> : null;

  const save = async () => {
    setErr('');
    setSaved(false);
    try {
      const owners = ownersText
        .split('\n')
        .map((l) => l.split(',').map((x) => x.trim()))
        .filter((p) => p[0] && p[1])
        .map((p) => ({ name: p[0], mobile: p[1], canInstruct: /^y/i.test(p[2] || '') }));
      const v = await api.put<WaView>('/hr/whatsapp/settings', {
        phoneNumberId: s.phoneNumberId,
        wabaId: s.wabaId,
        templateInvite: s.templateInvite,
        templateSlip: s.templateSlip,
        templateLang: s.templateLang,
        graphVersion: s.graphVersion,
        staffEnabled: s.staffEnabled,
        owners,
        ...(token ? { accessToken: token } : {}),
        ...(secret ? { appSecret: secret } : {}),
        ...(aiKey ? { aiKey } : {}),
      });
      setS(v);
      setTokenVal('');
      setSecret('');
      setAiKey('');
      setSaved(true);
    } catch (e) {
      setErr(errMsg(e));
    }
  };

  const field = (k: keyof WaView, label: string) => (
    <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
      {label}
      <input
        className="ad-input"
        name={`wa-${String(k)}`}
        autoComplete="off"
        inputMode={k === 'phoneNumberId' ? 'numeric' : undefined}
        data-lpignore="true"
        value={String(s[k] ?? '')}
        onChange={(e) => setS({ ...s, [k]: e.target.value.trim() })}
      />
    </label>
  );
  const webhookUrl = `${location.origin}/whatsapp/webhook`;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(380px,1fr))', gap: 14 }}>
      <div className="ad-card ad-card-pad">
        {err && <div className="ad-error">{err}</div>}
        {saved && <div className="ad-reveal">Saved.</div>}
        <div className="ad-sechead-h" style={{ marginBottom: 10 }}>Connection</div>
        {field('phoneNumberId', 'Phone number ID (from WhatsApp Manager → Phone numbers)')}
        {field('wabaId', 'WhatsApp Business Account ID (the asset_id in the WhatsApp Manager address)')}
        <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          Access token {s.hasAccessToken ? '✅ saved (type a new one only to replace it)' : '— not set'}
          <textarea className="ad-input" rows={2} name="wa-access-token" autoComplete="off" spellCheck={false} data-lpignore="true" placeholder="Paste the token from Meta (it is hidden again after Save)" value={token} onChange={(e) => setTokenVal(e.target.value.trim())} />
        </label>
        <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          App secret {s.hasAppSecret ? '✅ saved' : '— not set'}
          <textarea className="ad-input" rows={1} name="wa-app-secret" autoComplete="off" spellCheck={false} data-lpignore="true" placeholder="Paste the App secret from Meta" value={secret} onChange={(e) => setSecret(e.target.value.trim())} />
        </label>
        <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          Claude API key for checking KYC photos {s.hasAiKey ? '✅ set' : '— not set (photos accepted unchecked)'}
          <textarea className="ad-input" rows={1} name="wa-ai-key" autoComplete="off" spellCheck={false} data-lpignore="true" placeholder="sk-ant-… (hidden again after Save)" value={aiKey} onChange={(e) => setAiKey(e.target.value.trim())} />
        </label>
        <div className="ad-hint" style={{ marginBottom: 10 }}>
          In the Meta app's WhatsApp → Configuration, set:
          <br />
          Callback URL: <code>{webhookUrl}</code>
          <br />
          Verify token: <code>{s.verifyToken}</code>
          <br />
          and subscribe to <b>messages</b>.
        </div>
        {field('templateInvite', 'KYC invite template name')}
        {field('templateSlip', 'Salary slip template name')}
        {field('templateLang', 'Template language code')}
        <label className="ad-label" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          Owners: one per line as “Name, mobile, Y/N” (Y = may declare holidays)
          <textarea className="ad-input" rows={5} value={ownersText} onChange={(e) => setOwnersText(e.target.value)} />
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: '4px 0 12px' }}>
          <input type="checkbox" checked={!!s.staffEnabled} onChange={(e) => setS({ ...s, staffEnabled: e.target.checked })} />
          <span>
            <b>Staff messaging on</b> (KYC, rules, salary slips). On this number HR answers every staff member; Eurostar Social is
            set to ignore team numbers. Parcel slips go to the parcel desk number, which HR never reads.
          </span>
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="ad-btn ad-btn-pri" onClick={() => void save()}>
            Save
          </button>
          <button
            className="ad-btn ad-btn-acc"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              setErr('');
              try {
                setCheck(await api.post('/hr/whatsapp/check'));
              } catch (e) {
                setErr(errMsg(e));
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? 'Checking…' : '🔌 Check connection'}
          </button>
        </div>
        {check && (
          <table className="ad-table" style={{ marginTop: 12, fontSize: 13 }}>
            <tbody>
              {check.map((c) => (
                <tr key={c.step}>
                  <td>{c.ok ? '✅' : '❌'}</td>
                  <td>
                    <b>{c.step}</b>
                    <div className="ad-muted">{c.detail}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="ad-card ad-card-pad" style={{ maxHeight: 720, overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="ad-sechead-h">Messages (latest 300)</div>
          <button className="ad-btn ad-btn-ghost ad-btn-sm" onClick={() => void load()}>
            ↻ Refresh
          </button>
        </div>
        {msgs.map((m) => (
          <div key={m.id} style={{ display: 'flex', justifyContent: m.direction === 'in' ? 'flex-start' : 'flex-end', margin: '8px 0' }}>
            <div
              style={{
                maxWidth: '85%',
                padding: '6px 10px',
                borderRadius: 8,
                background: m.direction === 'in' ? 'var(--paper-2,#f3f4f6)' : '#dcfce7',
                whiteSpace: 'pre-wrap',
                fontSize: 13,
              }}
            >
              <div className="ad-muted" style={{ fontSize: 11 }}>
                {m.direction === 'in' ? '⬅' : '➡'} {m.who || m.phone} · {new Date(m.createdAt).toLocaleString('en-IN')}
                {m.status && m.direction === 'out' ? ` · ${m.status}` : ''}
              </div>
              {m.body}
              {m.error && <div style={{ color: '#b91c1c', fontSize: 12 }}>⚠ {m.error}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
