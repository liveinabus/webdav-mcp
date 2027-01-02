import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  TransportError, WebDavTransport, type TransportConfig, type FetchClient,
} from "../src/webdav/transport.ts";
import {
  mockWebDav, MOCK_ORIGIN, MOCK_AUTH, MOCK_USERNAME, MOCK_PASSWORD, type Handler,
} from "./fixtures/mock-webdav.ts";

const base: TransportConfig = {
  baseUrl: MOCK_ORIGIN + "/dav/", root: "/vault/",
  username: MOCK_USERNAME, password: MOCK_PASSWORD,
};
const utf8 = (text: string) => new TextEncoder().encode(text);
const transportError = (code: string, status?: number) => ({
  name: "TransportError", code, message: code, ...(status === undefined ? {} : {status}),
});

async function fixture(t: TestContext, handler: Handler, overrides: Partial<TransportConfig> = {}) {
  const server = await mockWebDav(handler);
  t.after(() => server.close());
  return { ...server, client: new WebDavTransport({ ...base, ...overrides }, server.fetchClient) };
}

test("PROPFIND root and child: explicit depths, static XML, authentication, raw bounded response", async t => {
  const xml = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"/>';
  const f = await fixture(t, (_req, res) => res.writeHead(207, {"Content-Type":"application/xml"}).end(xml));
  const first = await f.client.propfind(null, 0);
  await f.client.propfind("Ideas & notes", 1, true);
  assert.equal(first.status, 207);
  assert.equal(new TextDecoder().decode(first.body), xml);
  assert.equal(first.contentType, "application/xml");
  assert.deepEqual(f.requests.map(r => [r.method, r.path, r.headers.depth]), [
    ["PROPFIND","/dav/vault/","0"], ["PROPFIND","/dav/vault/Ideas%20%26%20notes/","1"],
  ]);
  for (const req of f.requests) {
    assert.equal(req.headers.authorization, MOCK_AUTH);
    assert.equal(req.headers["content-type"], "application/xml; charset=utf-8");
    assert.match(req.body.toString(), /<D:getetag\/>/);
  }
});

test("GET preserves exact Markdown bytes, ETag and file type", async t => {
  const content = "---\ntitle: Agriculture\n---\n# Ægg 🥚\n[[Related notes]]\r\n";
  const f = await fixture(t, (_req, res) => res.writeHead(200, {ETag:'"v1"', "Content-Type":"text/markdown"}).end(content));
  const response = await f.client.get("Agriculture/Ægg 🥚.md");
  assert.equal(response.etag, '"v1"');
  assert.equal(response.contentType, "text/markdown");
  assert.deepEqual(response.body, utf8(content));
  assert.equal(f.requests[0].path, "/dav/vault/Agriculture/%C3%86gg%20%F0%9F%A5%9A.md");
  assert.equal(f.requests[0].headers.authorization, MOCK_AUTH);
});

test("create/update use distinct mandatory conditions; mock refuses duplicate and stale writes", async t => {
  let current: Buffer | undefined;
  let etag = '"v1"';
  const f = await fixture(t, (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, {ETag: etag}).end(current);
      return;
    }
    if (req.headers["if-none-match"] === "*") {
      if (current) { res.writeHead(412).end(); return; }
      current = req.body;
      res.writeHead(201, {ETag: etag}).end();
    } else if (req.headers["if-match"] === etag) {
      current = req.body;
      etag = '"v2"';
      res.writeHead(204, {ETag: etag}).end();
    } else res.writeHead(412).end();
  });
  const first = await f.client.create("note.md", utf8("new 🥚"));
  assert.equal(first.etag, '"v1"');
  await assert.rejects(f.client.create("note.md", utf8("duplicate")), transportError("CONFLICT", 412));
  const updated = await f.client.update("note.md", utf8("updated"), '"v1"');
  assert.equal(updated.etag, '"v2"');
  await assert.rejects(f.client.update("note.md", utf8("stale"), '"v1"'), transportError("CONFLICT", 412));
  assert.deepEqual((await f.client.get("note.md")).body, utf8("updated"));
  assert.equal(f.requests[0].headers["if-none-match"], "*");
  assert.equal(f.requests[0].headers["if-match"], undefined);
  assert.equal(f.requests[2].headers["if-match"], '"v1"');
  assert.equal(f.requests[2].headers["if-none-match"], undefined);
  assert.equal(f.requests[2].headers["content-type"], "text/plain; charset=utf-8");
});

test("MKCOL and MOVE target the configured root and prohibit destination overwrite", async t => {
  const f = await fixture(t, (req, res) => {
    if (req.method === "MKCOL") res.writeHead(201).end();
    else if (typeof req.headers.destination === "string" && req.headers.destination.endsWith("/exists.md")) res.writeHead(412).end();
    else res.writeHead(201).end();
  });
  await f.client.createFolder("Research");
  await f.client.move("source.md", "Research/target.md", '"v2"');
  await assert.rejects(f.client.move("source.md", "exists.md", '"v2"' ), transportError("CONFLICT", 412));
  assert.equal(f.requests[0].path, "/dav/vault/Research/");
  assert.equal(f.requests[1].headers.destination, MOCK_ORIGIN + "/dav/vault/Research/target.md");
  assert.equal(f.requests[1].headers.overwrite, "F");
  assert.equal(f.requests[1].headers["if-match"], '"v2"');
  assert.equal(f.requests[2].headers.overwrite, "F");
});

