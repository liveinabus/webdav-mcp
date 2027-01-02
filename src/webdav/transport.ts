import { WebDavPathPolicy } from "../policy/path-policy.ts";

export type FetchClient = (url: string, init: RequestInit) => Promise<Response>;

export type TransportErrorCode =
  | "INVALID_CONFIG" | "INVALID_REQUEST" | "REQUEST_TOO_LARGE" | "RESPONSE_TOO_LARGE"
  | "AUTHENTICATION_FAILED" | "ACCESS_DENIED" | "NOT_FOUND" | "CONFLICT"
  | "LOCKED" | "RATE_LIMITED" | "METHOD_UNSUPPORTED" | "REDIRECT_BLOCKED"
  | "TIMEOUT" | "CANCELLED" | "NETWORK_ERROR" | "UPSTREAM_ERROR" | "UNEXPECTED_STATUS" | "INVALID_RESPONSE";

export class TransportError extends Error {
  readonly code: TransportErrorCode;
  readonly status: number | undefined;
  constructor(code: TransportErrorCode, status?: number) {
    super(code);
    this.name = "TransportError";
    this.code = code;
    this.status = status;
  }
}

export interface TransportConfig {
  baseUrl: string;
  root: string;
  username: string;
  password: string;
  timeoutMs?: number;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
}

export interface DavResponse {
  readonly status: number;
  readonly body: Uint8Array;
  readonly etag: string | null;
  readonly contentType: string | null;
}

type Method = "GET" | "PROPFIND" | "PUT" | "MKCOL" | "MOVE";
export interface ReadRequestOptions { signal?: AbortSignal; maxResponseBytes?: number; }
const encoder = new TextEncoder();
const PROPERTIES = encoder.encode(
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getetag/>' +
  '<D:getcontentlength/><D:getcontenttype/><D:getlastmodified/></D:prop></D:propfind>',
);

function limit(value: number | undefined, fallback: number, max: number): number {
  const n = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new TransportError("INVALID_CONFIG");
  return n;
}

function basicAuth(username: string, password: string): string {
  if (
    typeof username !== "string" || typeof password !== "string" ||
    !username || !password || username.length + password.length > 4096 || username.includes(":") ||
    /[\x00-\x1f\x7f-\x9f]/u.test(username + password) ||
    /[\uD800-\uDFFF]/u.test(username + ":" + password)
  ) throw new TransportError("INVALID_CONFIG");
  const bytes = encoder.encode(username + ":" + password);
  if (bytes.byteLength > 4096) throw new TransportError("INVALID_CONFIG");
  return "Basic " + btoa(String.fromCharCode(...bytes));
}

export function isValidEtag(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 &&
    /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/u.test(value) &&
    !/[\r\n]/u.test(value);
}

export function isStrongEtag(value: unknown): value is string {
  return isValidEtag(value) && !value.startsWith("W/");
}

function strongEtag(value: string): string {
  if (!isStrongEtag(value)) {
    throw new TransportError("INVALID_REQUEST");
  }
  return value;
}

function statusError(status: number): TransportError {
  const codes: Record<number, TransportErrorCode> = {
    400: "INVALID_REQUEST", 401: "AUTHENTICATION_FAILED", 403: "ACCESS_DENIED",
    404: "NOT_FOUND", 405: "METHOD_UNSUPPORTED", 409: "CONFLICT",
    412: "CONFLICT", 413: "REQUEST_TOO_LARGE", 423: "LOCKED",
    429: "RATE_LIMITED", 501: "METHOD_UNSUPPORTED", 507: "UPSTREAM_ERROR",
  };
  const code = status >= 300 && status < 400 ? "REDIRECT_BLOCKED" :
    codes[status] ?? (status >= 500 ? "UPSTREAM_ERROR" : "UNEXPECTED_STATUS");
  return new TransportError(code, status);
}

function cancelBody(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => {});
}

async function readBody(response: Response, max: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > max)) {
    cancelBody(response);
    throw new TransportError("RESPONSE_TOO_LARGE", response.status);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  let bytes = new Uint8Array(Math.min(max, 8192));
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = total + value.byteLength;
      if (next > max) {
        void reader.cancel().catch(() => {});
        throw new TransportError("RESPONSE_TOO_LARGE", response.status);
      }
      if (next > bytes.byteLength) {
        const expanded = new Uint8Array(Math.min(max, Math.max(next, bytes.byteLength * 2)));
        expanded.set(bytes.subarray(0, total));
        bytes = expanded;
      }
      bytes.set(value, total);
      total = next;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes.slice(0, total);
}

/**
 * Server-side transport. No caller-supplied URLs, headers, methods, or auth.
 * The fetch dependency is a trusted host adapter (production uses global fetch).
 * Responses are bounded raw data; XML parsing and file semantics live above it.
 */
export class WebDavTransport {
  readonly #policy: WebDavPathPolicy;
  readonly #authorization: string;
  readonly #fetch: FetchClient;
  readonly #timeoutMs: number;
  readonly #maxRequestBytes: number;
  readonly #maxResponseBytes: number;

