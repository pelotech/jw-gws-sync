/** HTTP server on node:http with a simple fetch-style (Request/Response) router */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { logger } from "./logger.ts";

export type RouteHandler = (req: Request) => Promise<Response | null>;

export interface ServerConfig {
  port: number;
  routes?: RouteHandler[];
}

const MAX_BODY_BYTES = 1024 * 1024;

async function route(req: Request, config: ServerConfig): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/healthz") {
    return Response.json({ status: "ok" });
  }
  for (const handler of config.routes ?? []) {
    const response = await handler(req);
    if (response !== null) return response;
  }
  return Response.json({ error: "not found" }, { status: 404 });
}

export interface RunningServer {
  /** Resolves to the bound port once the server is listening. */
  ready: Promise<number>;
  shutdown(): Promise<void>;
}

/** The whole body, or null past MAX_BODY_BYTES (the rest is drained, not kept). */
async function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks);
}

function toRequest(
  req: http.IncomingMessage,
  body: Buffer | undefined,
): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value !== undefined) headers.set(name, value);
  }
  // Path and query only: routes never use the Host (redirects are relative).
  // Also accepts absolute-form targets ("GET http://host/path").
  return new Request(new URL(req.url ?? "/", "http://localhost"), {
    method: req.method,
    headers,
    body,
  });
}

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  config: ServerConfig,
  isClosing: () => boolean,
): Promise<void> {
  let response: Response;
  try {
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? await readBody(req) : undefined;
    response =
      body === null
        ? Response.json({ error: "payload too large" }, { status: 413 })
        : await route(toRequest(req, body), config);
  } catch (error) {
    // Log it and answer a plain-text 500.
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
