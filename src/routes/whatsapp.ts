import crypto from 'crypto';
import { Router, Request } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, ok, fail } from '../util/http';
import { authenticate, requireRole } from '../auth/middleware';
import { rulesText } from '../services/hrRules';
import type { Lang } from '../services/payslip';
import { checkKycPhoto, KycCheck, KycKind, RejectReason } from '../services/kycVision';

// ---------------------------------------------------------------------------
// HR on WhatsApp (Meta Cloud API).
//
//   GET/POST /whatsapp/webhook   Meta → us (verify + incoming messages)
//   /hr/whatsapp/*               owner-only admin API
//
// The WhatsApp number is shared with other business use, so ONLY messages
// from known staff and owner mobiles, on the configured phone number ID, are
// handled. Everyone else is ignored and not stored.
// ---------------------------------------------------------------------------

const KEY = 'hr.whatsapp';
interface Owner {
  name: string;
  mobile: string; // 10 digits
  canInstruct: boolean; // may declare holidays
}
interface WaSettings {
  phoneNumberId: string;
  wabaId: string; // WhatsApp Business Account ID (asset_id in WhatsApp Manager)
  accessToken: string; // secret
  aiKey: string; // secret: Claude API key for checking KYC photos (falls back to ANTHROPIC_API_KEY)
  appSecret: string; // secret (webhook signature)
  verifyToken: string; // shared with Meta for the webhook handshake
  graphVersion: string;
  templateInvite: string; // e.g. hr_kyc_invite  — body: {{1}} = name
  templateSlip: string; // e.g. hr_salary_ready — body: {{1}} = name, {{2}} = month
  templateLang: string; // e.g. en
  owners: Owner[];
  // The number is shared with the parcel desk, where staff send parcel slips.
  // Staff messages are left alone unless this is switched on.
  staffEnabled: boolean;
}
const DEFAULTS: WaSettings = {
  phoneNumberId: '',
  wabaId: '',
  accessToken: '',
  aiKey: '',
  appSecret: '',
  verifyToken: '',
  graphVersion: 'v23.0',
  templateInvite: 'hr_kyc_invite',
  templateSlip: 'hr_salary_ready',
  templateLang: 'en',
  owners: [],
  staffEnabled: false,
};

export async function getWa(): Promise<WaSettings> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  let s: WaSettings = DEFAULTS;
  try {
    s = { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    /* defaults */
  }
  if (!s.verifyToken) {
    s.verifyToken = crypto.randomBytes(16).toString('hex');
    await saveWa(s);
  }
  return s;
}
async function saveWa(s: WaSettings) {
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: JSON.stringify(s) }, update: { value: JSON.stringify(s) } });
}
async function hrContact(): Promise<string> {
  const row = await prisma.setting.findUnique({ where: { key: 'hr.settings' } });
  try {
    return (row && JSON.parse(row.value).contact) || '';
  } catch {
    return '';
  }
}

export const mobile10 = (s: string | null | undefined) => {
  const d = String(s || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

// "Today" in India, whatever the server's clock zone.
const istDate = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);

// --- Graph API ---------------------------------------------------------------
async function graph(s: WaSettings, path: string, init?: RequestInit) {
  // WA_GRAPH_BASE lets tests point at a local stand-in for Meta.
  const r = await fetch(`${process.env.WA_GRAPH_BASE || 'https://graph.facebook.com'}/${s.graphVersion}/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${s.accessToken}`, 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || `WhatsApp error ${r.status}`);
  return j;
}

async function logOut(phone: string, kind: string, body: string, who: string | null, employeeId: string | null, res: { id?: string; error?: string }) {
  await prisma.hrWaMessage.create({
    data: { direction: 'out', phone, kind, body: body.slice(0, 4000), who, employeeId, waId: res.id ?? null, status: res.error ? 'failed' : 'sent', error: res.error ?? null },
  });
}

export async function sendText(phone: string, body: string, who: string | null = null, employeeId: string | null = null) {
  const s = await getWa();
  try {
    const j = await graph(s, `${s.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: `91${phone}`, type: 'text', text: { body, preview_url: false } }),
    });
    await logOut(phone, 'text', body, who, employeeId, { id: j?.messages?.[0]?.id });
    return true;
  } catch (e) {
    await logOut(phone, 'text', body, who, employeeId, { error: (e as Error).message });
    return false;
  }
}

async function sendTemplate(phone: string, name: string, params: string[], who: string | null, employeeId: string | null) {
  const s = await getWa();
  const label = `[template ${name}] ${params.join(' | ')}`;
  try {
    const j = await graph(s, `${s.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: `91${phone}`,
        type: 'template',
        template: {
          name,
          language: { code: s.templateLang },
          components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
        },
      }),
    });
    await logOut(phone, 'template', label, who, employeeId, { id: j?.messages?.[0]?.id });
    return { ok: true as const };
  } catch (e) {
    await logOut(phone, 'template', label, who, employeeId, { error: (e as Error).message });
    return { ok: false as const, error: (e as Error).message };
  }
}

