/** fetch with retries, shared by the API clients */

import type { Logger } from "../logger.ts";

/** Mutable so tests can drop the backoff to 0. */
export const retryPolicy = { maxRetries: 3, baseDelayMs: 1000 };

/** A non-2xx response; `status` lets callers handle e.g. 404 without parsing the message. */
export class HttpError extends Error {
  readonly status: number;

  constructor(label: string, status: number, statusText: string, body: string) {
    super(`${label} error: ${status} ${statusText} — ${body}`);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Consume a failed response into an HttpError. */
export async function httpError(
  label: string,
  response: Response,
): Promise<HttpError> {
  return new HttpError(
    label,
    response.status,
    response.statusText,
    await response.text(),
  );
}

/**
 * Retry 429 and 5xx with exponential backoff (or the 429's Retry-After
 * seconds), then return the last response, ok or not. POSTs retry only on
 * 429: after a 5xx the create may already have happened.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  logger: Logger,
  label: string,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);
    const retryable =
      response.status === 429 ||
      (response.status >= 500 && init.method !== "POST");
    if (!retryable || attempt === retryPolicy.maxRetries) return response;

    const retryAfter = Number.parseInt(
      response.headers.get("Retry-After") ?? "",
      10,
    );
    const delayMs =
      response.status === 429 && retryAfter >= 0
        ? retryAfter * 1000
        : retryPolicy.baseDelayMs * 2 ** attempt;
    logger.warn(`Retrying ${label} request`, {
      url,
      status: response.status,
      attempt: attempt + 1,
      delayMs,
    });
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}
