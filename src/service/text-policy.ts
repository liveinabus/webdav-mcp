/** Shared read/write validation. No host, WebDAV or MCP dependencies. */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export function isTextFilePath(path: unknown): path is string {
  return typeof path === "string" && /\.(?:md|markdown|txt)$/i.test(path);
}

export function isPlainText(content: unknown): content is string {
  return typeof content === "string" &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(content);
}

export function validFileLimit(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_FILE_BYTES;
}

export function validTextType(value: string | null): boolean {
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
