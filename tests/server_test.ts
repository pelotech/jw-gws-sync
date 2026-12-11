import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import {
  type RouteHandler,
  type RunningServer,
  startServer,
} from "../src/server.ts";

async function withServer(
  opts: { ready?: boolean; routes?: RouteHandler[] },
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const server: RunningServer = startServer({
    port: 0,
    checkReady: () => opts.ready ?? true,
    routes: opts.routes,
  });
  const port = await server.ready;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await server.shutdown();
  }
}

test("GET /healthz returns 200 {status:ok}", async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
    assert.deepStrictEqual(await res.json(), { status: "ok" });
  });
});

test("GET /readyz returns 503 when checkReady is false", async () => {
  await withServer({ ready: false }, async (base) => {
    const res = await fetch(`${base}/readyz`);
    assert.equal(res.status, 503);
    assert.deepStrictEqual(await res.json(), { status: "not ready" });
  });
});

test("unknown path returns 404", async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/nope`);
    assert.equal(res.status, 404);
    assert.deepStrictEqual(await res.json(), { error: "not found" });
  });
});

test("forwards POST body bytes unchanged", async () => {
  const echo: RouteHandler = async (req) =>
    new URL(req.url).pathname === "/echo"
      ? new Response(await req.arrayBuffer())
      : null;
  await withServer({ routes: [echo] }, async (base) => {
    const sent = Uint8Array.from([0, 255, 10, 13, 123]);
    const res = await fetch(`${base}/echo`, { method: "POST", body: sent });
    assert.deepStrictEqual(new Uint8Array(await res.arrayBuffer()), sent);
  });
});

test("passes method, path, query and headers", async () => {
  const echo: RouteHandler = async (req) => {
    const url = new URL(req.url);
    return Response.json({
      method: req.method,
      path: url.pathname + url.search,
      header: req.headers.get("x-test"),
    });
  };
  await withServer({ routes: [echo] }, async (base) => {
    const res = await fetch(`${base}/a/b?c=1&d=2`, {
      method: "PUT",
      headers: { "x-test": "hello" },
      body: "x",
    });
    assert.deepStrictEqual(await res.json(), {
      method: "PUT",
      path: "/a/b?c=1&d=2",
      header: "hello",
    });
  });
});

test("keeps multiple set-cookie headers", async () => {
  const cookies: RouteHandler = async () => {
    const headers = new Headers();
    headers.append("set-cookie", "a=1");
    headers.append("set-cookie", "b=2");
    return new Response("ok", { headers });
  };
  await withServer({ routes: [cookies] }, async (base) => {
    const res = await fetch(`${base}/`);
    assert.deepStrictEqual(res.headers.getSetCookie(), ["a=1", "b=2"]);
  });
});

test("shutdown resolves with an idle keep-alive client", async () => {
  const server = startServer({ port: 0, checkReady: () => true });
  const port = await server.ready;
  const agent = new http.Agent({ keepAlive: true });
  await new Promise<void>((resolve, reject) => {
    http
      .get({ port, path: "/healthz", agent }, (res) => {
        res.resume();
        res.on("end", resolve);
      })
      .on("error", reject);
  });
  try {
    await Promise.race([
      server.shutdown(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("shutdown hung")), 2000).unref(),
      ),
    ]);
  } finally {
    agent.destroy();
  }
});
