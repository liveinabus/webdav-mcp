import { TransportError, type WebDavTransport } from "../webdav/transport.ts";
import { parseMultistatus, ReadServiceError, type DavEntry } from "../webdav/multistatus.ts";
import { DEFAULT_MAX_FILE_BYTES, isPlainText, isTextFilePath, validFileLimit, validTextType } from "./text-policy.ts";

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

const DEFAULT_MAX_ENTRIES = 1000;

export class WebDavReadService {
  readonly #transport: ReadTransport;
  readonly #maxFileBytes: number;
  readonly #maxEntries: number;

  constructor(transport: ReadTransport, limits: {maxFileBytes?: number; maxEntries?: number} = {}) {
    this.#transport = transport;
    this.#maxFileBytes = limits.maxFileBytes === undefined ? DEFAULT_MAX_FILE_BYTES : limits.maxFileBytes;
    this.#maxEntries = limits.maxEntries === undefined ? DEFAULT_MAX_ENTRIES : limits.maxEntries;
    if (!validFileLimit(this.#maxFileBytes) ||
        !Number.isSafeInteger(this.#maxEntries) || this.#maxEntries < 1 || this.#maxEntries > DEFAULT_MAX_ENTRIES) {
      throw new RangeError("INVALID_READ_LIMIT");
    }
  }

  async #metadata(path: string | null, depth: 0 | 1, collection: boolean, signal?: AbortSignal): Promise<FileMetadata[]> {
    const response = await this.#transport.propfind(path, depth, collection, signal);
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

  async listFiles(path: string | null = null, signal?: AbortSignal): Promise<DirectoryListing> {
    const target = path ?? "";
    const all = await this.#metadata(path, 1, true, signal);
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

  async readFile(path: string, options: {signal?: AbortSignal; maxBytes?: number} = {}): Promise<TextFile> {
    if (!isTextFilePath(path)) {
      throw new ReadServiceError("UNSUPPORTED_FILE_TYPE");
    }
    if (options.maxBytes !== undefined && !validFileLimit(options.maxBytes)) throw new RangeError("INVALID_READ_LIMIT");
    const cap = Math.min(options.maxBytes ?? this.#maxFileBytes, this.#maxFileBytes);
    let response;
    try {
      response = await this.#transport.get(path, {signal:options.signal,
        maxResponseBytes:options.maxBytes === undefined ? undefined : cap});
    } catch (error) {
      if (options.maxBytes !== undefined && error instanceof TransportError && error.code === "RESPONSE_TOO_LARGE") {
        throw new ReadServiceError("FILE_TOO_LARGE");
      }
      throw error;
    }
    if (response.body.byteLength > cap) throw new ReadServiceError("FILE_TOO_LARGE");
    if (!validTextType(response.contentType)) throw new ReadServiceError("UNSUPPORTED_FILE_TYPE");
    try {
      // ignoreBOM:true retains any UTF-8 BOM, and fatal prevents replacement characters.
      const content = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(response.body);
      if (!isPlainText(content)) throw new ReadServiceError("INVALID_TEXT");
      return {path, content, size:response.body.byteLength, etag:response.etag, contentType:response.contentType};
    } catch {
      throw new ReadServiceError("INVALID_TEXT");
    }
  }
}
