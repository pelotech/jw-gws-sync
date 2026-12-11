/**
 * "Get an authenticator code" on the admin page: turns a Google Authenticator
 * setup key into the current code in the browser, for finishing an Okta
 * enrollment. The key stays in the page: no form posts it and nothing stores it.
 */

/** RFC 6238 (SHA-1, 30 s, 6 digits) with WebCrypto; the same maths as totp.ts. */
export const TOTP_FUNCTION = `async function totpCode(key, now) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of key.toUpperCase().replace(/[\\s=]/g, "")) {
    const value = alphabet.indexOf(ch);
    if (value < 0) throw new Error("not base32");
    bits += value.toString(2).padStart(5, "0");
  }
  const bytes = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 30000)));
  const hmac = await crypto.subtle.importKey(
    "raw", bytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, counter.buffer));
  const o = mac[19] & 15;
  const n = (((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1000000;
  return String(n).padStart(6, "0");
}`;

export const TOTP_TOOL = `<details>
        <summary>Get an authenticator code</summary>
        <p class="note">Paste a Google Authenticator setup key (from Okta's "Can't scan?") to see its current code, for example to finish enrolling the service's account. The key stays in this page: it isn't sent or saved.</p>
        <label for="totp-key">Setup key</label>
        <input id="totp-key" type="text" autocomplete="off" autocapitalize="off" spellcheck="false">
        <p class="totp-out" aria-live="polite"><span id="totp-code" class="code"></span> <span id="totp-left" class="note"></span></p>
      </details>
      <script>
${TOTP_FUNCTION}
const totpKey = document.getElementById("totp-key");
async function showTotp() {
  const code = document.getElementById("totp-code");
  const left = document.getElementById("totp-left");
  if (!totpKey.value.trim()) { code.textContent = ""; left.textContent = ""; return; }
  try {
    code.textContent = await totpCode(totpKey.value, Date.now());
    left.textContent = (30 - (Math.floor(Date.now() / 1000) % 30)) + " s left";
  } catch {
    code.textContent = "";
    left.textContent = "That isn't a setup key: it's letters A to Z and digits 2 to 7.";
  }
}
totpKey.addEventListener("input", showTotp);
setInterval(showTotp, 1000);
      </script>`;
