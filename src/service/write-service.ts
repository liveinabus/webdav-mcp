import { isStrongEtag, TransportError, type DavResponse, type WebDavTransport } from "../webdav/transport.ts";
import { WebDavReadService, type ReadTransport, type TextFile } from "./read-service.ts";
import { DEFAULT_MAX_FILE_BYTES, isPlainText, isTextFilePath, validFileLimit, validTextType } from "./text-policy.ts";

export type WriteTransport = ReadTransport & Pick<WebDavTransport,
  "validateChildPath" | "create" | "update" | "createFolder" | "move">;

export type WriteErrorCode =
  | "UNSUPPORTED_FILE_TYPE" | "INVALID_TEXT" | "FILE_TOO_LARGE" | "INVALID_ETAG"
  | "ETAG_UNAVAILABLE" | "CONFLICT" | "NOT_FILE" | "SAME_PATH"
  | "FOLDER_CREATE_REJECTED" | "OUTCOME_UNCERTAIN";

export class WriteServiceError extends Error {
  readonly code: WriteErrorCode;
  readonly status: number | undefined;
  constructor(code: WriteErrorCode, status?: number) {
    super(code);
    this.name = "WriteServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface FileWriteResult {
  operation: "created" | "updated";
  path: string;
  size: number;
  status: number;
  /** Only a strong validator may be used for another write. */
  etag: string | null;
  requiresRead: boolean;
}
export interface FolderWriteResult { operation: "folder_created"; path: string; status: number; }
export interface MoveResult {
  operation: "moved";
  source: string;
  path: string;
  status: number;
  etag: null;
  requiresRead: true;
}

const uncertain = new Set([
  "TIMEOUT", "NETWORK_ERROR", "UPSTREAM_ERROR", "UNEXPECTED_STATUS",
  "INVALID_RESPONSE", "RESPONSE_TOO_LARGE", "REDIRECT_BLOCKED",
]);

/** Acknowledged writes are never retried, even if the outcome is uncertain. */
export class WebDavWriteService {
  readonly #transport: WriteTransport;
  readonly #reader: WebDavReadService;
  readonly #maxFileBytes: number;

  constructor(transport: WriteTransport, limits: {maxFileBytes?: number} = {}) {
    this.#transport = transport;
    this.#maxFileBytes = limits.maxFileBytes === undefined ? DEFAULT_MAX_FILE_BYTES : limits.maxFileBytes;
    if (!validFileLimit(this.#maxFileBytes)) throw new RangeError("INVALID_WRITE_LIMIT");
    // Use the same transport, trust boundary and size policy for read preflights.
    this.#reader = new WebDavReadService(transport, {maxFileBytes:this.#maxFileBytes});
  }

  #filePath(path: string): void {
    this.#transport.validateChildPath(path);
    if (!isTextFilePath(path)) throw new WriteServiceError("UNSUPPORTED_FILE_TYPE");
  }

  #encode(content: string): Uint8Array {
    if (typeof content !== "string") throw new WriteServiceError("INVALID_TEXT");
    // Every well-formed UTF-16 code unit uses at least one UTF-8 byte.
    if (content.length > this.#maxFileBytes) throw new WriteServiceError("FILE_TOO_LARGE");
    if (!isPlainText(content)) throw new WriteServiceError("INVALID_TEXT");
    const bytes = new TextEncoder().encode(content);
    if (bytes.byteLength > this.#maxFileBytes) throw new WriteServiceError("FILE_TOO_LARGE");
    return bytes;
  }

  #etag(value: string): void {
    if (!isStrongEtag(value)) throw new WriteServiceError("INVALID_ETAG");
  }

  // Check that the source is a supported, bounded text file, not a collection
  // named *.md, and that the caller's validator still identifies its contents.
  // The final mutation must still send If-Match; preflight is not a lock.
  async #existing(path: string, expected: string): Promise<TextFile> {
    const meta = await this.#reader.getFileMetadata(path);
    if (meta.kind !== "file") throw new WriteServiceError("NOT_FILE");
    if (meta.size !== null && meta.size > this.#maxFileBytes) throw new WriteServiceError("FILE_TOO_LARGE");
    if (!validTextType(meta.contentType)) throw new WriteServiceError("UNSUPPORTED_FILE_TYPE");
    if (isStrongEtag(meta.etag) && meta.etag !== expected) throw new WriteServiceError("CONFLICT");
    const current = await this.#reader.readFile(path);
    if (!isStrongEtag(current.etag)) throw new WriteServiceError("ETAG_UNAVAILABLE");
    if (current.etag !== expected) throw new WriteServiceError("CONFLICT");
    return current;
  }

  async #mutate(operation: () => Promise<DavResponse>, folder = false): Promise<DavResponse> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TransportError) {
        if (uncertain.has(error.code) || (error.status !== undefined && error.status >= 500)) throw new WriteServiceError("OUTCOME_UNCERTAIN", error.status);
        if (folder && error.status === 405) {
          // MKCOL 405 may be an existing resource or unsupported/disallowed method.
          // Do not claim it was created or retry using another method.
          throw new WriteServiceError("FOLDER_CREATE_REJECTED", 405);
        }
      }
      throw error;
    }
  }

  #writeResult(operation: FileWriteResult["operation"], path: string, size: number,
    response: DavResponse, unusableEtag?: string): FileWriteResult {
    const etag = isStrongEtag(response.etag) && response.etag !== unusableEtag ? response.etag : null;
    return {operation,path,size,status:response.status,etag,requiresRead:etag === null};
  }

  async createFile(path: string, content: string): Promise<FileWriteResult> {
    this.#filePath(path);
    const bytes = this.#encode(content);
    // No check-then-unconditional write; transport applies If-None-Match: *.
    const response = await this.#mutate(() => this.#transport.create(path, bytes));
    return this.#writeResult("created", path, bytes.byteLength, response);
  }

  async updateFile(path: string, content: string, expectedEtag: string): Promise<FileWriteResult> {
    this.#filePath(path);
    const bytes = this.#encode(content);
    this.#etag(expectedEtag);
    const current = await this.#existing(path, expectedEtag);
    const response = await this.#mutate(() => this.#transport.update(path, bytes, expectedEtag));
    // Changed data carrying the old strong validator is not useful as a new version.
    return this.#writeResult("updated", path, bytes.byteLength, response,
      content === current.content ? undefined : expectedEtag);
  }

  async createFolder(path: string): Promise<FolderWriteResult> {
    this.#transport.validateChildPath(path);
    const response = await this.#mutate(() => this.#transport.createFolder(path), true);
    return {operation:"folder_created",path,status:response.status};
  }

  async moveFile(source: string, destination: string, expectedEtag: string): Promise<MoveResult> {
    // Validate both paths before *any* network request.
    this.#filePath(source);
    this.#filePath(destination);
    if (source === destination) throw new WriteServiceError("SAME_PATH");
    this.#etag(expectedEtag);
    await this.#existing(source, expectedEtag);
    const response = await this.#mutate(() => this.#transport.move(source, destination, expectedEtag));
    // MOVE's response ETag is not assumed to describe the destination version.
    return {operation:"moved",source,path:destination,status:response.status,etag:null,requiresRead:true};
  }
}