async function downloadMedia(s: WaSettings, mediaId: string): Promise<{ data: Buffer; mime: string }> {
  const meta = await graph(s, mediaId);
  const r = await fetch(meta.url, { headers: { authorization: `Bearer ${s.accessToken}` } });
  if (!r.ok) throw new Error(`Media download failed (${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024) throw new Error('File too large');
  return { data: buf, mime: meta.mime_type || r.headers.get('content-type') || 'application/octet-stream' };
}

// --- Messages shown to staff -----------------------------------------------------
const LANG_MENU =
  'Eurostar HR 👋\nPlease choose your language / भाषा चुनें / भाषा निवडा:\n\n1 – English\n2 – हिंदी\n3 – मराठी\n\nReply 1, 2 or 3.';

const P: Record<Lang, Record<string, string>> = {
  en: {
    selfie: 'Step 1 of 5: please send a *photo of yourself* (a selfie is fine).',
    id: 'Step 2 of 5: please send a photo of the *FRONT* of your *Aadhaar card*.',
    idback: 'Step 3 of 5: now send a photo of the *BACK* of your *Aadhaar card*.',
    cheque: 'Step 4 of 5: please send a photo of a *cheque* or your *passbook first page* (we read your bank details from it).',
    photoNeeded: 'Please send it as a *photo*.',
    rules: 'Step 5 of 5: please read the rules below and reply *I ACCEPT*.',
    acceptNeeded: 'Please reply *I ACCEPT* to accept the rules.',
    done: '✅ Thank you! Your registration is complete. HR will check your documents.',
    after: 'Thank you. For any salary question please call Anuj sir',
  },
  hi: {
    selfie: 'स्टेप 1/5: कृपया अपनी *फ़ोटो* भेजें (सेल्फ़ी चलेगी)।',
    id: 'स्टेप 2/5: कृपया अपने *आधार कार्ड* के *आगे (FRONT)* की फ़ोटो भेजें।',
    idback: 'स्टेप 3/5: अब *आधार कार्ड* के *पीछे (BACK)* की फ़ोटो भेजें।',
    cheque: 'स्टेप 4/5: कृपया *चेक* या *पासबुक के पहले पेज* की फ़ोटो भेजें (बैंक डिटेल उसी से ली जाएगी)।',
    photoNeeded: 'कृपया इसे *फ़ोटो* के रूप में भेजें।',
    rules: 'स्टेप 5/5: कृपया नीचे दिए नियम पढ़ें और *I ACCEPT* लिखकर जवाब दें।',
    acceptNeeded: 'नियम मानने के लिए कृपया *I ACCEPT* लिखें।',
    done: '✅ धन्यवाद! आपका रजिस्ट्रेशन पूरा हुआ। HR आपके डॉक्यूमेंट चेक करेगा।',
    after: 'धन्यवाद। सैलरी से जुड़े सवाल के लिए अनुज सर को कॉल करें',
  },
  mr: {
    selfie: 'स्टेप 1/5: कृपया तुमचा *फोटो* पाठवा (सेल्फी चालेल).',
    id: 'स्टेप 2/5: कृपया तुमच्या *आधार कार्ड*च्या *पुढच्या बाजूचा (FRONT)* फोटो पाठवा.',
    idback: 'स्टेप 3/5: आता *आधार कार्ड*च्या *मागच्या बाजूचा (BACK)* फोटो पाठवा.',
    cheque: 'स्टेप 4/5: कृपया *चेक* किंवा *पासबुकच्या पहिल्या पानाचा* फोटो पाठवा (बँक तपशील त्यातून घेतला जाईल).',
    photoNeeded: 'कृपया हे *फोटो* म्हणून पाठवा.',
    rules: 'स्टेप 5/5: कृपया खालील नियम वाचा आणि *I ACCEPT* असे उत्तर द्या.',
    acceptNeeded: 'नियम स्वीकारण्यासाठी कृपया *I ACCEPT* असे लिहा.',
    done: '✅ धन्यवाद! तुमची नोंदणी पूर्ण झाली. HR तुमची कागदपत्रे तपासेल.',
    after: 'धन्यवाद. पगाराबद्दल काही प्रश्न असल्यास अनुज सरांना कॉल करा',
  },
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "18 dec", "dec 18", "18/12", "18-12-2026", "today", "tomorrow" → YYYY-MM-DD (IST)
export function parseDay(text: string, now = new Date()): string | null {
  const t = text.toLowerCase();
  const today = istDate(now);
  if (/\btoday\b|\baaj\b|आज/.test(t)) return today;
  if (/\btomorrow\b|\bkal\b|उद्या|कल/.test(t)) return istDate(new Date(now.getTime() + 864e5));
  let d: number | null = null;
  let m: number | null = null;
  let y: number | null = null;
  let mm = /(\d{1,2})\s*(?:st|nd|rd|th)?\s*([a-z]{3})[a-z]*(?:\s+(\d{4}))?/.exec(t) || null;
  if (mm && MONTHS.includes(mm[2])) {
    d = +mm[1];
    m = MONTHS.indexOf(mm[2]) + 1;
    y = mm[3] ? +mm[3] : null;
  } else {
    mm = /([a-z]{3})[a-z]*\s+(\d{1,2})(?:\s+(\d{4}))?/.exec(t);
    if (mm && MONTHS.includes(mm[1])) {
      d = +mm[2];
      m = MONTHS.indexOf(mm[1]) + 1;
      y = mm[3] ? +mm[3] : null;
    } else {
      mm = /(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/.exec(t);
      if (mm) {
        d = +mm[1];
        m = +mm[2];
        y = mm[3] ? (mm[3].length === 2 ? 2000 + +mm[3] : +mm[3]) : null;
      }
    }
  }
  if (!d || !m || m > 12 || d > 31) return null;
  if (!y) {
    y = +today.slice(0, 4);
    const cand = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    // A date more than two months in the past means next year (e.g. "2 jan" said in December).
    if (cand < istDate(new Date(now.getTime() - 60 * 864e5))) y++;
  }
  const out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isNaN(new Date(`${out}T00:00:00Z`).getTime()) ? null : out;
}

const prettyDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// --- Incoming message handling ---------------------------------------------------
interface InMsg {
  from: string; // 10 digits
  id: string;
  type: string;
  text: string;
  mediaId?: string;
  mime?: string;
}

async function handleOwner(owner: Owner, m: InMsg) {
  const t = m.text.toLowerCase();
  if (owner.canInstruct && /holiday|छुट्टी|सुट्टी/.test(t)) {
    const date = parseDay(t);
    if (!date) return sendText(m.from, 'Please include the date, e.g. "18 Dec holiday" or "holiday tomorrow".', owner.name);
    if (/\b(cancel|no|remove)\b/.test(t)) {
      await prisma.hrHoliday.delete({ where: { date } }).catch(() => null);
      return sendText(m.from, `✅ Holiday removed: ${prettyDate(date)}.`, owner.name);
    }
    await prisma.hrHoliday.upsert({ where: { date }, create: { date, name: `Declared by ${owner.name}` }, update: {} });
    return sendText(m.from, `✅ Holiday added: ${prettyDate(date)}. It is paid for everyone.`, owner.name);
  }
  if (/\blate\b|लेट|उशीर/.test(t)) {
    const date = parseDay(t) || istDate();
    await prisma.hrOwnerLateDay.upsert({ where: { date }, create: { date, owner: owner.name }, update: { owner: owner.name } });
    return sendText(m.from, `✅ Noted: ${prettyDate(date)} is an owner-late day. Nobody's late arrival is cut that day.`, owner.name);
  }
  if (!owner.canInstruct && /holiday|छुट्टी|सुट्टी/i.test(t)) {
    return sendText(m.from, 'Only Anuj or Arun can declare a holiday.', owner.name);
  }
  return sendText(
    m.from,
    owner.canInstruct
      ? 'Eurostar HR commands:\n• "late today"\n• "18 Dec holiday"\n• "cancel holiday 18 Dec"'
      : 'Eurostar HR: send "late today" when you are late, so staff are not cut for coming late.',
    owner.name
  );
}

