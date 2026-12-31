import { SaxesParser } from "saxes";
import { isValidEtag } from "./transport.ts";

export type ReadErrorCode =
  | "INVALID_DAV_RESPONSE" | "DAV_ENTRY_ERROR" | "TOO_MANY_ENTRIES"
  | "NOT_FOUND" | "NOT_DIRECTORY" | "UNSUPPORTED_FILE_TYPE" | "INVALID_TEXT" | "FILE_TOO_LARGE";

export class ReadServiceError extends Error {
  readonly code: ReadErrorCode;
  readonly status: number | undefined;
  constructor(code: ReadErrorCode, status?: number) {
    super(code);
    this.name = "ReadServiceError";
    this.code = code;
    this.status = status;
  }
}

const DAV = "DAV:";
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_NODES = 30000;
const MAX_DEPTH = 32;
const MAX_TEXT = 65536;
const MAX_RESPONSES = 1001;

interface XmlNode {
  uri: string;
  local: string;
  text: string;
  children: XmlNode[];
}

function invalid(): never { throw new ReadServiceError("INVALID_DAV_RESPONSE"); }

function parseXml(bytes: Uint8Array): XmlNode {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_XML_BYTES) invalid();
  // A namespace-aware parser verifies well-formedness. No DTDs or custom entities.
  try {
    const xml = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
    const stack: XmlNode[] = [];
    let root: XmlNode | undefined;
    let nodes = 0;
    const parser = new SaxesParser({xmlns:true});
    parser.on("error", invalid);
    parser.on("doctype", invalid);
    parser.on("xmldecl", declaration => {
      if (declaration.encoding && !/^utf-8$/i.test(declaration.encoding)) invalid();
      if (declaration.version && declaration.version !== "1.0") invalid();
    });
    parser.on("opentag", tag => {
      if (++nodes > MAX_NODES || stack.length >= MAX_DEPTH) invalid();
      const node: XmlNode = {uri:tag.uri, local:tag.local, children:[], text:""};
      const parent = stack.at(-1);
      if (parent) parent.children.push(node);
      else { if (root) invalid(); root = node; }
      stack.push(node);
    });
    parser.on("closetag", () => { stack.pop(); });
    function addText(text: string) {
      const node = stack.at(-1);
      if (!node) { if (text.trim()) invalid(); return; }
      if (node.text.length + text.length > MAX_TEXT) invalid();
      node.text += text;
    }
    parser.on("text", addText);
    parser.on("cdata", addText);
    parser.write(xml).close();
    if (!root || stack.length) invalid();
    return root;
  } catch {
    // Saxes errors can contain fragments of untrusted remote text.
    invalid();
  }
}

function dav(node: XmlNode, name: string): boolean {
  return node.uri === DAV && node.local === name;
}
function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter(child => dav(child, name));
}
function one(node: XmlNode, name: string, required = true): XmlNode | undefined {
  const found = children(node, name);
  if (found.length > 1 || (required && found.length !== 1)) invalid();
  return found[0];
}
function leaf(node: XmlNode | undefined): string {
  if (!node || node.children.length) return invalid();
  return node.text;
}
function status(node: XmlNode | undefined): number {
  const match = /^HTTP\/\d+(?:\.\d+)? ([1-5]\d{2})(?:[ \t][^\r\n]*)?$/u.exec(leaf(node).trim());
  if (!match) invalid();
  return Number(match[1]);
}

export interface DavEntry {
  href: string;
  kind: "file" | "folder";
  etag: string | null;
  size: number | null;
  contentType: string | null;
  lastModified: string | null;
}

const wanted = new Set(["resourcetype","getetag","getcontentlength","getcontenttype","getlastmodified"]);

function parseEntry(response: XmlNode): DavEntry {
  const href = leaf(one(response, "href"));
  if (!href || href.length > MAX_TEXT) invalid();
  const directStatus = one(response, "status", false);
  const groups = children(response, "propstat");
  if (directStatus) {
    const code = status(directStatus);
    if (groups.length || code >= 200 && code < 300) invalid();
    throw new ReadServiceError(code === 404 ? "NOT_FOUND" : "DAV_ENTRY_ERROR", code);
  }
  if (!groups.length) invalid();
  const properties = new Map<string, XmlNode>();
  for (const group of groups) {
    const prop = one(group, "prop")!;
    const code = status(one(group, "status"));
    // A 404 propstat is common for unsupported optional properties. Other
    // unsuccessful propstats are not presented as available information.
    if (code < 200 || code >= 300) continue;
    for (const child of prop.children) {
      if (child.uri !== DAV || !wanted.has(child.local)) continue;
      if (properties.has(child.local)) invalid();
      properties.set(child.local, child);
    }
  }
  const type = properties.get("resourcetype");
  if (!type || type.text.trim()) invalid();
  const collections = children(type, "collection");
  if (collections.length > 1 || (collections.length === 0 && type.children.length > 0)) invalid();
  const kind = collections.length === 1 ? "folder" : "file";
  if (collections.length && (collections[0].children.length || collections[0].text.trim())) invalid();

  const optional = (name: string) => properties.has(name) ? leaf(properties.get(name)).trim() : null;
  const length = optional("getcontentlength");
  let size: number | null = null;
  if (kind === "file" && length !== null && length !== "") {
    if (!/^\d+$/u.test(length) || !Number.isSafeInteger(Number(length))) invalid();
    size = Number(length);
  }
  const rawTag = optional("getetag");
  const typeValue = optional("getcontenttype");
  const rawDate = optional("getlastmodified");
  const date = rawDate ? Date.parse(rawDate) : NaN;
  return {
    href, kind, size,
    etag: isValidEtag(rawTag) ? rawTag : null,
    contentType: typeValue && typeValue.length <= 512 && !/[\x00-\x1f\x7f-\x9f]/u.test(typeValue) ? typeValue : null,
    lastModified: Number.isFinite(date) ? new Date(date).toISOString() : null,
  };
}

/** Parse bounded UTF-8 DAV Multi-Status; href validation is mandatory in the service. */
export function parseMultistatus(bytes: Uint8Array): DavEntry[] {
  const root = parseXml(bytes);
  if (!dav(root, "multistatus") || root.text.trim()) invalid();
  const responses = children(root, "response");
  if (!responses.length) invalid();
  if (responses.length > MAX_RESPONSES) throw new ReadServiceError("TOO_MANY_ENTRIES");
  return responses.map(parseEntry);
}
