import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIciciFile } from '../src/services/iciciBulk';

// Synthetic accounts only — never real staff data in this public repo.
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); return d; };
const base = { debitAccount: '000000000001', fileRef: 'DEC26', date: tomorrow() };

test('produces the same lines as the ICICI converter workbook', () => {
  const r = buildIciciFile({
    ...base,
    payments: [
      { beneficiaryName: 'Test Person One ', beneficiaryAccount: '12345678901234', ifsc: 'barb0test01', amount: 18750, remark: 'Salary Dec Test' },
      { beneficiaryName: 'A.B. Test', beneficiaryAccount: '99887766', ifsc: 'SBIN0000001', amount: 6129.5, remark: 'STIPEND AB', beneRemark: 'Dec salary' },
    ],
  });
  assert.deepEqual(r.errors, []);
  const d = base.date;
  const date = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  assert.equal(
    r.text,
    `FHR|0011|000000000001|INR|24879.5|2|${date}|DEC26^\r\n` +
      'APO|IFC|18750|INR|000000000001|0011|BARB0TEST01|12345678901234|0011|TEST PERSON ONE|SALARY DEC TEST|SALARY DEC TEST^\r\n' +
      'APO|IFC|6129.5|INR|000000000001|0011|SBIN0000001|99887766|0011|A B TEST|STIPEND AB|DEC SALARY^\r\n'
  );
});

test('₹0 rows are skipped', () => {
  const r = buildIciciFile({
    ...base,
    payments: [
      { beneficiaryName: 'Zero', beneficiaryAccount: '111', ifsc: 'SBIN0000001', amount: 0, remark: 'X' },
      { beneficiaryName: 'Paid', beneficiaryAccount: '222', ifsc: 'SBIN0000001', amount: 100, remark: 'X' },
    ],
  });
  assert.equal(r.count, 1);
  assert.equal(r.total, 100);
});

test('rejects what the bank would reject', () => {
  const r = buildIciciFile({
    debitAccount: '123', fileRef: 'TOO-LONG-REF', date: new Date('2020-01-01'),
    payments: [{ beneficiaryName: 'X', beneficiaryAccount: '1', ifsc: 'SBIN1000001', amount: 10, remark: 'X' }],
  });
  assert.ok(r.errors.some((e) => e.includes('12 digits')));
  assert.ok(r.errors.some((e) => e.includes('File reference')));
  assert.ok(r.errors.some((e) => e.includes('past')));
  assert.ok(r.errors.some((e) => e.includes('IFSC')));
});