  constructor(config: TransportConfig, fetchClient: FetchClient = globalThis.fetch.bind(globalThis)) {
    this.#policy = new WebDavPathPolicy(config);
    this.#authorization = basicAuth(config.username, config.password);
    this.#fetch = fetchClient;
    this.#timeoutMs = limit(config.timeoutMs, 15000, 120000);
    this.#maxRequestBytes = limit(config.maxRequestBytes, 1024 * 1024, 16 * 1024 * 1024);
    this.#maxResponseBytes = limit(config.maxResponseBytes, 4 * 1024 * 1024, 16 * 1024 * 1024);
  }

  validateChildPath(path: string): void {
    this.#policy.childUrl(path);
  }

  relativePathFromHref(href: string): string {
    return this.#policy.relativePathFromHref(href);
  }

  propfind(path: string | null, depth: 0 | 1, collection = false, signal?: AbortSignal): Promise<DavResponse> {
    if (depth !== 0 && depth !== 1) throw new TransportError("INVALID_REQUEST");
    return this.#request("PROPFIND",
      path === null ? this.#policy.rootUrl() : this.#policy.childUrl(path, collection),
      [207], { Depth: String(depth), "Content-Type": "application/xml; charset=utf-8" }, PROPERTIES, {signal});
  }

  get(path: string, options: ReadRequestOptions = {}): Promise<DavResponse> {
    return this.#request("GET", this.#policy.childUrl(path), [200], {}, undefined, options);
  }

  create(path: string, body: Uint8Array): Promise<DavResponse> {
    if (!(body instanceof Uint8Array)) throw new TransportError("INVALID_REQUEST");
    return this.#request("PUT", this.#policy.childUrl(path), [201],
      { "If-None-Match": "*", "Content-Type": "text/plain; charset=utf-8" }, body);
  }

  update(path: string, body: Uint8Array, etag: string): Promise<DavResponse> {
    if (!(body instanceof Uint8Array)) throw new TransportError("INVALID_REQUEST");
    return this.#request("PUT", this.#policy.childUrl(path), [200, 204],
      { "If-Match": strongEtag(etag), "Content-Type": "text/plain; charset=utf-8" }, body);
  }

  createFolder(path: string): Promise<DavResponse> {
    return this.#request("MKCOL", this.#policy.childUrl(path, true), [201]);
  }

  move(source: string, destination: string, sourceEtag: string): Promise<DavResponse> {
    const from = this.#policy.childUrl(source);
    const to = this.#policy.childUrl(destination);
    if (from === to) throw new TransportError("INVALID_REQUEST");
    const headers: Record<string, string> = { Destination: to, Overwrite: "F", "If-Match": strongEtag(sourceEtag) };
    return this.#request("MOVE", from, [201], headers);
  }

  async #request(method: Method, url: string, expected: readonly number[],
    headers: Record<string, string> = {}, body?: Uint8Array, options: ReadRequestOptions = {}): Promise<DavResponse> {
    if (body !== undefined && !(body instanceof Uint8Array)) throw new TransportError("INVALID_REQUEST");
    if (body && body.byteLength > this.#maxRequestBytes) throw new TransportError("REQUEST_TOO_LARGE");
    const maxResponseBytes = options.maxResponseBytes === undefined ? this.#maxResponseBytes :
      Math.min(this.#maxResponseBytes, limit(options.maxResponseBytes, this.#maxResponseBytes, 16 * 1024 * 1024));
    const controller = new AbortController();
    const external = options.signal;
    const cancel = () => controller.abort();
    const abortError = () => new TransportError(external?.aborted ? "CANCELLED" : "TIMEOUT");
    if (external?.aborted) throw abortError();
    external?.addEventListener("abort", cancel, {once:true});
    const timer = setTimeout(cancel, this.#timeoutMs);
    try {
      const response = await this.#fetch(url, {
        method,
        headers: { ...headers, Authorization: this.#authorization },
        body: body === undefined ? undefined : new Uint8Array(body),
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        cancelBody(response);
        throw abortError();
      }
      if (response.redirected || response.type === "opaqueredirect") {
        cancelBody(response);
        throw new TransportError("REDIRECT_BLOCKED");
      }
      if (!expected.includes(response.status)) {
        cancelBody(response);
        throw statusError(response.status);
      }
      const bytes = await readBody(response, maxResponseBytes);
      if (controller.signal.aborted) throw abortError();
      const tag = response.headers.get("etag");
      const type = response.headers.get("content-type");
      if (type !== null && (!type || type.length > 512 || /[\x00-\x1f\x7f-\x9f]/u.test(type))) {
        throw new TransportError("INVALID_RESPONSE", response.status);
      }
      return {
        status: response.status,
        body: bytes,
        etag: isValidEtag(tag) ? tag : null,
        contentType: type,
      };
    } catch (error) {
      if (controller.signal.aborted) throw abortError();
      if (error instanceof TransportError) throw error;
      // Never expose request URLs, headers, response text, or fetch exception messages.
      throw new TransportError("NETWORK_ERROR");
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", cancel);
    }
  }
}
