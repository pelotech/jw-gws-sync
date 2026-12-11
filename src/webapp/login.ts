/**
 * Signs in to the Justworks webapp the way its sign-in page does: Okta's IDX
 * API (identify, then a password and/or authenticator-app challenge), then
 * the redirect back to the Justworks API, which sets the session cookies.
 *
 * The authenticator code comes from a TOTP secret when one is configured;
 * otherwise the sign-in pauses until an admin submits the code. Requests say
 * who they are (User-Agent jw-gws-sync); a bot check is reported, not worked
 * around. Nothing secret (password, code, cookies, Okta state) is logged.
 */

import type { Logger } from "../logger.ts";
import type { WebappSession } from "./store.ts";
import { totp } from "./totp.ts";

export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginError";
  }
}

export type SignedIn = {
  status: "signed-in";
  session: WebappSession;
};

export interface WebappLoginOptions {
  /** e.g. https://api.payroll.justworks.com */
  apiBaseUrl: string;
  username: string;
  password: string;
  /** Base32 authenticator setup key; without it a code is asked for. */
  totpSecret?: string;
  /** Needed only when the account sees several companies. */
  companyId?: string;
  logger: Logger;
  now?: () => number;
}

type Field = { name: string; value?: unknown; options?: Option[] };
type Option = { label: string; value?: { form?: { value?: Field[] } } };
type Remediation = { name: string; href: string; value?: Field[] };
type IdxState = {
  stateHandle?: string;
  success?: { href: string };
  remediation?: { value?: Remediation[] };
  messages?: { value?: { message: string }[] };
  currentAuthenticatorEnrollment?: { value?: { type?: string } };
  currentAuthenticator?: { value?: { type?: string } };
};

interface Pending {
  jar: CookieJar;
  href: string;
  stateHandle: string;
  expiresAt: number;
}

const USER_AGENT = "jw-gws-sync";
const CODE_TTL_MS = 5 * 60_000;
const IDX_HEADERS = {
  "Content-Type": "application/ion+json; okta-version=1.0.0",
  Accept: "application/ion+json; okta-version=1.0.0",
};
/** The API issues its session to the web app's own origin, as the browser sends it. */
const APP_HEADERS = {
  Accept: "application/json",
  Origin: "https://payroll.justworks.com",
  Referer: "https://payroll.justworks.com/",
};

/** Cookies per domain, as a browser keeps them across the sign-in redirects. */
class CookieJar {
  private cookies: {
    name: string;
    value: string;
    domain: string;
    hostOnly: boolean;
  }[] = [];

  store(url: URL, response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const domainAttr = attrs
        .map((a) => a.trim())
        .find((a) => a.toLowerCase().startsWith("domain="));
      const domain = domainAttr
        ? domainAttr.slice(7).replace(/^\./, "").toLowerCase()
        : url.hostname;
      this.cookies = this.cookies.filter(
        (c) => !(c.name === name && c.domain === domain),
      );
      const expired = attrs.some((a) => /^\s*max-age\s*=\s*(0|-)/i.test(a));
      if (!expired) {
        this.cookies.push({
          name,
          value: pair.slice(eq + 1).trim(),
          domain,
          hostOnly: !domainAttr,
        });
      }
    }
  }

  header(url: URL): string {
    return this.cookies
      .filter((c) =>
        c.hostOnly
          ? url.hostname === c.domain
          : url.hostname === c.domain || url.hostname.endsWith(`.${c.domain}`),
      )
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }
}

export class WebappLogin {
  private readonly opts: WebappLoginOptions;
  private readonly now: () => number;
  private waiting?: Pending;

  constructor(opts: WebappLoginOptions) {
    this.opts = { ...opts, apiBaseUrl: opts.apiBaseUrl.replace(/\/$/, "") };
    this.now = opts.now ?? Date.now;
  }

  /** True while a sign-in waits for an authenticator code (for up to 5 minutes). */
  pending(): boolean {
    return this.waiting !== undefined && this.now() <= this.waiting.expiresAt;
  }

