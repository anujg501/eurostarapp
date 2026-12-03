// Checks each KYC photo a staff member sends on WhatsApp, before it is accepted:
// is it the right document, and is it clear enough to read? For a cheque or
// passbook it also reads the bank details, so the owner only has to confirm.
import Anthropic from '@anthropic-ai/sdk';

export type KycKind = 'selfie' | 'id' | 'idback' | 'cheque';

export type RejectReason =
  | 'wrong_document' // a different document (e.g. Aadhaar back when the front was asked)
  | 'not_a_document' // a random picture, screenshot, etc.
  | 'blurry'
  | 'cut_off' // part of the card/cheque is outside the photo
  | 'too_dark'
  | 'glare' // light reflection hides the details
  | 'no_face' // selfie without a clear face
  | 'other';

const REASONS = ['wrong_document', 'not_a_document', 'blurry', 'cut_off', 'too_dark', 'glare', 'no_face', 'other'] as const;

export interface KycCheck {
  ok: boolean;
  checked: boolean; // false = AI not available; accepted for manual review
  seen: string; // what the photo shows, in a few words (English, for the owner)
  reason: RejectReason | null;
  nameOnDocument: string | null;
  bank: { holder: string | null; account: string | null; ifsc: string | null; bankName: string | null } | null;
}

const WHAT: Record<KycKind, string> = {
  selfie:
    "a photo of the person's face (a selfie). Accept if one real person's face is clearly visible. Reject photos of documents, screens, groups or no face.",
  id: 'the FRONT side of an Indian Aadhaar card (it has the photo, name, date of birth, gender and the 12-digit Aadhaar number). A PAN card is also acceptable here. Reject the BACK side of the Aadhaar (address and QR code) as wrong_document.',
  idback:
    'the BACK side of an Indian Aadhaar card (it has the address and usually a QR code). Reject the FRONT side (photo, date of birth) as wrong_document.',
  cheque:
    'EITHER a bank cheque (or cancelled cheque) OR the first page / details page of a bank passbook. Both are equally acceptable - many staff have no cheque book. Accept it if the account holder name and the account number are clearly readable; the IFSC code is often printed on the passbook but older passbooks may not show it - if it is missing, still accept (ok = true) and return ifsc as null. Reject Aadhaar/PAN cards, passbook pages with only transactions and no account details, or anything else as wrong_document. Read the account number and IFSC exactly, digit by digit; ignore handwriting and stamps when reading numbers unless they are the only source.',
};

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'seen', 'reason', 'name_on_document', 'account_holder', 'account_number', 'ifsc', 'bank_name'],
  properties: {
    ok: { type: 'boolean', description: 'true only if this is the requested document and every important detail is clearly readable' },
    seen: { type: 'string', description: 'what the photo actually shows, in at most 8 words' },
    reason: {
      type: 'string',
      description: 'one of: none, wrong_document, not_a_document, blurry, cut_off, too_dark, glare, no_face, other ("none" when ok is true)',
    },
    name_on_document: { type: ['string', 'null'], description: 'the person name printed on the document, if any' },
    account_holder: { type: ['string', 'null'], description: 'cheque/passbook only: account holder name' },
    account_number: { type: ['string', 'null'], description: 'cheque/passbook only: account number, digits only' },
    ifsc: { type: ['string', 'null'], description: 'cheque/passbook only: 11-character IFSC code' },
    bank_name: { type: ['string', 'null'], description: 'cheque/passbook only: bank name' },
  },
} as const;

const UNCHECKED = (why: string): KycCheck => ({ ok: true, checked: false, seen: why, reason: null, nameOnDocument: null, bank: null });

export async function checkKycPhoto(kind: KycKind, data: Buffer, mime: string, apiKey: string): Promise<KycCheck> {
  if (!apiKey) return UNCHECKED('not checked (no AI key set)');
  const isPdf = mime === 'application/pdf';
  const imageType = (['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const).find((t) => t === mime);
  if (!isPdf && !imageType) return { ok: false, checked: true, seen: `unsupported file (${mime})`, reason: 'not_a_document', nameOnDocument: null, bank: null };

  const client = new Anthropic({ apiKey, timeout: 60_000 });
  const media: Anthropic.Beta.BetaContentBlockParam = isPdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') } }
    : { type: 'image', source: { type: 'base64', media_type: imageType!, data: data.toString('base64') } };

  try {
    const res = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system:
        'You check staff KYC photos for an Indian employer. Be strict but fair: accept a photo only if it is the requested document and its key details (name, numbers) can be read without guessing. Ordinary phone photos with slight angle are fine.',
      messages: [
        {
          role: 'user',
          content: [media, { type: 'text', text: `The staff member was asked to send ${WHAT[kind]}\nCheck the photo.` }],
        },
      ],
    } as Anthropic.Beta.MessageCreateParamsNonStreaming);

    if (res.stop_reason === 'refusal') return UNCHECKED('not checked (AI declined)');
    const text = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text;
    if (!text) return UNCHECKED('not checked (no answer)');
    const j = JSON.parse(text);
    const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const account = clean(j.account_number)?.replace(/\D/g, '') || null;
    const ifsc = clean(j.ifsc)?.toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
    return {
      ok: !!j.ok,
      checked: true,
      seen: String(j.seen ?? '').slice(0, 120),
      reason: j.ok ? null : (REASONS as readonly string[]).includes(j.reason) ? (j.reason as RejectReason) : 'other',
      nameOnDocument: clean(j.name_on_document),
      bank:
        kind === 'cheque'
          ? { holder: clean(j.account_holder), account, ifsc: ifsc && /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) ? ifsc : ifsc, bankName: clean(j.bank_name) }
          : null,
    };
  } catch (e) {
    console.error('[kyc-vision]', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : (e as Error).message);
    const msg = e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : (e as Error).message;
    return UNCHECKED(`not checked (AI error: ${msg.slice(0, 300)})`);
  }
}
