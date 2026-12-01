// The staff rules each person accepts on WhatsApp (reply "I ACCEPT").
// Wording agreed with the owner; duty time filled in per person.
import type { Lang } from './payslip';

const ampm = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
const hours = (a: string, b: string) => {
  const [h1, m1] = a.split(':').map(Number);
  const [h2, m2] = b.split(':').map(Number);
  const mins = h2 * 60 + m2 - (h1 * 60 + m1);
  const frac: Record<number, string> = { 0: '', 15: '¼', 30: '½', 45: '¾' };
  const r = mins % 60;
  return `${Math.floor(mins / 60)}${frac[r] ?? `:${String(r).padStart(2, '0')}`}`;
};

export function rulesText(lang: Lang, dutyIn: string, dutyOut: string, contact: string): string {
  const duty = `${ampm(dutyIn)} – ${ampm(dutyOut)}`;
  const h = hours(dutyIn, dutyOut);
  if (lang === 'hi')
    return [
      '*यूरोस्टार: स्टाफ नियम*',
      'कृपया पढ़ें और *I ACCEPT* लिखकर जवाब दें।',
      '',
      `1. *आपका ड्यूटी समय:* ${duty} (${h} घंटे)`,
      '2. *देर से आना:* महीने में 2 बार, 1 घंटे तक देर से आने पर कोई कटौती नहीं।',
      '3. *जल्दी जाना:* महीने में 2 बार, 1 घंटे तक जल्दी जाने पर कोई कटौती नहीं।',
      '4. *इसके बाद, या 1 घंटे से ज़्यादा होने पर:* उस दिन की सैलरी सिर्फ़ काम किए गए घंटों की मिलेगी।',
      '5. *पंच IN या OUT भूल गए:* आधा दिन। *कोई पंच नहीं:* गैरहाज़िर।',
      '6. *छुट्टी = उस दिन की सैलरी नहीं।* कोई पेड छुट्टी नहीं।',
      '7. *रविवार:* हर 6 दिन काम करने पर 1 रविवार की सैलरी। रविवार या छुट्टी के दिन काम करने पर 1 दिन की अतिरिक्त सैलरी।',
      `8. *हर महीने की 1 तारीख* को सैलरी का हिसाब WhatsApp पर आएगा। सवाल हो तो अनुज सर: ${contact}`,
      '9. *जवाब न आने पर हिसाब सही माना जाएगा* और उसी के अनुसार सैलरी दी जाएगी।',
      '10. *दिवाली बोनस:* नए स्टाफ (6 महीने से कम): नहीं। 6 महीने या ज़्यादा: काम किए महीनों के हिसाब से। पूरे साल वाले स्टाफ: 300+ दिन = 1 महीने की सैलरी, कम = काम किए महीनों के हिसाब से।',
    ].join('\n');
  if (lang === 'mr')
    return [
      '*युरोस्टार: कर्मचारी नियम*',
      'कृपया वाचा आणि *I ACCEPT* असे उत्तर द्या.',
      '',
      `1. *तुमची ड्युटी वेळ:* ${duty} (${h} तास)`,
      '2. *उशिरा येणे:* महिन्यातून 2 वेळा, 1 तासापर्यंत उशिरा आल्यास पगार कापला जाणार नाही.',
      '3. *लवकर जाणे:* महिन्यातून 2 वेळा, 1 तासापर्यंत लवकर गेल्यास पगार कापला जाणार नाही.',
      '4. *त्यानंतर, किंवा 1 तासापेक्षा जास्त असल्यास:* त्या दिवसाचा पगार फक्त काम केलेल्या तासांचा मिळेल.',
      '5. *पंच IN किंवा OUT विसरल्यास:* अर्धा दिवस. *एकही पंच नसल्यास:* गैरहजर.',
      '6. *रजा = त्या दिवसाचा पगार नाही.* पगारी रजा नाही.',
      '7. *रविवार:* प्रत्येक 6 दिवस काम केल्यावर 1 रविवारचा पगार. रविवारी किंवा सुट्टीच्या दिवशी काम केल्यास 1 दिवसाचा जादा पगार.',
      `8. *दर महिन्याच्या 1 तारखेला* पगाराचा हिशोब WhatsApp वर येईल. प्रश्न असल्यास अनुज सर: ${contact}`,
      '9. *उत्तर न आल्यास हिशोब बरोबर मानला जाईल* आणि त्यानुसार पगार दिला जाईल.',
      '10. *दिवाळी बोनस:* नवीन कर्मचारी (6 महिन्यांपेक्षा कमी): नाही. 6 महिने किंवा जास्त: काम केलेल्या महिन्यांच्या प्रमाणात. पूर्ण वर्षाचे कर्मचारी: 300+ दिवस = 1 महिन्याचा पगार, कमी = काम केलेल्या महिन्यांच्या प्रमाणात.',
    ].join('\n');
  return [
    '*EUROSTAR: STAFF RULES*',
    'Please read and reply *I ACCEPT*.',
    '',
    `1. *Your duty time:* ${duty} (${h} hours)`,
    '2. *Coming late:* up to 1 hour late, 2 times a month, no salary cut.',
    '3. *Leaving early:* up to 1 hour early, 2 times a month, no salary cut.',
    '4. *After that, or if more than 1 hour:* you are paid only for the hours you worked that day.',
    '5. *Forgot to punch IN or OUT:* half day. *No punch at all:* absent.',
    '6. *Leave = no pay for that day.* There is no paid leave.',
    '7. *Sunday:* 1 paid Sunday for every 6 days you work. Working on a Sunday or a holiday = 1 extra day\'s salary.',
    `8. *On the 1st of every month* you get your salary calculation on WhatsApp. Questions: Anuj sir ${contact}`,
    '9. *If you don\'t reply, the calculation is taken as correct* and salary is paid on it.',
    '10. *Diwali bonus:* new staff under 6 months: none. 6 months or more: a share by months worked. Full-year staff: 300+ days = 1 month\'s salary, less = a share by months worked.',
  ].join('\n');
}
