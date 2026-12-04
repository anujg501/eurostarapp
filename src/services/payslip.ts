// Simple-language salary explanation, sent to each staff member on the 1st.
// English / Hindi / Marathi. Built only from the payroll engine's result, so
// the slip always shows exactly what was calculated.
import type { PayrollResult, DayLine } from './payroll';

export type Lang = 'en' | 'hi' | 'mr';

const rs = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const hm = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};
const dd = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`;
};
const monthName = (month: string, lang: Lang) => {
  const [y, m] = month.split('-').map(Number);
  const names: Record<Lang, string[]> = {
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
    mr: ['जानेवारी', 'फेब्रुवारी', 'मार्च', 'एप्रिल', 'मे', 'जून', 'जुलै', 'ऑगस्ट', 'सप्टेंबर', 'ऑक्टोबर', 'नोव्हेंबर', 'डिसेंबर'],
  };
  return `${names[lang][m - 1]} ${y}`;
};

const T = {
  en: {
    title: 'EUROSTAR: SALARY',
    salary: 'Your monthly salary',
    perDay: (s: string, d: number, r: string) => `Salary per day: ${s} ÷ ${d} days = ${r}`,
    present: 'Days present',
    holidays: 'Holidays (paid)',
    absent: 'Days absent (no pay)',
    half: 'Half days (forgot to punch IN or OUT)',
    sundays: (p: number, t: number) => `Sundays paid: ${p} of ${t}`,
    sundayAll: '(present every working day, so all Sundays paid)',
    sundayRule: '(1 Sunday for every 6 days worked)',
    cutsHead: 'Late coming / early going (after your free ones):',
    late: 'came late',
    early: 'left early',
    worked: (w: string, d: string) => `worked ${w} of ${d}`,
    cut: 'cut',
    free: (l: number, e: number) => `Free used this month: ${l} late, ${e} early (2 each allowed)`,
    earlyWarn: '⚠️ You left a little early on these days (no cut this time). Please punch OUT only at your duty time:',
    extraHead: 'Extra pay:',
    sundayWork: 'worked on Sunday',
    holidayWork: 'worked on holiday',
    total: 'TOTAL SALARY',
    bank: 'By bank',
    cash: 'In cash',
    ask: (n: string) => `Any question? Call Anuj sir${n ? `: ${n}` : ''}`,
    noReply: 'If we do not hear from you, this calculation is taken as correct.',
  },
  hi: {
    title: 'यूरोस्टार: सैलरी',
    salary: 'आपकी महीने की सैलरी',
    perDay: (s: string, d: number, r: string) => `एक दिन की सैलरी: ${s} ÷ ${d} दिन = ${r}`,
    present: 'हाज़िर दिन',
    holidays: 'छुट्टी के दिन (सैलरी मिलेगी)',
    absent: 'गैरहाज़िर दिन (सैलरी नहीं)',
    half: 'आधे दिन (पंच IN या OUT भूल गए)',
    sundays: (p: number, t: number) => `रविवार की सैलरी: ${t} में से ${p}`,
    sundayAll: '(हर कामकाजी दिन हाज़िर, इसलिए सभी रविवार)',
    sundayRule: '(हर 6 दिन काम पर 1 रविवार)',
    cutsHead: 'देर से आना / जल्दी जाना (फ्री वाले के बाद):',
    late: 'देर से आए',
    early: 'जल्दी गए',
    worked: (w: string, d: string) => `${d} में से ${w} काम`,
    cut: 'कटौती',
    free: (l: number, e: number) => `इस महीने फ्री इस्तेमाल: ${l} देर, ${e} जल्दी (हर एक के 2 फ्री)`,
    earlyWarn: '⚠️ इन दिनों आप थोड़ा जल्दी गए (इस बार कटौती नहीं)। कृपया पंच OUT सिर्फ़ अपने ड्यूटी समय पर ही करें:',
    extraHead: 'अतिरिक्त सैलरी:',
    sundayWork: 'रविवार को काम',
    holidayWork: 'छुट्टी के दिन काम',
    total: 'कुल सैलरी',
    bank: 'बैंक से',
    cash: 'नकद',
    ask: (n: string) => `कोई सवाल? अनुज सर को कॉल करें${n ? `: ${n}` : ''}`,
    noReply: 'अगर आपका जवाब नहीं आता, तो यह हिसाब सही माना जाएगा।',
  },
  mr: {
    title: 'युरोस्टार: पगार',
    salary: 'तुमचा महिन्याचा पगार',
    perDay: (s: string, d: number, r: string) => `एका दिवसाचा पगार: ${s} ÷ ${d} दिवस = ${r}`,
    present: 'हजर दिवस',
    holidays: 'सुट्टीचे दिवस (पगार मिळेल)',
    absent: 'गैरहजर दिवस (पगार नाही)',
    half: 'अर्धे दिवस (पंच IN किंवा OUT विसरलात)',
    sundays: (p: number, t: number) => `रविवारचा पगार: ${t} पैकी ${p}`,
    sundayAll: '(सर्व कामाच्या दिवशी हजर, म्हणून सर्व रविवार)',
    sundayRule: '(प्रत्येक 6 दिवस कामावर 1 रविवार)',
    cutsHead: 'उशिरा येणे / लवकर जाणे (फ्री नंतर):',
    late: 'उशिरा आलात',
    early: 'लवकर गेलात',
    worked: (w: string, d: string) => `${d} पैकी ${w} काम`,
    cut: 'कपात',
    free: (l: number, e: number) => `या महिन्यात फ्री वापरले: ${l} उशिरा, ${e} लवकर (प्रत्येकी 2 फ्री)`,
    earlyWarn: '⚠️ या दिवशी तुम्ही थोडे लवकर गेलात (या वेळी कपात नाही). कृपया पंच OUT फक्त तुमच्या ड्युटी वेळेलाच करा:',
    extraHead: 'जादा पगार:',
    sundayWork: 'रविवारी काम',
    holidayWork: 'सुट्टीच्या दिवशी काम',
    total: 'एकूण पगार',
    bank: 'बँकेतून',
    cash: 'रोख',
    ask: (n: string) => `काही प्रश्न? अनुज सरांना कॉल करा${n ? `: ${n}` : ''}`,
    noReply: 'तुमचे उत्तर न आल्यास, हा हिशोब बरोबर मानला जाईल.',
  },
};

export function buildPayslip(r: PayrollResult, lang: Lang = 'en', contact = ''): string {
  const t = T[lang] || T.en;
  const out: string[] = [];
  out.push(`*${t.title}: ${monthName(r.month, lang)}*`);
  out.push(r.name);
  out.push('');
  out.push(`${t.salary}: ${rs(r.salary)}`);
  out.push(t.perDay(rs(r.salary), r.daysInMonth, rs(r.dayRate)));
  out.push('');
  out.push(`${t.present}: ${r.counts.full + r.counts.short}`);
  if (r.counts.holidays) out.push(`${t.holidays}: ${r.counts.holidays}`);
  if (r.counts.absent) out.push(`${t.absent}: ${r.counts.absent}`);
  if (r.counts.half) out.push(`${t.half}: ${r.counts.half}`);
  out.push(`${t.sundays(r.counts.paidSundays, r.counts.sundays)} ${r.fullAttendance ? t.sundayAll : t.sundayRule}`);

  const charged = r.days.filter((d) => d.kind === 'short');
  if (charged.length) {
    out.push('');
    out.push(t.cutsHead);
    for (const d of charged) out.push(`• ${cutLine(d, r, t)}`);
  }
  if (r.counts.freeLatesUsed || r.counts.freeEarliesUsed) out.push(t.free(r.counts.freeLatesUsed, r.counts.freeEarliesUsed));
  // Left up to 15 min early: not cut, but they are told, with the dates.
  const graceEarly = r.days.filter((d) => d.earlyTreatment === 'grace' && d.out);
  if (graceEarly.length) {
    out.push('');
    out.push(t.earlyWarn);
    out.push(graceEarly.map((d) => `${dd(d.date)} ${d.out}`).join(', '));
  }

  const extras = r.days.filter((d) => (d.extraFraction ?? 0) > 0);
  if (extras.length) {
    out.push('');
    out.push(t.extraHead);
    for (const d of extras) {
      out.push(`• ${dd(d.date)}: ${d.kind === 'sunday' ? t.sundayWork : t.holidayWork} +${rs(r.dayRate * (d.extraFraction ?? 0))}`);
    }
  }

  out.push('');
  out.push(`*${t.total}: ${rs(r.net)}*`);
  if (r.cash > 0) out.push(`${t.bank}: ${rs(r.bank)}  |  ${t.cash}: ${rs(r.cash)}`);
  out.push('');
  out.push(t.ask(contact));
  out.push(t.noReply);
  return out.join('\n');
}

function cutLine(d: DayLine, r: PayrollResult, t: (typeof T)['en']): string {
  const parts: string[] = [];
  if (d.lateTreatment === 'charged') parts.push(`${t.late} ${d.in}`);
  if (d.earlyTreatment === 'charged') parts.push(`${t.early} ${d.out}`);
  const dutyMin = d.dutyMin ?? r.dutyMin;
  const workedMin = d.workedMin ?? dutyMin;
  const cut = r.dayRate * (1 - workedMin / dutyMin);
  return `${dd(d.date)}: ${parts.join(', ')}, ${t.worked(hm(workedMin), hm(dutyMin))} → ${t.cut} ${rs(cut)}`;
}