  /** Starts a fresh sign-in; any sign-in waiting for a code is dropped. */
  async start(): Promise<SignedIn | { status: "needs-code" }> {
    this.waiting = undefined;
    const jar = new CookieJar();
    this.opts.logger.info("Justworks sign-in started");

    const page = await this.get(jar, `${this.opts.apiBaseUrl}/sso/login`);
    const html = await page.response.text();
    const token =
      html.match(/stateToken\s*=\s*'([^']+)'/)?.[1] ??
      html.match(/"stateToken"\s*:\s*"([^"]+)"/)?.[1];
    if (page.response.headers.get("cf-mitigated") || !token) {
      throw new LoginError("Justworks sign-in page refused (bot check?)");
    }
    const stateToken = token.replace(/\\x([0-9a-f]{2})/gi, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );

    const intro = await this.idx(
      jar,
      new URL("/idp/idx/introspect", page.url).href,
      { stateToken },
    );
    const identify = intro.remediation?.value?.find(
      (r) => r.name === "identify",
    );
    if (!identify || !intro.stateHandle) {
      throw new LoginError("Okta offered no username step");
    }
    const state = await this.idx(jar, identify.href, {
      identifier: this.opts.username,
      // Justworks' Okta asks for the password together with the username.
      credentials: { passcode: this.opts.password },
      stateHandle: intro.stateHandle,
    });
    return this.advance(jar, state);
  }

  /** Finishes a sign-in waiting for a code. A wrong code can be retried until it expires. */
  async submitCode(code: string): Promise<SignedIn> {
    const waiting = this.waiting;
    if (!waiting || !this.pending()) {
      this.waiting = undefined;
      throw new LoginError(
        "No sign-in is waiting for a code; start sign-in again",
      );
    }
    const state = await this.idx(waiting.jar, waiting.href, {
      credentials: { passcode: code },
      stateHandle: waiting.stateHandle,
    });
    const messages = messagesOf(state);
    if (messages) {
      if (state.stateHandle) waiting.stateHandle = state.stateHandle;
      this.opts.logger.warn("Justworks sign-in: code rejected");
      throw new LoginError(messages);
    }
    this.waiting = undefined;
    const result = await this.advance(waiting.jar, state);
    if (result.status !== "signed-in") {
      throw new LoginError("Okta asked for a second code; start sign-in again");
    }
    return result;
  }

  /** Answers Okta's steps until it reports success, or pauses for a code. */
  private async advance(
    jar: CookieJar,
    initial: IdxState,
  ): Promise<SignedIn | { status: "needs-code" }> {
    let state = initial;
    let passwordUsed = false;
    // A challenge that comes back after we answered it was rejected; answering
    // again (same password, or a fresh code) would risk locking the account.
    const answered = new Set<string | undefined>();
    for (let step = 0; step < 6; step++) {
      if (state.success) return this.finish(jar, state.success.href);
      const messages = messagesOf(state);
      if (messages) throw new LoginError(messages);
      const steps = state.remediation?.value ?? [];
      const challenge = steps.find((r) => r.name === "challenge-authenticator");
      const select = steps.find(
        (r) => r.name === "select-authenticator-authenticate",
      );
      const stateHandle = state.stateHandle ?? "";

      if (challenge) {
        const type =
          state.currentAuthenticatorEnrollment?.value?.type ??
          state.currentAuthenticator?.value?.type;
        if (answered.has(type)) {
          throw new LoginError(`Okta rejected the ${type} answer`);
        }
        if (type === "password" || (type === "app" && this.opts.totpSecret)) {
          answered.add(type);
        }
        if (type === "password") {
          this.opts.logger.info("Justworks sign-in: answering password");
          passwordUsed = true;
          state = await this.idx(jar, challenge.href, {
            credentials: { passcode: this.opts.password },
            stateHandle,
          });
        } else if (type === "app" && this.opts.totpSecret) {
          this.opts.logger.info("Justworks sign-in: answering authenticator");
          state = await this.idx(jar, challenge.href, {
            credentials: { passcode: totp(this.opts.totpSecret, this.now()) },
            stateHandle,
          });
        } else if (type === "app") {
          this.waiting = {
            jar,
            href: challenge.href,
            stateHandle,
            expiresAt: this.now() + CODE_TTL_MS,
          };
          this.opts.logger.info("Justworks sign-in waiting for MFA code");
          return { status: "needs-code" };
        } else {
          throw new LoginError(`unsupported MFA factor: ${type}`);
        }
      } else if (select) {
        const options = (
          select.value?.find((f) => f.name === "authenticator")?.options ?? []
        ).map((o) => {
          const form = o.value?.form?.value ?? [];
          return {
            label: o.label,
            id: form.find((f) => f.name === "id")?.value,
            methodType: form.find((f) => f.name === "methodType")?.value,
          };
        });
        const pick =
          (!passwordUsed &&
            options.find(
              (o) => o.methodType === "password" || /password/i.test(o.label),
            )) ||
          options.find((o) => o.methodType === "otp");
        if (!pick || typeof pick.id !== "string") {
          throw new LoginError(
            `unsupported MFA factor: ${options.map((o) => o.label).join(", ")}`,
          );
        }
        this.opts.logger.info("Justworks sign-in: selecting authenticator", {
          authenticator: pick.label,
        });
        state = await this.idx(jar, select.href, {
          authenticator: { id: pick.id, methodType: pick.methodType },
          stateHandle,
        });
      } else {
        throw new LoginError(
          `unexpected Okta step: ${steps.map((r) => r.name).join(", ")}`,
        );
      }
    }
    throw new LoginError("Okta sign-in did not finish");
  }

  /** Follows Okta's success redirect to the API callback, then reads the company. */
  private async finish(jar: CookieJar, href: string): Promise<SignedIn> {
    await (await this.get(jar, href)).response.body?.cancel();
    const viewer = await this.get(
      jar,
      `${this.opts.apiBaseUrl}/data/viewer`,
      APP_HEADERS,
    );
    if (!viewer.response.ok) {
      await viewer.response.body?.cancel();
      throw new LoginError(
        `Justworks didn't accept the sign-in (viewer ${viewer.response.status})`,
      );
    }
    const body = (await viewer.response.json()) as {
      viewer?: { companies?: Record<string, unknown> };
    };
    const companies = Object.keys(body.viewer?.companies ?? {});
    const companyId =
      this.opts.companyId || (companies.length === 1 ? companies[0] : "");
    if (!companyId) {
      throw new LoginError(
        `The account sees ${companies.length} companies: set JW_WEB_COMPANY_ID`,
      );
    }
    this.opts.logger.info("Justworks sign-in complete", {
      companies: companies.length,
    });
    return {
      status: "signed-in",
      session: { cookie: jar.header(new URL(this.opts.apiBaseUrl)), companyId },
    };
  }

  /** GET that follows redirects by hand, so every hop's cookies are kept. */
  private async get(
    jar: CookieJar,
    start: string,
    headers: Record<string, string> = {},
  ): Promise<{ response: Response; url: URL }> {
    let url = new URL(start);
    for (let hop = 0; hop < 15; hop++) {
      const response = await fetch(url, {
        redirect: "manual",
        headers: {
          "User-Agent": USER_AGENT,
          Cookie: jar.header(url),
          ...headers,
        },
      });
      jar.store(url, response);
      const location = response.headers.get("location");
      if (!location || response.status < 300 || response.status >= 400) {
        return { response, url };
      }
      await response.body?.cancel();
      url = new URL(location, url);
    }
    throw new LoginError("Too many redirects during sign-in");
  }

  /** One Okta IDX step. Okta answers errors (e.g. a wrong code) with JSON messages. */
  private async idx(
    jar: CookieJar,
    href: string,
    body: object,
  ): Promise<IdxState> {
    const url = new URL(href);
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        Cookie: jar.header(url),
        ...IDX_HEADERS,
      },
      body: JSON.stringify(body),
    });
    jar.store(url, response);
    try {
      return (await response.json()) as IdxState;
    } catch {
      throw new LoginError(`Okta sign-in step failed (${response.status})`);
    }
  }
}

function messagesOf(state: IdxState): string | undefined {
  const messages = (state.messages?.value ?? []).map((m) => m.message);
  return messages.length > 0 ? messages.join(" ") : undefined;
}
