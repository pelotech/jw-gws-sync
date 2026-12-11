/** Cookie-header bookkeeping for the webapp session. */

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
    const [pair, ...attrs] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const expired = attrs.some((a) => {
      const [key, value = ""] = a.split("=");
      const k = key.trim().toLowerCase();
      if (k === "max-age") return Number(value) <= 0;
      if (k === "expires") return Date.parse(value) <= Date.now();
      return false;
    });
    if (expired) jar.delete(name);
    else jar.set(name, pair.slice(eq + 1).trim());
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}
