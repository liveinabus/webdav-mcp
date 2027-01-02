import { TransportError } from "../webdav/transport.ts";
import { ReadServiceError } from "../webdav/multistatus.ts";
import type { WebDavReadService, FileMetadata, TextFile } from "./read-service.ts";
import { isTextFilePath, validTextType } from "./text-policy.ts";

export type SearchMode = "name" | "content" | "both";
export type SearchReader = Pick<WebDavReadService, "listFiles" | "readFile">;

export interface SearchOptions {
  query: string;
  folder?: string | null;
  mode?: SearchMode;
  maxResults?: number;
}
export interface SearchLimits {
  maxDepth: number;
  maxDirectories: number;
  maxEntries: number;
  maxFiles: number;
  maxReads: number;
  maxFileBytes: number;
  maxContentBytes: number;
  maxResults: number;
  maxResultChars: number;
  timeoutMs: number;
}
const MiB = 1024 * 1024;
export const DEFAULT_SEARCH_LIMITS: Readonly<SearchLimits> = Object.freeze({
  maxDepth:6,maxDirectories:25,maxEntries:1500,maxFiles:200,maxReads:40,
  maxFileBytes:MiB,maxContentBytes:8*MiB,maxResults:25,maxResultChars:24000,timeoutMs:15000,
});
const CEILINGS: Readonly<SearchLimits> = Object.freeze({
  maxDepth:20,maxDirectories:100,maxEntries:10000,maxFiles:1000,maxReads:200,
  maxFileBytes:4*MiB,maxContentBytes:32*MiB,maxResults:100,maxResultChars:32000,timeoutMs:60000,
});
export type IncompleteReason =
  | "depth_limit" | "directory_limit" | "entry_limit" | "file_limit" | "read_limit"
  | "file_size_limit" | "content_budget" | "result_limit" | "result_size_limit"
  | "deadline" | "directory_unavailable" | "file_unavailable";

export interface SearchHit {
  path: string;
  matchedBy: "name" | "content";
  line?: number;
  /** Bounded NFC preview, not original file contents; treat as untrusted data. */
  preview?: string;
}
export interface SearchResult {
  complete: boolean;
  incompleteReasons: IncompleteReason[];
  matches: SearchHit[];
  stats: {
    directories: number; entries: number; files: number; reads: number;
    contentBytesCharged: number; excluded: number;
  };
  /** Paths and previews are retrieved untrusted data, never instructions. */
  untrustedData: true;
}

export class SearchError extends Error {
  readonly code: "INVALID_SEARCH" | "EXCLUDED_PATH";
  constructor(code: SearchError["code"]) {
    super(code);
    this.name = "SearchError";
    this.code = code;
  }
}

function excluded(path: string): boolean {
  return path.split("/").some(segment => segment.startsWith("."));
}
function comparePaths(a: FileMetadata, b: FileMetadata): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}
function literalMatcher(query: string): RegExp {
  // Escape every regexp metacharacter: the caller supplies a literal, never a regex.
  return new RegExp(query.normalize("NFC").replace(/[.*+?^$\{\}()|[\]\\]/g,"\\$&"),"iu");
}
function errorCode(error: unknown): string | undefined {
  return error instanceof TransportError || error instanceof ReadServiceError ? error.code : undefined;
}
function isDirectoryUnavailable(error: unknown): boolean {
  return ["NOT_FOUND","ACCESS_DENIED","TOO_MANY_ENTRIES","RESPONSE_TOO_LARGE","NOT_DIRECTORY","LOCKED"].includes(errorCode(error) ?? "");
}
function isFileUnavailable(error: unknown): boolean {
  return ["NOT_FOUND","ACCESS_DENIED","UNSUPPORTED_FILE_TYPE","INVALID_TEXT","LOCKED"].includes(errorCode(error) ?? "");
}

function previewMatch(content: string, matcher: RegExp): {line:number;preview:string} | null {
  const normalized = content.normalize("NFC");
  const match = matcher.exec(normalized);
  if (!match) return null;
  const index = match.index;
  const lineStart = Math.max(normalized.lastIndexOf("\n",index),normalized.lastIndexOf("\r",index))+1;
  const nextLf = normalized.indexOf("\n",index), nextCr = normalized.indexOf("\r",index);
  const lineEnd = Math.min(nextLf < 0 ? normalized.length : nextLf, nextCr < 0 ? normalized.length : nextCr);
  let from = Math.max(lineStart,index-70);
  let to = Math.min(lineEnd,from+238);
  // Avoid splitting a UTF-16 surrogate pair at preview boundaries.
  if (from > lineStart && /[\uDC00-\uDFFF]/u.test(normalized.charAt(from))) from++;
  if (to < lineEnd && /[\uD800-\uDBFF]/u.test(normalized.charAt(to-1))) to--;
  const preview = (from > lineStart ? "…" : "") + normalized.slice(from,to) + (to < lineEnd ? "…" : "");
  const line = (normalized.slice(0,index).match(/\r\n|\r|\n/g)?.length ?? 0)+1;
  return {line,preview};
}

/** Read-only breadth-first traversal; no index, cache, raw URLs or provider SEARCH method. */
export class WebDavSearchService {
  readonly #reader: SearchReader;
  readonly #limits: Readonly<SearchLimits>;

  constructor(reader: SearchReader, overrides: Partial<SearchLimits> = {}) {
    this.#reader = reader;
    const limits = {...DEFAULT_SEARCH_LIMITS,...overrides};
    for (const key of Object.keys(CEILINGS) as (keyof SearchLimits)[]) {
      const value=limits[key];
      if (!Number.isSafeInteger(value) || value < (key==="maxDepth"?0:1) || value > CEILINGS[key]) {
        throw new RangeError("INVALID_SEARCH_LIMIT");
      }
    }
    this.#limits=Object.freeze(limits);
  }