const REJECT: Record<Lang, Record<RejectReason, string>> = {
  en: {
    wrong_document: '❌ This is not the right document.',
    not_a_document: '❌ This photo does not show the document.',
    blurry: '❌ The photo is blurry. Please hold the phone steady.',
    cut_off: '❌ Part of it is cut off. The whole card/page must be in the photo.',
    too_dark: '❌ The photo is too dark. Please take it in good light.',
    glare: '❌ Light reflection is hiding the details. Please take it without glare.',
    no_face: '❌ Your face is not clearly visible.',
    other: '❌ This photo cannot be accepted.',
  },
  hi: {
    wrong_document: '❌ यह सही डॉक्यूमेंट नहीं है।',
    not_a_document: '❌ इस फ़ोटो में डॉक्यूमेंट नहीं दिख रहा।',
    blurry: '❌ फ़ोटो धुंधली है। फ़ोन स्थिर रखकर फ़ोटो लें।',
    cut_off: '❌ फ़ोटो में कुछ हिस्सा कटा है। पूरा कार्ड/पेज फ़ोटो में आना चाहिए।',
    too_dark: '❌ फ़ोटो बहुत अंधेरी है। अच्छी रोशनी में फ़ोटो लें।',
    glare: '❌ रोशनी की चमक से डिटेल नहीं दिख रही। बिना चमक के फ़ोटो लें।',
    no_face: '❌ आपका चेहरा साफ़ नहीं दिख रहा।',
    other: '❌ यह फ़ोटो स्वीकार नहीं की जा सकती।',
  },
  mr: {
    wrong_document: '❌ हे योग्य कागदपत्र नाही.',
    not_a_document: '❌ या फोटोमध्ये कागदपत्र दिसत नाही.',
    blurry: '❌ फोटो अस्पष्ट आहे. फोन स्थिर धरून फोटो काढा.',
    cut_off: '❌ फोटोमध्ये काही भाग कापला आहे. संपूर्ण कार्ड/पान फोटोमध्ये आले पाहिजे.',
    too_dark: '❌ फोटो खूप अंधारात आहे. चांगल्या प्रकाशात फोटो काढा.',
    glare: '❌ प्रकाशाच्या चमकेमुळे तपशील दिसत नाहीत. चमक न येता फोटो काढा.',
    no_face: '❌ तुमचा चेहरा स्पष्ट दिसत नाही.',
    other: '❌ हा फोटो स्वीकारता येत नाही.',
  },
};
const SEND_AGAIN: Record<Lang, string> = { en: 'Please send it again:', hi: 'कृपया फिर से भेजें:', mr: 'कृपया पुन्हा पाठवा:' };
const HELP_AFTER: Record<Lang, string> = {
  en: 'Having trouble? Call Anuj Bhaiya',
  hi: 'परेशानी हो रही है? अनुज भैया को कॉल करें',
  mr: 'अडचण येत आहे? अनुज भैयांना कॉल करा',
};

