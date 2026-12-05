import httpProxy from "@fastify/http-proxy";
import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import multipart from "@fastify/multipart";

import { legacyProxyOnError, legacyProxyReplyOptions, legacyProxyUnavailable } from "../src/app.js";

test("cluster proxy forwards parsed URL-encoded legacy actions without a 500", async (t) => {
  const upstream = Fastify();
  upstream.post("/v1/internal/legacy-action", async (request) => ({
    ok: true,
    content_type: request.headers["content-type"],
    body: request.body
  }));
  await upstream.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => upstream.close());

  const address = upstream.server.address();
  assert.ok(address && typeof address === "object");

  const proxy = Fastify();
  proxy.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });
  await proxy.register(httpProxy, {
    upstream: `http://127.0.0.1:${address.port}`,
    prefix: "/v1/internal",
    rewritePrefix: "/v1/internal",
    handler: (request, reply, destination, options) =>
      reply.from(destination, legacyProxyReplyOptions(request, options))
  });
  t.after(async () => proxy.close());

  const response = await proxy.inject({
    method: "POST",
    url: "/v1/internal/legacy-action",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: "action=admin_adjust_org_credits&org_id=org_test&amount=100"
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    ok: true,
    content_type: "application/json",
    body: {
      action: "admin_adjust_org_credits",
      org_id: "org_test",
      amount: "100"
    }
  });
});

test("cluster proxy forwards multipart tutorial artifacts", async (t) => {
  const upstream = Fastify();
  await upstream.register(multipart);
  upstream.post("/v1/internal/tutorial-projects/test/artifacts", async (request) => {
    const file = await request.file();
    return { uploaded: Boolean(file), contents: file ? (await file.toBuffer()).toString() : "", contentType: request.headers["content-type"], contentLength: request.headers["content-length"] };
  });
  await upstream.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => upstream.close());
  const address = upstream.server.address();
  assert.ok(address && typeof address === "object");

  const proxy = Fastify();
  await proxy.register(multipart);
  await proxy.register(httpProxy, {
    upstream: `http://127.0.0.1:${address.port}`,
    prefix: "/v1/internal",
    rewritePrefix: "/v1/internal",
    handler: (request, reply, destination, options) =>
      reply.from(destination, legacyProxyReplyOptions(request, options))
  });
  await proxy.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => proxy.close());
  const proxyAddress = proxy.server.address();
  assert.ok(proxyAddress && typeof proxyAddress === "object");

  const body = new FormData();
  body.append("file", new Blob(["sample artifact"]), "test.txt");
  const response = await fetch(`http://127.0.0.1:${proxyAddress.port}/v1/internal/tutorial-projects/test/artifacts`, {
    method: "POST",
    body
  });
  const result = await response.text();
  assert.equal(response.status, 200, result);
  const uploaded = JSON.parse(result);
  assert.equal(uploaded.uploaded, true);
  assert.equal(uploaded.contents, "sample artifact");
  assert.match(uploaded.contentType, /^multipart\/form-data; boundary=/);
  assert.ok(Number(uploaded.contentLength) > 0);
});

test("a web node answers a plain 503 for proxied routes when the compatibility host is down, and keeps serving the rest", async (t) => {
  // A port nothing listens on: the connection is refused, as when the host or its service is stopped.
  const closed = Fastify();
  await closed.listen({ host: "127.0.0.1", port: 0 });
  const address = closed.server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await closed.close();

  const web = Fastify();
  web.get("/v1/platform/ping", async () => ({ ok: true }));
  await web.register(httpProxy, {
    upstream: `http://127.0.0.1:${port}`,
    prefix: "/v1/internal",
    rewritePrefix: "/v1/internal",
    handler: (request, reply, destination, options) =>
      reply.from(destination, legacyProxyReplyOptions(request, options)),
    replyOptions: { onError: legacyProxyOnError }
  });
  await web.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => web.close());
  const webAddress = web.server.address();
  assert.ok(webAddress && typeof webAddress === "object");
  const base = `http://127.0.0.1:${webAddress.port}`;

  for (const method of ["GET", "POST"] as const) {
    const answer = await fetch(`${base}/v1/internal/legacy-action`, method === "POST"
      ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "noop" }) }
      : { method });
    const response = { statusCode: answer.status, headers: { "retry-after": answer.headers.get("retry-after") }, body: await answer.text(), json() { return JSON.parse(this.body); } };
    assert.equal(response.statusCode, 503, response.body);
    assert.equal(response.headers["retry-after"], "15");
    assert.deepEqual(response.json(), {
      ok: false,
      success: false,
      error: "compatibility_service_unavailable",
      message: "This part of FirstMate is temporarily unavailable. Try again in a minute."
    });
    assert.doesNotMatch(response.body, /127\.0\.0\.1|ECONNREFUSED/, "the answer must not carry the upstream address or the socket error");
  }
  assert.deepEqual(await (await fetch(`${base}/v1/platform/ping`)).json(), { ok: true });
});

test("a slow compatibility host is a 504 that does not claim the request failed; an unreachable one is a 503", () => {
  assert.equal(legacyProxyUnavailable({ statusCode: 504, code: "FST_REPLY_FROM_GATEWAY_TIMEOUT" }).statusCode, 504);
  assert.equal(legacyProxyUnavailable({ statusCode: 504, code: "FST_REPLY_FROM_GATEWAY_TIMEOUT" }).body.error, "compatibility_service_timeout");
  assert.equal(legacyProxyUnavailable({ statusCode: 504, code: "UND_ERR_CONNECT_TIMEOUT" }).statusCode, 503);
  assert.equal(legacyProxyUnavailable({ statusCode: 500, code: "ECONNRESET" }).body.error, "compatibility_service_unavailable");
  assert.equal(legacyProxyUnavailable({ statusCode: 502, code: "FST_REPLY_FROM_BAD_GATEWAY" }).statusCode, 503);
  assert.equal(legacyProxyUnavailable(null).statusCode, 503);
});
