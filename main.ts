/** Entrypoint: Justworks -> Google Workspace sync service */

import { join } from "node:path";
import {
  adminDetails,
  createSyncNowRoute,
  createWelcomeRoute,
} from "./src/admin_details.ts";
import { createBasicAuth, rejectCrossSite } from "./src/basic_auth.ts";
import { GoogleWorkspaceClient } from "./src/clients/google.ts";
import { JustworksPartnerClient } from "./src/clients/justworks.ts";
import { JustworksWebappClient } from "./src/clients/justworks_webapp.ts";
import type { JustworksReadClient } from "./src/clients/types.ts";
import { loadConfig } from "./src/config.ts";
import { EmailGenerator } from "./src/email.ts";
import { GroupManager } from "./src/groups.ts";
import { SyncHistory } from "./src/history.ts";
import { logger, recentLogs } from "./src/logger.ts";
import { SentNotices } from "./src/notices.ts";
import { createOAuthRoutes } from "./src/oauth/routes.ts";
import { TokenStore } from "./src/oauth/store.ts";
import { startScheduler } from "./src/scheduler.ts";
import { type RouteHandler, startServer } from "./src/server.ts";
import { SyncOrchestrator } from "./src/sync.ts";
import { WebappLogin } from "./src/webapp/login.ts";
import {
  createWebappSessionRoutes,
  signInUnattended,
} from "./src/webapp/routes.ts";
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
  const history = new SyncHistory(join(config.dataDir, "history.json"));
  await history.load();
  const notices = new SentNotices(join(config.dataDir, "notices.json"));
  await notices.load();
  let jw: JustworksReadClient;
  let modeRoutes: (sync: SyncOrchestrator) => RouteHandler[];
  const details = (sync: SyncOrchestrator) => () =>
    adminDetails(
      config,
      sync.lastRun,
      recentLogs(),
      sync.welcomeList,
      history.recent(),
    );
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
    const store = new WebappSessionStore(
      join(config.dataDir, "jw-webapp-session.json"),
    );
    const login = new WebappLogin({
      apiBaseUrl: config.jwWebBaseUrl,
      username: config.jwWebUsername,
      password: config.jwWebPassword,
      totpSecret: config.jwWebTotpSecret,
      companyId: config.jwWebCompanyId,
      logger,
    });
    jw = new JustworksWebappClient({
      baseUrl: config.jwWebBaseUrl,
      sessionProvider: () => store.load(),
      // Justworks rotates the session cookies on every response.
      saveCookie: async (cookie) => {
        const current = await store.load();
        if (current) await store.save({ ...current, cookie });
      },
      reauthenticate: () => signInUnattended(login, store, logger),
      emailDomain: config.emailDomain,
      contractorEmailNote: config.contractorEmailNote,
      justworksFields: [
        ...config.justworksPrivateFields,
        ...config.justworksPublicFields,
      ],
      logger,
    });
    modeRoutes = (sync) => [
      createWebappSessionRoutes(store, login, config.dryRun, details(sync)),
    ];
  } else {
    const tokenStore = new TokenStore(join(config.dataDir, "jw-tokens.json"));
    jw = new JustworksPartnerClient(config, tokenStore, logger);
    modeRoutes = (sync) => [
      createWebhookHandler(sync, config, logger),
      createOAuthRoutes(config, tokenStore, details(sync)),
    ];
  }

  const syncOrchestrator = new SyncOrchestrator(
    jw,
    gws,
    new EmailGenerator(config.emailDomain, gws, logger),
    new GroupManager(gws, config, logger),
    config,
    logger,
    history,
    notices,
  );

  const server = startServer({
    port: config.port,
    routes: [
      rejectCrossSite,
      ...(config.adminPassword
        ? [createBasicAuth(config.adminUsername, config.adminPassword)]
        : []),
      createSyncNowRoute(syncOrchestrator),
      createWelcomeRoute(syncOrchestrator),
      ...modeRoutes(syncOrchestrator),
    ],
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

  if (!config.adminPassword) {
    logger.warn(
      "ADMIN_PASSWORD is not set: the admin page is open to anyone who can reach it",
    );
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