/** Download the photo, check it, and store it only if it is accepted. */
async function checkAndSaveDoc(s: WaSettings, employeeId: string, kind: KycKind, m: InMsg): Promise<{ docId: string | null; check: KycCheck }> {
  const f = await downloadMedia(s, m.mediaId!);
  const check = await checkKycPhoto(kind, f.data, f.mime, s.aiKey || process.env.ANTHROPIC_API_KEY || '');
  if (!check.ok) return { docId: null, check };
  const doc = await prisma.hrDocument.create({ data: { employeeId, kind, mime: f.mime, data: f.data, check: JSON.stringify(check) } });
  return { docId: doc.id, check };
}

async function handleStaff(emp: { id: string; name: string; dutyIn: string; dutyOut: string; language: string }, m: InMsg) {
  const s = await getWa();
  const contact = await hrContact();

  // A salary slip waiting for this person's reply goes first.
  const pending = await prisma.hrSlipDelivery.findFirst({ where: { employeeId: emp.id, sentAt: null, invitedAt: { not: null } }, orderBy: { month: 'desc' } });
  if (pending) {
    if (await sendText(m.from, pending.text, emp.name, emp.id)) {
      await prisma.hrSlipDelivery.update({ where: { id: pending.id }, data: { sentAt: new Date() } });
    }
    return;
  }

  const kyc = await prisma.hrKyc.upsert({ where: { employeeId: emp.id }, create: { employeeId: emp.id }, update: {} });
  const lang = ((kyc.language || emp.language || 'en') as Lang) in P ? ((kyc.language || emp.language || 'en') as Lang) : 'en';
  const p = P[lang];
  const isPhoto = (m.type === 'image' || m.type === 'document') && !!m.mediaId;

  switch (kyc.step) {
    case 'lang': {
      const t = m.text.trim().toLowerCase();
      const pick: Lang | null = /^1\b|english/.test(t) ? 'en' : /^2\b|hindi|हिंदी/.test(t) ? 'hi' : /^3\b|marathi|मराठी/.test(t) ? 'mr' : null;
      if (!pick) return sendText(m.from, LANG_MENU, emp.name, emp.id);
      await prisma.hrKyc.update({ where: { employeeId: emp.id }, data: { language: pick, step: 'selfie' } });
      await prisma.hrEmployee.update({ where: { id: emp.id }, data: { language: pick } });
      return sendText(m.from, P[pick].selfie, emp.name, emp.id);
    }
    case 'selfie':
    case 'id':
    case 'idback':
    case 'cheque': {
      if (!isPhoto) return sendText(m.from, `${p.photoNeeded}\n\n${p[kyc.step]}`, emp.name, emp.id);
      const step = kyc.step as KycKind;
      const { docId, check } = await checkAndSaveDoc(s, emp.id, step, m);
      if (!docId) {
        // Not accepted: say why, ask for the same photo again (as many times as needed).
        const tries = await prisma.hrWaMessage.count({
          where: { employeeId: emp.id, direction: 'out', body: { startsWith: '❌' }, createdAt: { gt: new Date(Date.now() - 6 * 3600e3) } },
        });
        const help = tries >= 2 && contact ? `\n\n${HELP_AFTER[lang]}: ${contact}` : '';
        return sendText(m.from, `${REJECT[lang][check.reason ?? 'other']}\n${SEND_AGAIN[lang]}\n\n${p[step]}${help}`, emp.name, emp.id);
      }
      const next = ({ selfie: 'id', id: 'idback', idback: 'cheque', cheque: 'rules' } as const)[step];
      const field = ({ selfie: 'selfieDocId', id: 'idDocId', idback: 'idBackDocId', cheque: 'chequeDocId' } as const)[step];
      await prisma.hrKyc.update({ where: { employeeId: emp.id }, data: { step: next, [field]: docId } });
      if (next === 'rules') {
        await sendText(m.from, p.rules, emp.name, emp.id);
        return sendText(m.from, rulesText(lang, emp.dutyIn, emp.dutyOut, contact), emp.name, emp.id);
      }
      return sendText(m.from, p[next], emp.name, emp.id);
    }
    case 'rules': {
      if (!/\b(i\s*)?accept(ed)?\b/i.test(m.text)) return sendText(m.from, p.acceptNeeded, emp.name, emp.id);
      await prisma.hrKyc.update({
        where: { employeeId: emp.id },
        data: { step: 'done', rulesAcceptedAt: new Date(), rulesText: rulesText(lang, emp.dutyIn, emp.dutyOut, contact) },
      });
      return sendText(m.from, p.done, emp.name, emp.id);
    }
    default:
      return sendText(m.from, `${p.after}${contact ? `: ${contact}` : '.'}`, emp.name, emp.id);
  }
}

