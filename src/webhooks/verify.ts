/** Justworks webhook signature: hex HMAC-SHA256 of the raw body, compared in constant time. */

import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhookSignature(
  payload: Uint8Array,
  signature: string,
  secret: string,
): boolean {
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