test("unsafe paths, empty root mutations, same-target move and invalid depth never call fetch", () => {
  let calls = 0;
  const client = new WebDavTransport(base, async () => { calls++; return new Response(); });
  for (const action of [
    () => client.get("../other.md"), () => client.get("https://evil.invalid/file.md"),
    () => client.create("", utf8("x")), () => client.createFolder("/"),
    () => client.move("a.md", "../out.md", '"v1"'), () => client.move("../a.md", "b.md", '"v1"'),
    () => client.move("a.md", "a.md", '"v1"'), () => client.propfind(null, 2 as 1),
  ]) assert.throws(action);
  assert.equal(calls, 0);
});

test("weak, wildcard, multiple, malformed and newline ETags rejected before network", () => {
  const client = new WebDavTransport(base, async () => { assert.fail("must not fetch"); });
  for (const tag of ["", "*", 'W/"v1"', '"v1", "v2"', '"v1"\n', '"with space"', "unquoted", '""\r', '"' + "x".repeat(513) + '"']) {
    assert.throws(() => client.update("note.md", utf8("x"), tag), transportError("INVALID_REQUEST"));
    assert.throws(() => client.move("a.md", "b.md", tag), transportError("INVALID_REQUEST"));
  }
});

test("missing or non-byte request bodies rejected, zero bytes permitted", async () => {
  const client = new WebDavTransport(base, async (_url, init) => {
    assert.equal((init.body as Uint8Array).byteLength, 0);
    return new Response(null, {status:201});
  });
  assert.throws(() => client.create("note.md", undefined as unknown as Uint8Array), transportError("INVALID_REQUEST"));
  assert.throws(() => client.update("note.md", "text" as unknown as Uint8Array, '"v1"'), transportError("INVALID_REQUEST"));
  await client.create("note.md", new Uint8Array());
});

test("request limit checked before network; exact limit accepted", async () => {
  let calls = 0;
  const client = new WebDavTransport({...base, maxRequestBytes:3}, async () => {
    calls++; return new Response(null, {status:201});
  });
  await assert.rejects(client.create("note.md", utf8("🥚")), transportError("REQUEST_TOO_LARGE"));
  assert.equal(calls, 0);
  await client.create("note.md", utf8("abc"));
  assert.equal(calls, 1);
});

test("declared and streamed response limits enforced", async t => {
  const f = await fixture(t, (req, res) => {
    if (req.path.endsWith("declared.md")) res.writeHead(200, {"Content-Length":"6"}).end("123456");
    else { res.writeHead(200); res.write("123"); res.end("456"); }
  }, {maxResponseBytes:5});
  await assert.rejects(f.client.get("declared.md"), transportError("RESPONSE_TOO_LARGE", 200));
  await assert.rejects(f.client.get("streamed.md"), transportError("RESPONSE_TOO_LARGE", 200));
});

test("response buffer grows without losing bytes and accepts exact limit", async () => {
  const bytes = new Uint8Array(17000).fill(42);
  const client = new WebDavTransport({...base, maxResponseBytes:bytes.length}, async () =>
    new Response(new ReadableStream({ start(c) {
      c.enqueue(bytes.slice(0, 8000)); c.enqueue(bytes.slice(8000)); c.close();
    }})));
  assert.deepEqual((await client.get("file.md")).body, bytes);
});

test("redirects blocked without sending a second request; location and response body not exposed", async t => {
  const f = await fixture(t, (_req, res) => res.writeHead(302, {Location:"https://outside.example.invalid/secret"}).end("private"));
  await assert.rejects(f.client.get("note.md"), transportError("REDIRECT_BLOCKED", 302));
  assert.equal(f.requests.length, 1);
  assert.equal(f.urls.length, 1);
});

test("same-origin redirects also blocked", async t => {
  const f = await fixture(t, (_req, res) => res.writeHead(307, {Location:"/dav/other/private.md"}).end());
  await assert.rejects(f.client.get("note.md"), transportError("REDIRECT_BLOCKED", 307));
  assert.equal(f.requests.length, 1);
});

test("timeout covers headers", async t => {
  const f = await fixture(t, () => {}, {timeoutMs:150});
  await assert.rejects(f.client.get("note.md"), transportError("TIMEOUT"));
});

test("timeout covers streamed body", async t => {
  const f = await fixture(t, (_req, res) => { res.writeHead(200); res.write("partial"); }, {timeoutMs:150});
  await assert.rejects(f.client.get("note.md"), transportError("TIMEOUT"));
});