function verifySignature(req: Request, appSecret: string): boolean {
  const sig = String(req.headers['x-hub-signature-256'] || '');
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!appSecret || !sig.startsWith('sha256=') || !raw) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(raw).digest('hex');
  const a = Buffer.from(sig.slice(7), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// What the webhook last saw, so the owner can tell whether Meta is reaching us.
const DIAG_KEY = 'hr.whatsapp.diag';
interface Diag {
  lastHandshakeAt?: string;
  lastPostAt?: string;
  lastPostResult?: string; // accepted | bad-signature
  lastPhoneNumberIds?: string[];
  lastMessageFrom?: string;
  lastMessageHandled?: string; // owner | staff | ignored (unknown sender) | ignored (other number)
}
async function noteDiag(patch: Diag) {
  try {
    const row = await prisma.setting.findUnique({ where: { key: DIAG_KEY } });
    const cur: Diag = row ? JSON.parse(row.value) : {};
    const next = JSON.stringify({ ...cur, ...patch });
    await prisma.setting.upsert({ where: { key: DIAG_KEY }, create: { key: DIAG_KEY, value: next }, update: { value: next } });
  } catch {
    /* diagnostics must never break the webhook */
  }
}

export const whatsappWebhookRouter = Router();

// Meta's one-time handshake when the webhook URL is saved.
whatsappWebhookRouter.get(
  '/webhook',
  asyncHandler(async (req, res) => {
    const s = await getWa();
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === s.verifyToken) {
      await noteDiag({ lastHandshakeAt: new Date().toISOString() });
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    }
    return res.sendStatus(403);
  })
);

whatsappWebhookRouter.post(
  '/webhook',
  asyncHandler(async (req, res) => {
    const s = await getWa();
    if (!verifySignature(req, s.appSecret)) {
      await noteDiag({ lastPostAt: new Date().toISOString(), lastPostResult: 'bad-signature (check the App secret)' });
      return res.sendStatus(401);
    }
    const ids = new Set<string>();
    for (const en of req.body?.entry ?? []) for (const c of en?.changes ?? []) if (c?.value?.metadata?.phone_number_id) ids.add(String(c.value.metadata.phone_number_id));
    await noteDiag({ lastPostAt: new Date().toISOString(), lastPostResult: 'accepted', lastPhoneNumberIds: [...ids] });
    res.sendStatus(200); // acknowledge at once; Meta retries slow replies

    const owners = new Map(s.owners.map((o) => [mobile10(o.mobile), o]));
    for (const entry of req.body?.entry ?? []) {
      for (const ch of entry?.changes ?? []) {
        const v = ch?.value ?? {};
        // The business account has other numbers: handle only the HR one.
        if (String(v?.metadata?.phone_number_id ?? '') !== s.phoneNumberId) {
          if ((v.messages ?? []).length) await noteDiag({ lastMessageHandled: `ignored (sent to another number, ID ${v?.metadata?.phone_number_id})` });
          continue;
        }

        for (const st of v.statuses ?? []) {
          if (st?.id) await prisma.hrWaMessage.updateMany({ where: { waId: st.id }, data: { status: st.status, error: st.errors?.[0]?.title ?? undefined } }).catch(() => null);
        }
        for (const raw of v.messages ?? []) {
          const from = mobile10(raw.from);
          const m: InMsg = {
            from,
            id: raw.id,
            type: raw.type,
            text: raw.text?.body ?? raw.button?.text ?? raw.interactive?.button_reply?.title ?? raw.image?.caption ?? raw.document?.caption ?? '',
            mediaId: raw.image?.id ?? raw.document?.id,
            mime: raw.image?.mime_type ?? raw.document?.mime_type,
          };
          // On this number (Eurostar Social) the team is answered only by HR;
          // Eurostar Social ignores team numbers (parcel slips go to the parcel
          // desk number, which HR never reads).
          const owner = owners.get(from);
          const emp = owner || !s.staffEnabled ? null : await prisma.hrEmployee.findFirst({ where: { active: true, mobile: { endsWith: from } } });
          await noteDiag({ lastMessageFrom: `••${from.slice(-4)}`, lastMessageHandled: owner ? `owner (${owner.name})` : emp ? 'staff' : s.staffEnabled ? 'ignored (not a staff/owner number)' : 'ignored (not an owner; staff handling is off on this shared number)' });
          if (!owner && !emp) continue; // not staff/owner → not ours, not stored

          try {
            await prisma.hrWaMessage.create({
              data: {
                direction: 'in',
                phone: from,
                employeeId: emp?.id ?? null,
                who: owner?.name ?? emp?.name ?? null,
                kind: m.mediaId ? m.type : m.type === 'text' ? 'text' : 'other',
                body: m.text.slice(0, 4000) || (m.mediaId ? `[${m.type}]` : `[${m.type}]`),
                waId: m.id,
              },
            });
            if (owner) await handleOwner(owner, m);
            else if (emp) await handleStaff(emp, m);
          } catch (e) {
            console.error('[whatsapp] handling failed', (e as Error).message);
          }
        }
      }
    }
  })
);

