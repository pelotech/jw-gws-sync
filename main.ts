/** Entrypoint: Justworks -> Google Workspace sync service */

import { GoogleWorkspaceClient } from "./src/clients/google.ts";
import { JustworksPartnerClient } from "./src/clients/justworks.ts";
import {
  JustworksWebappClient,
  type WebappSessionProvider,
} from "./src/clients/justworks_webapp.ts";
import type { JustworksReadClient } from "./src/clients/types.ts";
import { loadConfig } from "./src/config.ts";
import { EmailGenerator } from "./src/email.ts";
import { GroupManager } from "./src/groups.ts";
import { logger } from "./src/logger.ts";
import { createOAuthRoutes } from "./src/oauth/routes.ts";
import { TokenStore } from "./src/oauth/store.ts";
import { startScheduler } from "./src/scheduler.ts";
import { startServer } from "./src/server.ts";
import { SyncOrchestrator } from "./src/sync.ts";
import { createWebappSessionRoutes } from "./src/webapp/routes.ts";
import { WebappSessionStore } from "./src/webapp/store.ts";
import { createWebhookHandler } from "./src/webhooks/handler.ts";

async function main(): Promise<void> {
  const buildVersion = process.env.BUILD_VERSION ?? "dev";
  logger.info("Starting jw-gws-sync", { buildVersion });

  const config = loadConfig();

  logger.info("Configuration loaded", {
    jwClientMode: config.jwClientMode,
    dryRun: config.dryRun,
    syncIntervalMinutes: config.syncIntervalMinutes,
    emailDomain: config.emailDomain,
    googleDomain: config.googleDomain,
    defaultOrgUnitPath: config.defaultOrgUnitPath,
    groupPrefix: config.groupPrefix,
    syncDepartments:
      config.syncDepartments === "*"
        ? "*"
        : [...config.syncDepartments].join(","),
    port: config.port,
  });

  // Token store for Justworks OAuth (only used by the Partner client).
  const tokenStore = new TokenStore(config.tokenStoragePath);

  // Webapp session store — only instantiated in webapp mode; the admin UI
  // writes to it and the client reads from it on every request.
  const webappSessionStore =
    config.jwClientMode === "webapp"
      ? new WebappSessionStore(config.webappSessionStoragePath)
      : null;

  // API clients — pick the JustWorks read client based on configured mode.
  let jw: JustworksReadClient;
  if (config.jwClientMode === "webapp" && webappSessionStore !== null) {
    logger.warn("Using Justworks webapp (bridge) mode", {
      note: "Webhooks are Partner-API-only; scheduler is the sole sync trigger.",
    });
    if (config.syncIntervalMinutes > 30) {
      logger.warn(
        "SYNC_INTERVAL_MINUTES is above 30 while in webapp mode — recommend 15",
        { syncIntervalMinutes: config.syncIntervalMinutes },
      );
    }

    // Prefer the admin-UI-managed store; fall back to env seeds so first-boot
    // bootstrap works without opening the admin page.
    const envSeed =
      config.jwWebCookie && config.jwWebCsrfToken && config.jwWebCompanyId
        ? {
            cookie: config.jwWebCookie,
            csrfToken: config.jwWebCsrfToken,
            companyId: config.jwWebCompanyId,
          }
        : null;
    const sessionProvider: WebappSessionProvider = async () => {
      const stored = await webappSessionStore.load();
      if (stored !== null) return stored;
      return envSeed;
    };

    jw = new JustworksWebappClient({
      baseUrl: config.jwWebBaseUrl,
      sessionProvider,
      logger,
    });
  } else {
    jw = new JustworksPartnerClient(config, tokenStore, logger);
  }
  const gws = new GoogleWorkspaceClient(config, logger);

  // Sync components
  const emailGenerator = new EmailGenerator(config.emailDomain, gws, logger);
  const groupManager = new GroupManager(gws, config, logger);
  const syncOrchestrator = new SyncOrchestrator(
    jw,
    gws,
    emailGenerator,
    groupManager,
    config,
    logger,
  );

  // Route handlers
  const oauthRoutes = createOAuthRoutes(config, tokenStore);
  const webhookHandler = createWebhookHandler(syncOrchestrator, config, logger);
  const webappSessionRoutes =
    webappSessionStore !== null
      ? createWebappSessionRoutes(webappSessionStore)
      : null;

  // Readiness depends on the mode: partner mode needs valid OAuth tokens,
  // webapp mode needs a stored session (or env seed).
  const checkReady =
    config.jwClientMode === "webapp" && webappSessionStore !== null
      ? async () => {
          if (await webappSessionStore.hasSession()) return true;
          // Env seed is also a valid bootstrap source.
          return Boolean(
            config.jwWebCookie &&
              config.jwWebCsrfToken &&
              config.jwWebCompanyId,
          );
        }
      : () => tokenStore.hasValidTokens();

  // Start HTTP server
  const server = startServer({
    port: config.port,
    checkReady,
    routes:
      webappSessionRoutes !== null
        ? [webhookHandler, oauthRoutes, webappSessionRoutes]
        : [webhookHandler, oauthRoutes],
  });
  // Fail on a bad port (e.g. EADDRINUSE) before any sync starts.
  await server.ready;

  // Start scheduler
  const scheduler = startScheduler(
    syncOrchestrator,
    config.syncIntervalMinutes,
    logger,
  );

  // Graceful shutdown
  const shutdown = async () => {
    logger.info("Shutting down gracefully...");
    scheduler.stop();
    await server.shutdown();
    logger.info("Server stopped");
  };

  process.on("SIGTERM", () => {
    shutdown().catch((err) =>
      logger.error("Shutdown error", { error: String(err) }),
    );
  });
  process.on("SIGINT", () => {
    shutdown().catch((err) =>
      logger.error("Shutdown error", { error: String(err) }),
    );
  });

  logger.info("Service started", {
    port: config.port,
    syncIntervalMinutes: config.syncIntervalMinutes,
    dryRun: config.dryRun,
  });
}

main();
