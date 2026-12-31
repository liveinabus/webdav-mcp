import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import type { FetchClient } from "../../src/webdav/transport.ts";

export interface MockRequest {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}
export type Handler = (request: MockRequest, response: ServerResponse) => unknown;

export const MOCK_ORIGIN = "https://webdav.example.invalid";
export const MOCK_ROOT = "/dav/vault/";
export const MOCK_USERNAME = "fixture";
export const MOCK_PASSWORD = "synthetic-password";
export const MOCK_AUTH = "Basic " + Buffer.from(MOCK_USERNAME + ":" + MOCK_PASSWORD).toString("base64");

/**
 * Local HTTP fixture. The test-only fetch adapter asserts the configured HTTPS
 * origin and maps it onto loopback; production never performs this mapping.
 */
export async function mockWebDav(handler: Handler) {
  const requests: MockRequest[] = [];
  const urls: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const request = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) };
      requests.push(request);
      if (req.headers.authorization !== MOCK_AUTH) {
        res.writeHead(401).end("unauthorized");
        return;
      }
      await handler(request, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind");
  const local = "http://127.0.0.1:" + address.port;
  const fetchClient: FetchClient = (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, MOCK_ORIGIN);
    assert.ok(target.pathname.startsWith(MOCK_ROOT));
    assert.equal(target.search, "");
    assert.equal(target.hash, "");
    assert.equal(init.redirect, "manual");
    urls.push(url);
    return fetch(local + target.pathname, init);
  };
  return {
    requests, urls, fetchClient,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
