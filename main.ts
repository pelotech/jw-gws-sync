/** Entrypoint: Justworks -> Google Workspace sync service */

import { GoogleWorkspaceClient } from "./src/clients/google.ts";
import { JustworksPartnerClient } from "./src/clients/justworks.ts";
import { JustworksWebappClient } from "./src/clients/justworks_webapp.ts";
import type { JustworksReadClient } from "./src/clients/types.ts";
import { loadConfig } from "./src/config.ts";
import { EmailGenerator } from "./src/email.ts";
import { GroupManager } from "./src/groups.ts";
import { logger } from "./src/logger.ts";
import { createOAuthRoutes } from "./src/oauth/routes.ts";
import { TokenStore } from "./src/oauth/store.ts";
import { startScheduler } from "./src/scheduler.ts";
import { type RouteHandler, startServer } from "./src/server.ts";
import { SyncOrchestrator } from "./src/sync.ts";
import { WebappLogin } from "./src/webapp/login.ts";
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

  const gws = new GoogleWorkspaceClient(config, logger);
  let jw: JustworksReadClient;
  let modeRoutes: (sync: SyncOrchestrator) => RouteHandler[];
  if (config.jwClientMode === "webapp") {
    logger.warn("Using Justworks webapp (bridge) mode", {
      note: "Webhooks are Partner-API-only; the scheduler is the only trigger.",
    });
    if (config.syncIntervalMinutes > 30) {
      logger.warn(
        "SYNC_INTERVAL_MINUTES is above 30 while in webapp mode — recommend 15",
        { syncIntervalMinutes: config.syncIntervalMinutes },
      );
    }
    const store = new WebappSessionStore(config.webappSessionStoragePath);
    // The admin-UI session wins; env seeds allow a first boot without it.
    const envSeed =
      config.jwWebCookie && config.jwWebCompanyId
        ? {
            cookie: config.jwWebCookie,
            companyId: config.jwWebCompanyId,
            ...(config.jwWebCsrfToken && { csrfToken: config.jwWebCsrfToken }),
          }
        : null;
    const login =
      config.jwWebUsername && config.jwWebPassword
        ? new WebappLogin({
            apiBaseUrl: config.jwWebBaseUrl,
            username: config.jwWebUsername,
            password: config.jwWebPassword,
            totpSecret: config.jwWebTotpSecret || undefined,
            companyId: config.jwWebCompanyId || undefined,
            logger,
          })
        : undefined;
    jw = new JustworksWebappClient({
      baseUrl: config.jwWebBaseUrl,
      sessionProvider: async () => (await store.load()) ?? envSeed,
      // Rotated cookies go to the store, so it wins over the env seed from then on.
      saveCookie: async (cookie) => {
        const current = (await store.load()) ?? envSeed;
        if (current) await store.save({ ...current, cookie });
      },
      // Unattended re-sign-in needs the TOTP secret; otherwise an admin signs in from the page.
      reauthenticate:
        login && config.jwWebTotpSecret
          ? async () => {
              try {
                const result = await login.start();
                if (result.status !== "signed-in") return false;
                await store.save(result.session);
                return true;
              } catch (error) {
                logger.error("Justworks sign-in failed", {
                  error: error instanceof Error ? error.message : String(error),
                });
                return false;
              }
            }
          : undefined,
      logger,
    });
    modeRoutes = () => [createWebappSessionRoutes(store, login)];
  } else {
    const tokenStore = new TokenStore(config.tokenStoragePath);
    jw = new JustworksPartnerClient(config, tokenStore, logger);
    modeRoutes = (sync) => [
      createWebhookHandler(sync, config, logger),
      createOAuthRoutes(config, tokenStore),
    ];
  }

  const syncOrchestrator = new SyncOrchestrator(
    jw,
    gws,
    new EmailGenerator(config.emailDomain, gws, logger),
    new GroupManager(gws, config, logger),
    config,
    logger,
  );

  const server = startServer({
    port: config.port,
    routes: modeRoutes(syncOrchestrator),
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

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      shutdown().catch((err) =>
        logger.error("Shutdown error", { error: String(err) }),
      );
    });
  }

  logger.info("Service started", {
    port: config.port,
    syncIntervalMinutes: config.syncIntervalMinutes,
    dryRun: config.dryRun,
  });
}

main().catch((error) => {
  logger.error("Startup failed", { error: String(error) });
  process.exit(1);
});
