/** HTTP Basic auth in front of the admin page and its actions */

import { createHash, timingSafeEqual } from "node:crypto";
import type { RouteHandler } from "./server.ts";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Answers 401 unless the request carries `username:password`; passes it on
 * otherwise. The Justworks webhook is exempt: it checks its own signature.
 */
export function createBasicAuth(
  username: string,
  password: string,
): RouteHandler {
  const expected = digest(`${username}:${password}`);
  return async (req) => {
    if (new URL(req.url).pathname.startsWith("/webhooks/")) return null;
    const header = req.headers.get("authorization") ?? "";
    const given = header.startsWith("Basic ")
      ? Buffer.from(header.slice(6), "base64").toString()
      : "";
    // Hashing first gives equal lengths for a constant-time compare.
    if (timingSafeEqual(digest(given), expected)) return null;
    return new Response("Sign in to see the admin page", {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="jw-gws-sync", charset="UTF-8"',
      },
    });
  };
}

/**
 * Refuses a POST (or other write) that a browser sent from another site:
 * browsers attach saved Basic credentials to it, so auth alone can't stop it.
 * Requests without browser headers, like the Justworks webhook, pass.
 */
export const rejectCrossSite: RouteHandler = async (req) => {
  if (req.method === "GET" || req.method === "HEAD") return null;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const crossSite =
    (site !== null && site !== "same-origin" && site !== "none") ||
    // The URL is always localhost here (server.ts), so compare with Host.
    (origin !== null && new URL(origin).host !== req.headers.get("host"));
  return crossSite
    ? new Response("Cross-site request refused", { status: 403 })
    : null;
};