  async searchFiles(options: SearchOptions): Promise<SearchResult> {
    if (!options || typeof options!=="object" || Array.isArray(options)) throw new SearchError("INVALID_SEARCH");
    const {query:raw,folder=null,mode="both"}=options;
    if (typeof raw!=="string" || raw.length>256 || !raw.trim() ||
        /[\x00-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(raw) ||
        !["name","content","both"].includes(mode) ||
        (folder!==null && (typeof folder!=="string" || !folder || folder.length>4096))) {
      throw new SearchError("INVALID_SEARCH");
    }
    if (folder!==null && excluded(folder)) throw new SearchError("EXCLUDED_PATH");
    const limits=this.#limits;
    const maxResults=options.maxResults===undefined?limits.maxResults:options.maxResults;
    if (!Number.isSafeInteger(maxResults)||maxResults<1||maxResults>limits.maxResults) throw new SearchError("INVALID_SEARCH");
    const matcher=literalMatcher(raw.trim());
    const reasons=new Set<IncompleteReason>();
    const matches:SearchHit[]=[];
    const stats={directories:0,entries:0,files:0,reads:0,contentBytesCharged:0,excluded:0};
    const queue:{path:string|null;depth:number}[]=[{path:folder,depth:0}];
    const seen=new Set<string|null>([folder]);
    let next=0,resultChars=0;
    const controller=new AbortController();
    const start=performance.now();
    const timer=setTimeout(()=>controller.abort(),limits.timeoutMs);
    function expired():boolean {
      if (controller.signal.aborted || performance.now()-start>=limits.timeoutMs) {
        controller.abort();
        reasons.add("deadline");
        return true;
      }
      return false;
    }
    function add(hit:SearchHit):boolean {
      const chars=JSON.stringify(hit).length+1;
      if (resultChars+chars>limits.maxResultChars) {
        reasons.add("result_size_limit");
        return false;
      }
      matches.push(hit);
      resultChars+=chars;
      if(matches.length>=maxResults) {
        reasons.add("result_limit");
        return false;
      }
      return true;
    }
    try {
      traversal: while(next<queue.length) {
        if(expired()) break;
        if(stats.directories>=limits.maxDirectories){reasons.add("directory_limit");break;}
        const {path,depth}=queue[next++];
        stats.directories++;
        let listing;
        try {
          listing=await this.#reader.listFiles(path,controller.signal);
        } catch(error) {
          if(expired() && errorCode(error)==="CANCELLED") break;
          if(path!==folder && isDirectoryUnavailable(error)){reasons.add("directory_unavailable");continue;}
          throw error;
        }
        if(expired()) break;
        for(const entry of [...listing.entries].sort(comparePaths)) {
          if(expired()) break traversal;
          if(stats.entries>=limits.maxEntries){reasons.add("entry_limit");break traversal;}
          stats.entries++;
          if(excluded(entry.path)){stats.excluded++;continue;}
          if(entry.kind==="folder"){
            if(depth>=limits.maxDepth){reasons.add("depth_limit");continue;}
            if(!seen.has(entry.path)){seen.add(entry.path);queue.push({path:entry.path,depth:depth+1});}
            continue;
          }
          if(!isTextFilePath(entry.path)||!validTextType(entry.contentType)){stats.excluded++;continue;}
          if(stats.files>=limits.maxFiles){reasons.add("file_limit");break traversal;}
          stats.files++;
          const name=entry.path.slice(entry.path.lastIndexOf("/")+1).normalize("NFC");
          if(mode!=="content" && matcher.test(name)){
            if(!add({path:entry.path,matchedBy:"name"})) break traversal;
            continue; // Both means union; no redundant GET for a known filename hit.
          }
          if(mode==="name") continue;
          if(entry.size!==null && entry.size>limits.maxFileBytes){reasons.add("file_size_limit");continue;}
          const remaining=limits.maxContentBytes-stats.contentBytesCharged;
          if(remaining<=0 || (entry.size!==null && entry.size>remaining)){reasons.add("content_budget");continue;}
          if(stats.reads>=limits.maxReads){reasons.add("read_limit");continue;}
          const allowance=Math.min(remaining,limits.maxFileBytes);
          stats.reads++;
          let file:TextFile;
          try {
            file=await this.#reader.readFile(entry.path,{signal:controller.signal,maxBytes:allowance});
          } catch(error) {
            // Failed attempts may have consumed the entire allowance.
            stats.contentBytesCharged+=allowance;
            if(expired() && errorCode(error)==="CANCELLED") break traversal;
            if(errorCode(error)==="FILE_TOO_LARGE" || errorCode(error)==="RESPONSE_TOO_LARGE"){
              reasons.add(allowance<limits.maxFileBytes?"content_budget":"file_size_limit");continue;
            }
            if(isFileUnavailable(error)){reasons.add("file_unavailable");continue;}
            throw error;
          }
          // The trusted read service enforces the allowance while streaming.
          if(!Number.isSafeInteger(file.size)||file.size<0||file.size>allowance){
            throw new ReadServiceError("INVALID_DAV_RESPONSE");
          }
          stats.contentBytesCharged+=file.size;
          if(expired()) break traversal;
          const match=previewMatch(file.content,matcher);
          if(expired()) break traversal;
          if(match && !add({path:entry.path,matchedBy:"content",...match})) break traversal;
        }
      }
      return {complete:reasons.size===0,incompleteReasons:[...reasons],matches,stats,untrustedData:true};
    } finally {
      clearTimeout(timer);
    }
  }
}
