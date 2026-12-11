import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import {
  type RouteHandler,
  type RunningServer,
  startServer,
} from "../src/server.ts";

async function withServer(
  opts: { routes?: RouteHandler[] },
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const server: RunningServer = startServer({
    port: 0,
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

test("a body over 1 MiB gets 413 without reaching the routes", async () => {
  let reached = false;
  const echo: RouteHandler = async () => {
    reached = true;
    return new Response("ok");
  };
  await withServer({ routes: [echo] }, async (base) => {
    const res = await fetch(`${base}/webhooks/justworks`, {
      method: "POST",
      body: new Uint8Array(1024 * 1024 + 1),
    });
    assert.equal(res.status, 413);
    assert.equal(reached, false);
    const ok = await fetch(`${base}/webhooks/justworks`, {
      method: "POST",
      body: new Uint8Array(1024 * 1024),
    });
    assert.equal(ok.status, 200);
  });
  assert.ok(reached);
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
  const server = startServer({ port: 0 });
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

function within<T>(ms: number, p: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${what} took over ${ms}ms`)),
        ms,
      ).unref(),
    ),
  ]);
}

function rawRequest(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => socket.write(request));
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

test("shutdown finishes promptly with an in-flight keep-alive request", async () => {
  let entered!: () => void;
  const inFlight = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const slow: RouteHandler = async () => {
    entered();
    await new Promise((r) => setTimeout(r, 200));
    return new Response("done");
  };
  const server = startServer({
    port: 0,
    routes: [slow],
  });
  const port = await server.ready;
  const agent = new http.Agent({ keepAlive: true });
  try {
    const body = new Promise<string>((resolve, reject) => {
      http
        .get({ port, path: "/slow", agent }, (res) => {
          let text = "";
          res.on("data", (c) => {
            text += c;
          });
          res.on("end", () => resolve(text));
        })
        .on("error", reject);
    });
    await inFlight; // the handler is running: shut down mid-request
    await within(2000, server.shutdown(), "shutdown");
    assert.equal(await body, "done");
  } finally {
    agent.destroy();
    await server.shutdown();
  }
});

test("shutdown can be called twice (second SIGTERM)", async () => {
  const server = startServer({ port: 0 });
  await server.ready;
  await Promise.all([server.shutdown(), server.shutdown()]);
  await server.shutdown();
});

test("routes absolute-form request targets by path", async () => {
  await withServer({}, async (base) => {
    const port = Number(new URL(base).port);
    const res = await rawRequest(
      port,
      "GET http://other.example/healthz HTTP/1.1\r\nHost: other.example\r\nConnection: close\r\n\r\n",
    );
    assert.match(res, /^HTTP\/1\.1 200/);
  });
});

test("an invalid Host header still routes", async () => {
  await withServer({}, async (base) => {
    const port = Number(new URL(base).port);
    const res = await rawRequest(
      port,
      "GET /healthz HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n",
    );
    assert.match(res, /^HTTP\/1\.1 200/);
  });
});
