/** URL construction only: no network, secrets, or host-specific dependencies. */
export class PathPolicyError extends Error {
  readonly code: "INVALID_ENDPOINT" | "INVALID_ROOT" | "INVALID_PATH" | "INVALID_HREF";

  constructor(code: PathPolicyError["code"]) {
    super(code);
    this.code = code;
    this.name = "PathPolicyError";
  }
}

type ErrorCode = PathPolicyError["code"];
const forbidden = /[\\/:\x00-\x1f\x7f-\x9f%;]/u;

function encodeSegment(segment: string, code: ErrorCode): string {
  // Test compatibility-normalized form defensively, but preserve original Unicode.
  const normalized = segment.normalize("NFKC");
  if (
    !segment || segment !== segment.trim() || normalized !== normalized.trim() ||
    forbidden.test(segment) || forbidden.test(normalized) ||
    normalized === "." || normalized === ".." ||
    normalized.endsWith(".")
  ) {
    throw new PathPolicyError(code);
  }
  try {
    // encodeURIComponent throws for unpaired UTF-16 surrogates.
    return encodeURIComponent(segment).replace(/[!'()*]/g, char =>
      "%" + char.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    throw new PathPolicyError(code);
  }
}

function encodeRelative(path: string, code: ErrorCode): string {
  if (typeof path !== "string" || !path || path.length > 4096) {
    throw new PathPolicyError(code);
  }
  const encoded = path.split("/").map(segment => encodeSegment(segment, code)).join("/");
  if (encoded.length > 16384) throw new PathPolicyError(code);
  return encoded;
}

function rootPath(root: string): string {
  // Explicit absolute-looking configuration path, relative to the endpoint.
  // "/" deliberately selects the endpoint directory itself.
  if (typeof root !== "string" || !root.startsWith("/")) {
    throw new PathPolicyError("INVALID_ROOT");
  }
  if (root === "/") return "";
  const withoutEdges = root.slice(1).replace(/\/$/, "");
  return encodeRelative(withoutEdges, "INVALID_ROOT") + "/";
}

function endpointUrl(value: string, maxLength = 4096): string {
  // Validate raw text before WHATWG URL can normalize away dot segments.
  if (typeof value !== "string" || value.length > maxLength || /[\\\s\x00-\x1f\x7f-\x9f]/u.test(value)) {
    throw new PathPolicyError("INVALID_ENDPOINT");
  }
  const parts = /^https:\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
  if (!parts || /[@%]/u.test(parts[1])) {
    throw new PathPolicyError("INVALID_ENDPOINT");
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
      throw new PathPolicyError("INVALID_ENDPOINT");
    }
    const rawPath = parts[2] ?? "/";
    if (rawPath === "/") return url.origin + "/";
    const segments = rawPath.slice(1).replace(/\/$/, "").split("/");
    const canonical = segments.map(segment =>
      encodeSegment(decodeURIComponent(segment), "INVALID_ENDPOINT"));
    return url.origin + "/" + canonical.join("/") + "/";
  } catch {
    throw new PathPolicyError("INVALID_ENDPOINT");
  }
}

/**
 * The administrator approves one HTTPS endpoint and a root under it.
 * Model-facing paths are decoded, relative, nonempty names. Root access is
 * a distinct operation. The transport must still disable redirects and
 * never accept server-returned URLs or arbitrary caller URLs as targets.
 */
export class WebDavPathPolicy {
  readonly #root: string;

  constructor(config: { baseUrl: string; root: string }) {
    this.#root = endpointUrl(config.baseUrl) + rootPath(config.root);
  }

  rootUrl(): string {
    return this.#root;
  }

  /** Convert an untrusted DAV href into a decoded root-relative path, never a request URL. */
  relativePathFromHref(href: string): string {
    try {
      if (typeof href !== "string" || !href || href.startsWith("//")) {
        throw new PathPolicyError("INVALID_HREF");
      }
      const origin = new URL(this.#root).origin;
      // endpointUrl validates raw segments before URL normalization and canonicalizes
      // equivalent encodings. Its trailing slash lets us compare full segment prefixes.
      const candidate = endpointUrl(href.startsWith("/") ? origin + href : href, 65536);
      if (!candidate.startsWith(this.#root)) throw new PathPolicyError("INVALID_HREF");
      if (candidate === this.#root) return "";
      const relative = candidate.slice(this.#root.length, -1).split("/").map(decodeURIComponent).join("/");
      if (this.childUrl(relative, true) !== candidate) throw new PathPolicyError("INVALID_HREF");
      return relative;
    } catch {
      throw new PathPolicyError("INVALID_HREF");
    }
  }

  childUrl(relativePath: string, collection = false): string {
    return this.#root + encodeRelative(relativePath, "INVALID_PATH") + (collection ? "/" : "");
  }
}