for (const [status, code] of [
  [400,"INVALID_REQUEST"], [401,"AUTHENTICATION_FAILED"], [403,"ACCESS_DENIED"],
  [404,"NOT_FOUND"], [405,"METHOD_UNSUPPORTED"], [409,"CONFLICT"], [412,"CONFLICT"],
  [413,"REQUEST_TOO_LARGE"], [423,"LOCKED"], [429,"RATE_LIMITED"], [500,"UPSTREAM_ERROR"],
  [501,"METHOD_UNSUPPORTED"], [507,"UPSTREAM_ERROR"], [206,"UNEXPECTED_STATUS"],
] as const) {
  test("sanitized status " + status + " -> " + code, async () => {
    const client = new WebDavTransport(base, async () =>
      new Response("synthetic-private-body", {status}));
    await assert.rejects(client.get("note.md"), transportError(code, status));
  });
}

test("unexpected create/update/move statuses fail closed", async () => {
  const client = new WebDavTransport(base, async () => new Response(null, {status:204}));
  await assert.rejects(client.create("note.md", utf8("x")), transportError("UNEXPECTED_STATUS", 204));
  await assert.rejects(client.move("a.md", "b.md", '"v1"'), transportError("UNEXPECTED_STATUS", 204));
  const wrong = new WebDavTransport(base, async () => new Response(null, {status:201}));
  await assert.rejects(wrong.update("note.md", utf8("x"), '"v1"'), transportError("UNEXPECTED_STATUS", 201));
});

test("network exception details and credentials never exposed", async () => {
  const client = new WebDavTransport(base, async () => { throw new Error("private " + MOCK_PASSWORD); });
  await assert.rejects(client.get("note.md"), (err: unknown) => {
    assert.ok(err instanceof TransportError);
    assert.equal(err.message, "NETWORK_ERROR");
    assert.equal(err.cause, undefined);
    assert.ok(!String(err).includes(MOCK_PASSWORD));
    return true;
  });
  assert.equal(JSON.stringify(client), "{}");
});

test("invalid credentials or bounds rejected without a request", () => {
  for (const overrides of [
    {username:""}, {username:"invalid:name"}, {username:"a\nb"}, {password:""},
    {password:"a\r\nb"}, {password:"\ud800"}, {username:"\ud800",password:"\udc00"}, {password:"x".repeat(4097)},
    {timeoutMs:0}, {timeoutMs:Infinity}, {maxRequestBytes:-1}, {maxResponseBytes:17*1024*1024},
  ]) assert.throws(() => new WebDavTransport({...base,...overrides}), transportError("INVALID_CONFIG"));
});

test("UTF-8 Basic auth, no ambient credentials, no redirects, HTTPS target", async () => {
  const fetchClient: FetchClient = async (url, init) => {
    assert.equal(url, MOCK_ORIGIN + "/dav/vault/note.md");
    assert.equal(new Headers(init.headers).get("authorization"),
      "Basic " + Buffer.from("føø:päss:🥚").toString("base64"));
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    return new Response("ok", {headers:{ETag:'W/"weak"'}});
  };
  const client = new WebDavTransport({...base,username:"føø",password:"päss:🥚"}, fetchClient);
  assert.equal((await client.get("note.md")).etag, 'W/"weak"');
});

test("malformed read ETag treated as absent", async () => {
  const client = new WebDavTransport(base, async () => new Response("ok", {headers:{ETag:"*"}}));
  assert.equal((await client.get("note.md")).etag, null);
});

test("mock rejects wrong credentials", async t => {
  const f = await fixture(t, () => assert.fail("unauthorized request reached handler"), {password:"wrong"});
  await assert.rejects(f.client.get("note.md"), transportError("AUTHENTICATION_FAILED", 401));
});

test("malformed declared response length rejected", async () => {
  const client = new WebDavTransport(base, async () => new Response("x", {headers:{"Content-Length":"not-a-number"}}));
  await assert.rejects(client.get("file.md"), transportError("RESPONSE_TOO_LARGE", 200));
});

test("failed response stream is sanitized", async () => {
  const client = new WebDavTransport(base, async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error("synthetic-private-stream-error")); },
  })));
  await assert.rejects(client.get("file.md"), transportError("NETWORK_ERROR"));
});

test("disallowed redirect response is cancelled without reading its body", async () => {
  let cancelled = false;
  const client = new WebDavTransport(base, async () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), {status:302, headers:{Location:"https://outside.example.invalid/"}}));
  await assert.rejects(client.get("file.md"), transportError("REDIRECT_BLOCKED", 302));
  assert.equal(cancelled, true);
});

test("oversized explicit content type is rejected rather than treated as absent", async () => {
  const client = new WebDavTransport(base, async () =>
    new Response("data", {headers:{"Content-Type":"text/html; x="+"x".repeat(513)}}));
  await assert.rejects(client.get("file.md"), transportError("INVALID_RESPONSE", 200));
});

test("MOVE rejects missing source ETag at the transport boundary", () => {
  const client = new WebDavTransport(base, async () => { assert.fail("must not fetch"); });
  assert.throws(() => client.move("a.md", "b.md", undefined as unknown as string), transportError("INVALID_REQUEST"));
});
