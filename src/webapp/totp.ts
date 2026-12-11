/** RFC 6238 TOTP (HMAC-SHA1, 30 s steps, 6 digits), as Google Authenticator uses. */

import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The current code for a base32 setup key (spaces, case and `=` padding ignored). */
export function totp(secret: string, now = Date.now()): string {
  let bits = "";
  for (const ch of secret.toUpperCase().replace(/[\s=]/g, "")) {
    const value = BASE32.indexOf(ch);
    if (value < 0) throw new Error("TOTP secret is not base32");
    bits += value.toString(2).padStart(5, "0");
  }
  const key = Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}
