/** HTTP server on node:http with a simple fetch-style (Request/Response) router */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { logger } from "./logger.ts";

export type RouteHandler = (req: Request) => Promise<Response | null>;

export interface ServerConfig {
  port: number;
  checkReady: () => Promise<boolean> | boolean;
  routes?: RouteHandler[];
}

function handleHealthz(): Response {
  return Response.json({ status: "ok" });
}

async function handleReadyz(
  checkReady: () => Promise<boolean> | boolean,
): Promise<Response> {
  const ready = await checkReady();
  if (ready) {
    return Response.json({ status: "ready" });
  }
  return Response.json({ status: "not ready" }, { status: 503 });
}

async function route(req: Request, config: ServerConfig): Promise<Response> {
  const url = new URL(req.url);

  if (req.method === "GET" && url.pathname === "/healthz") {
    return handleHealthz();
  }

  if (req.method === "GET" && url.pathname === "/readyz") {
    return await handleReadyz(config.checkReady);
  }

  if (config.routes) {
    for (const handler of config.routes) {
      const response = await handler(req);
      if (response !== null) {
        return response;
      }
    }
  }

  return Response.json({ error: "not found" }, { status: 404 });
}

export interface RunningServer {
  /** Resolves to the bound port once the server is listening. */
  ready: Promise<number>;
  shutdown(): Promise<void>;
}

function toRequest(req: http.IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(requestUrl(req), {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
    duplex: "half",
  });
}

/** Origin from the Host header (localhost if missing or invalid), path+query from the target. */
function requestUrl(req: http.IncomingMessage): string {
  // Also accepts absolute-form targets ("GET http://host/path"), like Deno.serve.
  const target = new URL(req.url ?? "/", "http://localhost");
  const path = target.pathname + target.search;
  try {
    return new URL(path, `http://${req.headers.host ?? "localhost"}`).href;
  } catch {
    return new URL(path, "http://localhost").href;
  }
}

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  config: ServerConfig,
  isClosing: () => boolean,
): Promise<void> {
  let response: Response;
  try {
    response = await route(toRequest(req), config);
  } catch (error) {
    // Same as Deno.serve's default onError: log and answer a plain 500.
    logger.error("Request handler error", { error: String(error) });
    response = new Response("Internal Server Error", { status: 500 });
  }
  res.statusCode = response.status;
  res.setHeaders(response.headers);
  // Shutting down: close this keep-alive socket after the response instead of idling on it.
  if (isClosing()) res.setHeader("connection", "close");
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function startServer(config: ServerConfig): RunningServer {
  let shutdown: Promise<void> | null = null;
  const server = http.createServer((req, res) => {
    handle(req, res, config, () => shutdown !== null).catch((error) => {
      logger.error("Response write error", { error: String(error) });
      res.destroy();
    });
  });

  const ready = new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, () => {
      server.off("error", reject);
      server.on("error", (error) =>
        logger.error("Server error", { error: String(error) }),
      );
      const { port } = server.address() as AddressInfo;
      logger.info("Server started", { port });
      resolve(port);
    });
  });

  return {
    ready,
    shutdown: () => {
      // Idempotent: a second SIGTERM/SIGINT waits on the same close.
      shutdown ??= new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        // close() waits for keep-alive sockets; drop the idle ones now.
        server.closeIdleConnections();
      });
      return shutdown;
    },
  };
}
