import type { WebDavTransport } from "../webdav/transport.ts";
import { parseMultistatus, ReadServiceError, type DavEntry } from "../webdav/multistatus.ts";

export type ReadTransport = Pick<WebDavTransport, "get" | "propfind" | "relativePathFromHref">;
export interface FileMetadata extends Omit<DavEntry, "href"> { path: string; }
export interface DirectoryListing { directory: FileMetadata; entries: FileMetadata[]; }
export interface TextFile {
  path: string;
  content: string;
  size: number;
  etag: string | null;
  contentType: string | null;
}

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 1000;

function validTextType(value: string | null): boolean {
  if (value === null) return true;
  const [media, ...params] = value.split(";");
  if (!["text/plain","text/markdown","text/x-markdown","application/markdown","application/octet-stream"].includes(media.trim().toLowerCase())) return false;
  // Only UTF-8 if the provider explicitly declares a charset.
  for (const param of params) {
    const m = /^\s*charset\s*=\s*(?:"([^"]*)"|([^\s";]+))\s*$/i.exec(param);
    if (m && !/^utf-8$/i.test(m[1] ?? m[2])) return false;
    if (!m && /^\s*charset\b/i.test(param)) return false;
  }
  return true;
}

export class WebDavReadService {
  readonly #transport: ReadTransport;
  readonly #maxFileBytes: number;
  readonly #maxEntries: number;

  constructor(transport: ReadTransport, limits: {maxFileBytes?: number; maxEntries?: number} = {}) {
    this.#transport = transport;
    this.#maxFileBytes = limits.maxFileBytes === undefined ? DEFAULT_MAX_FILE_BYTES : limits.maxFileBytes;
    this.#maxEntries = limits.maxEntries === undefined ? DEFAULT_MAX_ENTRIES : limits.maxEntries;
    if (!Number.isSafeInteger(this.#maxFileBytes) || this.#maxFileBytes < 1 || this.#maxFileBytes > MAX_FILE_BYTES ||
        !Number.isSafeInteger(this.#maxEntries) || this.#maxEntries < 1 || this.#maxEntries > DEFAULT_MAX_ENTRIES) {
      throw new RangeError("INVALID_READ_LIMIT");
    }
  }

  async #metadata(path: string | null, depth: 0 | 1, collection: boolean): Promise<FileMetadata[]> {
    const response = await this.#transport.propfind(path, depth, collection);
    const result: FileMetadata[] = [];
    const seen = new Set<string>();
    for (const entry of parseMultistatus(response.body)) {
      const {href, ...properties} = entry;
      const decoded = this.#transport.relativePathFromHref(href);
      if (seen.has(decoded)) throw new ReadServiceError("INVALID_DAV_RESPONSE");
      seen.add(decoded);
      result.push({path:decoded, ...properties});
    }
    return result;
  }

  async getFileMetadata(path: string | null = null, collection = false): Promise<FileMetadata> {
    const target = path ?? "";
    const entries = await this.#metadata(path, 0, collection);
    if (entries.length !== 1 || entries[0].path !== target) throw new ReadServiceError("INVALID_DAV_RESPONSE");
    return entries[0];
  }

  async listFiles(path: string | null = null): Promise<DirectoryListing> {
    const target = path ?? "";
    const all = await this.#metadata(path, 1, true);
    const directory = all.find(entry => entry.path === target);
    if (!directory) throw new ReadServiceError("INVALID_DAV_RESPONSE");
    if (directory.kind !== "folder") throw new ReadServiceError("NOT_DIRECTORY");
    const prefix = target ? target + "/" : "";
    const entries = all.filter(entry => entry.path !== target);
    if (entries.length > this.#maxEntries) throw new ReadServiceError("TOO_MANY_ENTRIES");
    for (const entry of entries) {
      if (!entry.path.startsWith(prefix) || !entry.path.slice(prefix.length) ||
          entry.path.slice(prefix.length).includes("/")) throw new ReadServiceError("INVALID_DAV_RESPONSE");
    }
    return {directory, entries};
  }

  async readFile(path: string): Promise<TextFile> {
    if (typeof path !== "string" || !/\.(?:md|markdown|txt)$/i.test(path)) {
      throw new ReadServiceError("UNSUPPORTED_FILE_TYPE");
    }
    const response = await this.#transport.get(path);
    if (response.body.byteLength > this.#maxFileBytes) throw new ReadServiceError("FILE_TOO_LARGE");
    if (!validTextType(response.contentType)) throw new ReadServiceError("UNSUPPORTED_FILE_TYPE");
    try {
      // ignoreBOM:true retains any UTF-8 BOM, and fatal prevents replacement characters.
      const content = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(response.body);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(content)) throw new ReadServiceError("INVALID_TEXT");
      return {path, content, size:response.body.byteLength, etag:response.etag, contentType:response.contentType};
    } catch {
      throw new ReadServiceError("INVALID_TEXT");
    }
  }
}