// --- Owner-only admin API ----------------------------------------------------------
export const hrWhatsappRouter = Router();
hrWhatsappRouter.use(authenticate, requireRole('admin'));

const publicView = (s: WaSettings) => ({
  phoneNumberId: s.phoneNumberId,
  wabaId: s.wabaId,
  hasAccessToken: !!s.accessToken,
  hasAppSecret: !!s.appSecret,
  hasAiKey: !!(s.aiKey || process.env.ANTHROPIC_API_KEY),
  verifyToken: s.verifyToken,
  graphVersion: s.graphVersion,
  templateInvite: s.templateInvite,
  templateSlip: s.templateSlip,
  templateLang: s.templateLang,
  owners: s.owners,
  staffEnabled: s.staffEnabled,
});

hrWhatsappRouter.get('/settings', asyncHandler(async (_req, res) => ok(res, publicView(await getWa()))));

hrWhatsappRouter.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const p = z
      .object({
        phoneNumberId: z.string().regex(/^\d*$/).optional(),
        wabaId: z.string().regex(/^\d*$/).optional(),
        // blank = keep. Meta tokens are long (100+ chars); a short value is
        // almost always a browser auto-filling the admin password here.
        accessToken: z.string().max(2000).refine((v) => v === '' || v.trim().length >= 60, 'That is not a Meta access token (too short)').optional(),
        aiKey: z.string().max(300).refine((v) => v === '' || /^sk-ant-/.test(v.trim()), 'That does not look like a Claude API key (starts with sk-ant-)').optional(), // blank = keep
        appSecret: z.string().max(200).refine((v) => v === '' || /^[a-f0-9]{32}$/i.test(v.trim()), 'App secret should be 32 letters/digits from Meta App settings → Basic').optional(), // blank = keep
        graphVersion: z.string().regex(/^v\d+\.\d+$/).optional(),
        templateInvite: z.string().max(60).optional(),
        templateSlip: z.string().max(60).optional(),
        templateLang: z.string().max(10).optional(),
        staffEnabled: z.boolean().optional(),
        owners: z
          .array(z.object({ name: z.string().min(1).max(40), mobile: z.string(), canInstruct: z.boolean() }))
          .max(20)
          .optional(),
      })
      .safeParse(req.body);
    if (!p.success) return fail(res, 400, `${p.error.issues[0].path.join('.')}: ${p.error.issues[0].message}`);
    const cur = await getWa();
    const { accessToken, appSecret, aiKey, owners, ...rest } = p.data;
    const next: WaSettings = {
      ...cur,
      ...rest,
      ...(accessToken ? { accessToken: accessToken.trim() } : {}),
      ...(appSecret ? { appSecret: appSecret.trim() } : {}),
      ...(aiKey ? { aiKey: aiKey.trim() } : {}),
      ...(owners ? { owners: owners.map((o) => ({ ...o, mobile: mobile10(o.mobile) })).filter((o) => o.mobile) } : {}),
    };
    await saveWa(next);
    return ok(res, publicView(next));
  })
);

hrWhatsappRouter.get(
  '/messages',
  asyncHandler(async (_req, res) => ok(res, await prisma.hrWaMessage.findMany({ orderBy: { createdAt: 'desc' }, take: 300 })))
);

// Invite staff to start KYC (template, because they have not written to us yet).
hrWhatsappRouter.post(
  '/invite',
  asyncHandler(async (req, res) => {
    const ids = z.array(z.string()).max(200).safeParse(req.body?.employeeIds);
    if (!ids.success) return fail(res, 400, 'employeeIds must be a list');
    const s = await getWa();
    if (!s.phoneNumberId || !s.accessToken) return fail(res, 400, 'Connect WhatsApp in HR → WhatsApp settings first');
    if (!s.staffEnabled) return fail(res, 400, 'Staff messaging is switched off on this WhatsApp number (it is shared with the parcel desk)');
    const emps = await prisma.hrEmployee.findMany({ where: { id: { in: ids.data }, active: true } });
    const results = [];
    for (const e of emps) {
      const phone = mobile10(e.mobile);
      if (!phone) {
        results.push({ name: e.name, ok: false, error: 'no mobile number' });
        continue;
      }
      await prisma.hrKyc.upsert({ where: { employeeId: e.id }, create: { employeeId: e.id }, update: {} });
      const r = await sendTemplate(phone, s.templateInvite, [e.name.split(' ')[0]], e.name, e.id);
      results.push({ name: e.name, ...r });
    }
    return ok(res, results);
  })
);

