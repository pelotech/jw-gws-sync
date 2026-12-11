/** Cookie-header bookkeeping for the webapp session. */

/** One `Set-Cookie` line; expired by `Max-Age<=0` or a past `Expires`. Null if malformed. */
export function parseSetCookie(line: string): {
  name: string;
  value: string;
  domain?: string;
  expired: boolean;
} | null {
  const [pair, ...attrs] = line.split(";");
  const eq = pair.indexOf("=");
  if (eq <= 0) return null;
  let domain: string | undefined;
  let expired = false;
  for (const attr of attrs) {
    const [key, value = ""] = attr.split("=");
    const k = key.trim().toLowerCase();
    if (k === "domain") domain = value.trim().replace(/^\./, "").toLowerCase();
    if (k === "max-age") expired ||= Number(value) <= 0;
    if (k === "expires") expired ||= Date.parse(value) <= Date.now();
  }
  return {
    name: pair.slice(0, eq).trim(),
    value: pair.slice(eq + 1).trim(),
    ...(domain ? { domain } : {}),
    expired,
  };
}

/**
 * Applies `Set-Cookie` lines to a `Cookie` header value: a cookie with the
 * same name is replaced in place, a new one is appended, and one expired by
 * `Max-Age=0` or a past `Expires` is removed.
 */
export function mergeCookies(
  cookieHeader: string,
  setCookies: string[],
): string {
  const jar = new Map<string, string>();
  for (const pair of cookieHeader.split(";")) {
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  for (const line of setCookies) {
    const cookie = parseSetCookie(line);
    if (!cookie) continue;
    if (cookie.expired) jar.delete(cookie.name);
    else jar.set(cookie.name, cookie.value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}
