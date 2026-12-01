// Webhook signatures (P6-06). Senders sign `<timestamp>.<raw body>` with HMAC-SHA256 using the
// trigger's secret and send:
//   X-TriggerX-Timestamp: <unix seconds>
//   X-TriggerX-Signature: sha256=<hex>
// The timestamp bounds replay of a captured request to the tolerance window.
// The header names keeps the TriggerX name for compatibility (docs/REBRAND.md): external senders already sign with them.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-triggerx-signature';
export const TIMESTAMP_HEADER = 'x-triggerx-timestamp';
export const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;

/** 256-bit random value, URL-safe (webhook URL tokens and signing secrets). */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function signWebhookBody(secret: string, timestamp: number, body: Buffer | string): string {
  const mac = createHmac('sha256', secret);
  mac.update(`${timestamp}.`);
  mac.update(body);
  return `sha256=${mac.digest('hex')}`;
}

export type SignatureCheck =
  { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'expired' | 'mismatch'; message: string };

export function verifyWebhookSignature(input: {
  secret: string;
  body: Buffer | string;
  signature: string | undefined;
  timestamp: string | undefined;
  now: Date;
  toleranceSeconds?: number;
}): SignatureCheck {
  if (!input.signature || !input.timestamp) {
    return {
      ok: false,
      reason: 'missing',
      message: `Send ${SIGNATURE_HEADER} and ${TIMESTAMP_HEADER} headers`,
    };
  }
  const ts = Number(input.timestamp);
  if (!/^\d{9,12}$/.test(input.timestamp) || !Number.isSafeInteger(ts)) {
    return { ok: false, reason: 'malformed', message: `${TIMESTAMP_HEADER} must be a Unix time in seconds` };
  }
  const tolerance = input.toleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  if (Math.abs(input.now.getTime() / 1000 - ts) > tolerance) {
    return { ok: false, reason: 'expired', message: 'The signature timestamp is too old or in the future' };
  }
  if (!/^sha256=[0-9a-f]{64}$/i.test(input.signature)) {
    return { ok: false, reason: 'malformed', message: `${SIGNATURE_HEADER} must look like "sha256=<hex>"` };
  }
  const expected = Buffer.from(signWebhookBody(input.secret, ts, input.body).toLowerCase());
  const received = Buffer.from(input.signature.toLowerCase());
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: 'mismatch', message: 'The signature does not match' };
  }
  return { ok: true };
}