// KYC status for everyone.
hrWhatsappRouter.get(
  '/kyc',
  asyncHandler(async (_req, res) => {
    const [emps, kyc] = await Promise.all([
      prisma.hrEmployee.findMany({ where: { active: true }, orderBy: { code: 'asc' } }),
      prisma.hrKyc.findMany(),
    ]);
    const by = new Map(kyc.map((k) => [k.employeeId, k]));
    const docIds = kyc.flatMap((k) => [k.selfieDocId, k.idDocId, k.idBackDocId, k.chequeDocId]).filter((x): x is string => !!x);
    const checks = new Map(
      (await prisma.hrDocument.findMany({ where: { id: { in: docIds } }, select: { id: true, check: true } })).map((d) => {
        let c: unknown = null;
        try {
          c = d.check ? JSON.parse(d.check) : null;
        } catch {
          /* none */
        }
        return [d.id, c];
      })
    );
    const chk = (id: string | null | undefined) => (id ? checks.get(id) ?? null : null);
    return ok(
      res,
      emps.map((e) => {
        const k = by.get(e.id);
        return {
          employeeId: e.id,
          code: e.code,
          name: e.name,
          mobile: e.mobile,
          bankHolder: e.bankHolder,
          bankAccount: e.bankAccount,
          ifsc: e.ifsc,
          step: k?.step ?? 'not started',
          language: k?.language ?? null,
          selfieDocId: k?.selfieDocId ?? null,
          idDocId: k?.idDocId ?? null,
          idBackDocId: k?.idBackDocId ?? null,
          checks: { selfie: chk(k?.selfieDocId), id: chk(k?.idDocId), idback: chk(k?.idBackDocId), cheque: chk(k?.chequeDocId) },
          chequeDocId: k?.chequeDocId ?? null,
          rulesAcceptedAt: k?.rulesAcceptedAt ?? null,
          verifiedAt: k?.verifiedAt ?? null,
        };
      })
    );
  })
);

