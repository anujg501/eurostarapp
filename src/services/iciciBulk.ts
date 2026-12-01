// ---------------------------------------------------------------------------
// ICICI Corporate Internet Banking — "Payment to adhoc beneficiary" bulk file.
//
// Reproduces exactly what the bank's own converter workbook
// (payment_to_adhoc_bene_converter.xlsx, column J) produces, so the text can be
// uploaded straight to CIB without the copy-paste-into-Notepad step:
//
//   FHR|0011|<trace a/c>|INR|<total>|<count>|<mm/dd/yyyy>|<file ref>^
//   APO|IFC|<amount>|INR|<debit a/c>|0011|<IFSC>|<bene a/c>|0011|<name>|<remark>|<bene remark>^
//
// The same checks as the workbook are applied before anything is produced,
// so the bank never rejects the file.
// ---------------------------------------------------------------------------

export type IciciMode = 'IFC' | 'NFT' | 'RTG' | 'WIB'; // IMPS / NEFT / RTGS / within ICICI

export interface IciciPayment {
  beneficiaryName: string;
  beneficiaryAccount: string;
  ifsc: string; // ignored for WIB
  amount: number; // ₹
  remark: string; // "Remarks for client", ≤ 30 chars
  beneRemark?: string; // "Remarks for beneficiary", ≤ 30 chars
  mode?: IciciMode; // default IFC (IMPS), as in the current files
}

export interface IciciFileInput {
  debitAccount: string; // 12 digits, e.g. the Ganesh or Stellar current account
  traceAccount?: string; // where failures are reversed; default = debit account
  date: Date; // transaction date (today or later)
  fileRef: string; // ≤ 10 chars
  payments: IciciPayment[];
}

export interface IciciFileResult {
  text: string; // ready to save as .txt and upload
  total: number;
  count: number;
  errors: string[]; // empty when the file is valid
}

// Names: the bank allows max 32 chars, no special characters.
export const cleanName = (s: string) =>
  s.replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 32);
const cleanRemark = (s: string) => s.replace(/[|^]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 30);

const round2 = (n: number) => Math.round(n * 100) / 100;
// Excel renders ROUND(x,2) without trailing zeros: 6129, 0.01, 141049.05
const num = (n: number) => String(round2(n));

const mmddyyyy = (d: Date) =>
  `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

export function buildIciciFile(input: IciciFileInput): IciciFileResult {
  const errors: string[] = [];
  const trace = input.traceAccount ?? input.debitAccount;
  if (!/^\d{12}$/.test(input.debitAccount)) errors.push('Debit account must be exactly 12 digits');
  if (!/^\d{12}$/.test(trace)) errors.push('Trace account must be exactly 12 digits');
  if (!input.fileRef || input.fileRef.length > 10) errors.push('File reference must be 1–10 characters');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (input.date < today) errors.push('Transaction date cannot be in the past');

  // ₹0 rows are skipped (owner's rule: no ₹0.01 placeholder transfers).
  const rows = input.payments.filter((p) => round2(p.amount) > 0);
  const lines: string[] = [];
  rows.forEach((p, i) => {
    const who = `Row ${i + 1} (${p.beneficiaryName})`;
    const mode = p.mode ?? 'IFC';
    const name = cleanName(p.beneficiaryName);
    const acct = String(p.beneficiaryAccount).trim();
    const ifsc = String(p.ifsc || '').trim().toUpperCase();
    if (!name) errors.push(`${who}: beneficiary name missing`);
    if (mode === 'WIB') {
      if (!/^\d{12}$/.test(acct)) errors.push(`${who}: ICICI account must be 12 digits`);
    } else {
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) errors.push(`${who}: IFSC "${ifsc}" is not valid`);
      if (!acct || acct.length >= 35 || !/^[A-Za-z0-9]+$/.test(acct)) errors.push(`${who}: account number is not valid`);
    }
    if (num(p.amount).replace('.', '').length >= 16) errors.push(`${who}: amount too large`);
    if (mode === 'RTG' && p.amount < 200000) errors.push(`${who}: RTGS needs ₹2,00,000 or more`);
    const remark = cleanRemark(p.remark);
    if (!remark) errors.push(`${who}: remark missing`);
    const bene = cleanRemark(p.beneRemark ?? p.remark);
    lines.push(
      [
        mode === 'WIB' ? 'APW' : 'APO',
        mode,
        num(p.amount),
        'INR',
        input.debitAccount,
        '0011',
        mode === 'WIB' ? 'ICIC0000011' : ifsc,
        acct,
        '0011',
        name,
        remark,
        bene,
      ].join('|') + '^'
    );
  });

  if (!rows.length) errors.push('No payments to make');
  const total = round2(rows.reduce((s, p) => s + round2(p.amount), 0));
  const header = `FHR|0011|${trace}|INR|${num(total)}|${rows.length}|${mmddyyyy(input.date)}|${input.fileRef}^`;
  return { text: [header, ...lines].join('\r\n') + '\r\n', total, count: rows.length, errors };
}
