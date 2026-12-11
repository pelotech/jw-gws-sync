/** Webhook handler for Justworks events */

import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import type { RouteHandler } from "../server.ts";
import type { SyncOrchestrator } from "../sync.ts";
import { verifyWebhookSignature } from "./verify.ts";

const SIGNATURE_HEADER = "x-justworks-signature";
const IDEMPOTENCY_TTL_MS = 60 * 60 * 1000; // 1 hour

const SUPPORTED_EVENTS = new Set([
  "member.created.v1",
  "member.updated.v1",
  "member.terminated.v1",
]);

/** Only the fields the handler reads; anything may be missing. */
type WebhookPayload = {
  event?: { type?: string; timestamp?: string; data?: { member_id?: string } };
};

/** POST /webhooks/justworks: verifies, de-duplicates and syncs the member in the background. */
export function createWebhookHandler(
  syncOrchestrator: SyncOrchestrator,
  config: Config,
  logger: Logger,
): RouteHandler {
  // "{memberId}:{eventTimestamp}" -> when it was processed
  const processedEvents = new Map<string, number>();

  /** Prune expired entries from the idempotency map. */
  function pruneProcessedEvents(): void {
    const now = Date.now();
    for (const [key, processedAt] of processedEvents) {
      if (now - processedAt > IDEMPOTENCY_TTL_MS) {
        processedEvents.delete(key);
      }
    }
  }

  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);

    if (req.method !== "POST" || url.pathname !== "/webhooks/justworks") {
      return null;
    }

    const body = new Uint8Array(await req.arrayBuffer());

    const signature = req.headers.get(SIGNATURE_HEADER);
    if (!signature) {
      logger.warn("Webhook request missing signature header");
      return Response.json({ error: "missing signature" }, { status: 401 });
    }

    const valid = await verifyWebhookSignature(
      body,
      signature,
      config.webhookSecret,
    );
    if (!valid) {
      logger.warn("Webhook signature verification failed");
      return Response.json({ error: "invalid signature" }, { status: 401 });
    }

    let payload: WebhookPayload;
    try {
      payload = JSON.parse(new TextDecoder().decode(body)) as WebhookPayload;
    } catch {
      logger.warn("Webhook payload is not valid JSON");
      return Response.json({ error: "invalid JSON" }, { status: 400 });
    }

    const event = payload.event;
    const memberId = event?.data?.member_id;
    if (!event?.type || !memberId) {
      logger.warn("Webhook payload missing required fields", {
        hasType: !!event?.type,
        hasMemberId: !!memberId,
      });
      return Response.json({ error: "invalid payload" }, { status: 400 });
    }

    if (!SUPPORTED_EVENTS.has(event.type)) {
      logger.info("Ignoring unsupported webhook event type", {
        type: event.type,
      });
      return Response.json({
        status: "ignored",
        reason: "unsupported event type",
      });
    }

    const dedupeKey = `${memberId}:${event.timestamp ?? ""}`;
    pruneProcessedEvents();
    if (processedEvents.has(dedupeKey)) {
      logger.info("Skipping duplicate webhook event", {
        dedupeKey,
        type: event.type,
      });
      return Response.json({ status: "duplicate" });
    }

    // Marked before the async work, so a quick retry is a duplicate.
    processedEvents.set(dedupeKey, Date.now());

    logger.info("Received webhook event", {
      type: event.type,
      memberId,
      dedupeKey,
    });

    // Answer straight away; the sync runs in the background.
    syncOrchestrator
      .syncMember(memberId)
      .then((action) => {
        logger.info("Webhook sync completed", {
          type: event.type,
          memberId,
          actionType: action.type,
        });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.error("Webhook sync failed", {
          type: event.type,
          memberId,
          error: message,
        });
      });

    return Response.json({ status: "accepted" });
  };
}