hrWhatsappRouter.get(
  '/doc/:id',
  asyncHandler(async (req, res) => {
    const d = await prisma.hrDocument.findUnique({ where: { id: req.params.id } });
    if (!d) return fail(res, 404, 'Not found');
    res.setHeader('Content-Type', d.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(Buffer.from(d.data));
  })
);

hrWhatsappRouter.post(
  '/kyc/:employeeId/verify',
  asyncHandler(async (req, res) => {
    const k = await prisma.hrKyc.update({ where: { employeeId: req.params.employeeId }, data: { verifiedAt: req.body?.verified === false ? null : new Date() } }).catch(() => null);
    return k ? ok(res, k) : fail(res, 404, 'No KYC record');
  })
);

// Delete someone's KYC completely (photos, acceptance) so they start fresh.
hrWhatsappRouter.delete(
  '/kyc/:employeeId',
  asyncHandler(async (req, res) => {
    const id = req.params.employeeId;
    const docs = await prisma.hrDocument.deleteMany({ where: { employeeId: id } });
    await prisma.hrKyc.deleteMany({ where: { employeeId: id } });
    return ok(res, { ok: true, photosDeleted: docs.count });
  })
);

// Restart someone's KYC (e.g. a blurred photo).
hrWhatsappRouter.post(
  '/kyc/:employeeId/restart',
  asyncHandler(async (req, res) => {
    await prisma.hrKyc.upsert({
      where: { employeeId: req.params.employeeId },
      create: { employeeId: req.params.employeeId },
      update: { step: 'selfie', verifiedAt: null },
    });
    return ok(res, { ok: true });
  })
);

// Send the month's salary slips: a template invites each person, and their
// reply (any message) delivers the full slip.
export async function queueSlips(month: string, slips: { employeeId: string; text: string }[]) {
  const s = await getWa();
  if (!s.phoneNumberId || !s.accessToken) throw new Error('Connect WhatsApp in HR → WhatsApp settings first');
  if (!s.staffEnabled) throw new Error('Staff messaging is switched off on this WhatsApp number (it is shared with the parcel desk)');
  const [y, mo] = month.split('-').map(Number);
  const monthLabel = new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const results = [];
  for (const sl of slips) {
    const e = await prisma.hrEmployee.findUnique({ where: { id: sl.employeeId } });
    const phone = mobile10(e?.mobile);
    if (!e || !phone) {
      results.push({ name: e?.name ?? sl.employeeId, ok: false, error: 'no mobile number' });
      continue;
    }
    await prisma.hrSlipDelivery.upsert({
      where: { month_employeeId: { month, employeeId: e.id } },
      create: { month, employeeId: e.id, text: sl.text },
      update: { text: sl.text, sentAt: null },
    });
    const r = await sendTemplate(phone, s.templateSlip, [e.name.split(' ')[0], monthLabel], e.name, e.id);
    if (r.ok) await prisma.hrSlipDelivery.update({ where: { month_employeeId: { month, employeeId: e.id } }, data: { invitedAt: new Date() } });
    results.push({ name: e.name, ...r });
  }
  return results;
}

hrWhatsappRouter.get(
  '/slips/:month',
  asyncHandler(async (req, res) => {
    const rows = await prisma.hrSlipDelivery.findMany({ where: { month: req.params.month } });
    return ok(res, rows.map((r) => ({ employeeId: r.employeeId, invitedAt: r.invitedAt, sentAt: r.sentAt })));
  })
);

// "Check connection": test the token, make sure the app is subscribed to the
// WhatsApp Business Account (so Meta forwards messages), report what the
// webhook last saw.
hrWhatsappRouter.post(
  '/check',
  asyncHandler(async (_req, res) => {
    const s = await getWa();
    const out: { step: string; ok: boolean; detail: string }[] = [];
    if (!s.accessToken) out.push({ step: 'Access token', ok: false, detail: 'Not saved yet' });
    else {
      try {
        const p = await graph(s, `${s.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
        out.push({ step: 'Access token + phone number', ok: true, detail: `${p.display_phone_number} · ${p.verified_name} · quality ${p.quality_rating ?? '?'}` });
        // A webhook override on the number/account sends its messages to ONE
        // URL only (e.g. another system), so this app would never see them.
        try {
          const w = await graph(s, `${s.phoneNumberId}?fields=webhook_configuration`);
          const wc = w?.webhook_configuration ?? {};
          const ours = 'eurostargems.com/whatsapp/webhook';
          const target = wc.phone_number || wc.whatsapp_business_account || '';
          out.push({
            step: 'Webhook override on this number',
            ok: !target || String(target).includes(ours),
            detail: target
              ? `Messages for this number are sent ONLY to ${target}${String(target).includes(ours) ? '' : ' (another system). HR cannot receive them while this override is set.'}`
              : `None. Messages go to every connected app${wc.application ? ` (app URL: ${wc.application})` : ''}.`,
          });
        } catch (e) {
          out.push({ step: 'Webhook override on this number', ok: true, detail: `Could not read (${(e as Error).message})` });
        }
      } catch (e) {
        out.push({ step: 'Access token + phone number', ok: false, detail: (e as Error).message });
      }
      // Find the WhatsApp Business Account that owns this phone number, from
      // the accounts the token can manage (debug_token granular scopes).
      const ownsNumber = async (waba: string) => {
        try {
          const nums = await graph(s, `${waba}/phone_numbers?fields=id`);
          return (nums?.data ?? []).some((n: any) => String(n.id) === s.phoneNumberId);
        } catch {
          return false;
        }
      };
      let discover = '';
      if (!s.wabaId || !(await ownsNumber(s.wabaId))) {
        try {
          const dbg = await graph(s, `debug_token?input_token=${encodeURIComponent(s.accessToken)}`);
          const ids = new Set<string>();
          for (const g of dbg?.data?.granular_scopes ?? []) {
            if (String(g?.scope).startsWith('whatsapp_business')) for (const t of g?.target_ids ?? []) ids.add(String(t));
          }
          discover = ids.size ? `token can manage account(s) ${[...ids].join(', ')}, none holds this number` : 'token lists no WhatsApp accounts';
          for (const id of ids) {
            if (await ownsNumber(id)) {
              s.wabaId = id;
              await saveWa(s);
              break;
            }
          }
        } catch (e) {
          discover = `lookup failed: ${(e as Error).message}`;
        }
      }
      if (!s.wabaId || !(await ownsNumber(s.wabaId))) out.push({ step: 'App linked to WhatsApp account', ok: false, detail: `Could not find the WhatsApp account that holds this number (${discover || 'saved ID does not hold this number'}). Enter its ID above (Business settings → WhatsApp accounts) and check again.` });
      else {
        try {
          await graph(s, `${s.wabaId}/subscribed_apps`, { method: 'POST' });
          const list = await graph(s, `${s.wabaId}/subscribed_apps`);
          const names = (list?.data ?? []).map((a: any) => a?.whatsapp_business_api_data?.name || a?.name || a?.id).filter(Boolean);
          out.push({ step: 'App linked to WhatsApp account', ok: true, detail: `Account ${s.wabaId}. Apps receiving messages: ${names.join(', ') || '(list hidden)'}` });
        } catch (e) {
          out.push({ step: 'App linked to WhatsApp account', ok: false, detail: (e as Error).message });
        }
      }
    }
    out.push({ step: 'App secret', ok: !!s.appSecret, detail: s.appSecret ? 'Saved' : 'Not saved yet' });
    {
      const key = s.aiKey || process.env.ANTHROPIC_API_KEY || '';
      if (!key) out.push({ step: 'AI photo check (KYC)', ok: false, detail: 'Off: add a Claude API key above, or photos are accepted unchecked' });
      else {
        // A real test: a tiny blank image must come back checked (and rejected as no face).
        const blank = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PMQ0AAAwDoPo33UrYvQQckD4XAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAYHLAMpT0sIcNbcEAAAAAElFTkSuQmCC', 'base64');
        const t = await checkKycPhoto('selfie', blank, 'image/png', key);
        out.push({
          step: 'AI photo check (KYC)',
          ok: t.checked,
          detail: t.checked ? 'On and working: every KYC photo is checked before it is accepted' : `Key is set but the check failed: ${t.seen}`,
        });
      }
    }
    const row = await prisma.setting.findUnique({ where: { key: DIAG_KEY } });
    let d: Diag = {};
    try {
      d = row ? JSON.parse(row.value) : {};
    } catch {
      /* none */
    }
    const when = (t?: string) => (t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'never');
    out.push({ step: 'Webhook handshake (Verify and save)', ok: !!d.lastHandshakeAt, detail: d.lastHandshakeAt ? when(d.lastHandshakeAt) : 'not recorded since this check was added (fine if Meta showed it as saved)' });
    out.push({
      step: 'Last message from Meta',
      ok: d.lastPostResult === 'accepted',
      detail: `${when(d.lastPostAt)}${d.lastPostResult ? ` · ${d.lastPostResult}` : ''}${d.lastMessageHandled ? ` · ${d.lastMessageHandled}` : ''}`,
    });
    return ok(res, out);
  })
);
