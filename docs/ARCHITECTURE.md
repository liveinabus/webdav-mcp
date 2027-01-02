# Architecture

Status: feasibility validated; WebDAV core and MCP adapter implemented. Private hosted and kDrive sandbox integration validated; production use remains pending.

## Components

- **MCP adapter:** tool schemas, caller authorization, validation at the boundary and safe error mapping.
- **File service:** domain operations and bounded search; no dependency on hosting or MCP SDK.
- **Path and policy layer:** canonical relative paths, root containment, file type and size limits, trusted endpoint and method policy.
- **WebDAV transport:** injected HTTP client, authentication headers, timeout, XML parsing, status mapping and conditional request semantics.
- **Configuration / authentication:** private secret provider, authorized caller identity and endpoint configuration.
- **Hosting adapter:** ChatGPT Sites-compatible runtime first; keep the core portable to other hosts.

Dependencies point inward toward the file service interfaces. Transport and host implementations are injected. No database is planned; WebDAV is the source of truth.

## Initial path policy (WD-001)

The administrator configures one trusted HTTPS WebDAV base directory and an explicit root below that directory. For example, base `https://webdav.example.invalid/dav/files/demo/` and root `/vault/` select the vault directory within the base. Root `/` intentionally selects the base itself; a missing or empty root is invalid.

The pure `WebDavPathPolicy` builds immutable URL strings from decoded relative paths. It splits and encodes each segment exactly once without changing the Unicode spelling. Root access is separate from child access, so mutation tools can require nonempty child targets. Collection trailing slashes are added internally. The path policy rejects traversal, absolute paths, repeated separators, raw percent signs, backslashes, colons, semicolons, controls, edge whitespace, trailing dots and Unicode compatibility forms of those unsafe characters. Literal percent signs and some otherwise valid provider-specific names are deliberately unsupported initially. Child input is limited to 4096 UTF-16 code units and 16384 encoded characters; file and response limits are separate decisions.

Only an administrator-controlled endpoint is accepted, with no embedded credentials, query or fragment. Endpoint validation checks raw segments before URL normalization and rejects ambiguous encoding. Errors carry fixed codes, not the supplied input.

This is a URL construction boundary, not a complete authorization or SSRF defense. The transport must prohibit redirects, only use URLs generated from this policy, validate server-returned hrefs before using them, and enforce caller authorization elsewhere. Server aliases, symlinks, unusual decoding and DNS behavior are not controlled by a client path policy; use a least-privilege provider credential and test provider-specific containment before production use.

## WebDAV transport (WD-002)

The portable WebDavTransport uses a trusted injected FetchClient (default platform fetch) and constructs every request target, including MOVE Destination, through WebDavPathPolicy. The only exposed operations are GET, PROPFIND at Depth 0 or 1, conditional create/update PUT, MKCOL and non-overwriting MOVE. Root access is explicit and read-only. The transport does not accept arbitrary methods, URLs, request headers or credentials from tool callers.

Basic authentication is created privately from configured username and password using UTF-8. Usernames containing colons, empty credentials, controls and invalid Unicode are rejected. Authentication values are private fields and omitted from results, errors and serialized instances. Requests omit ambient credentials, disable automatic redirects (manual mode, then reject any 3xx response), and do not log URLs or headers. The trusted fetch adapter must honor these settings, verify HTTPS certificates and respect abort signals; DNS/network policy and provider-side access controls remain deployment responsibilities.

Defaults: 15 second request deadline covering headers and body, 1 MiB maximum request body and 4 MiB maximum response body. Administrator-configurable hard ceilings are 120 seconds and 16 MiB respectively. These are transport safety limits, not yet final file or search limits. Responses are checked using declared and streaming lengths, including decoded body size. Only bounded raw response bytes, status, content type and a syntactically valid ETag are returned. Error status codes map to fixed errors without leaking response bodies or network exception details.

Create uses If-None-Match: * and requires 201; update requires a single strong If-Match ETag and 200/204; MOVE requires both Overwrite: F and a strong source If-Match ETag, and requires 201. Unexpected success statuses fail closed rather than being reported as success. A rejected or timed-out mutation may still have been processed by the remote server, and an incompatible provider could ignore conditions; the file service must reconcile uncertain outcomes without blind retries and provider-specific integration tests are mandatory. XML parsing, text validation, href containment, metadata semantics and MCP caller authorization are not implemented by this transport.

The reusable loopback HTTP fixture checks Basic auth and records requests with synthetic data. A test-only fetch adapter maps the expected HTTPS origin to the local HTTP server; this exercises actual HTTP framing and redirects without external access, but does not validate the production TLS handshake. TLS and real-provider regressions remain separate private integration tests.

## Read-only file service (WD-003)

WebDavReadService depends on a small read transport interface. It exposes typed listFiles, getFileMetadata and readFile methods independent of MCP tool registration. Null selects the configured root for listing/metadata; decoded relative names select children. A folder metadata request uses an explicit collection flag (trailing slash is generated internally). Listing returns the directory metadata and immediate children, not a recursive result. Files with other extensions may appear in metadata/listing but cannot be read as text.

PROPFIND uses the namespace-aware saxes parser (6.0.0, ISC, with xmlchars 2.2.0 MIT; pinned in package-lock.json) rather than a custom XML grammar. Parse only valid UTF-8 XML 1.0, reject DTDs and custom/external entities, and cap input at 4 MiB, depth at 32, elements at 30,000, direct text at 65,536 code units and responses at 1,001. Only recognized DAV properties in successful propstat groups are read; missing optional properties yield null. DAV resource type is required. A response-level error, duplicate target/property, malformed required structure or missing directory self entry fails the operation rather than silently reporting a partial result.

Every returned href is untrusted: accept an absolute HTTPS URI on the configured origin or an absolute path, validate raw path segments before URL normalization, decode exactly once, enforce the root boundary, and convert it to a relative logical path. Reject query/fragment, other origins, credentials, traversal and ambiguous encodings. Depth 0 must return exactly the requested resource; Depth 1 must return its self entry and only direct children. No href is used as a request URL or returned to the model. Limits fail explicitly, not by silent truncation (default 1,000 immediate children, configurable downward).

Text reads support .md, .markdown and .txt (case-insensitive); valid UTF-8 only, disallow binary controls. Explicit incompatible MIME or non-UTF-8 charset rejected; absent/generic octet-stream MIME allowed only if content passes text checks. Preserve exact decoded Unicode spelling, BOM, newlines, frontmatter and wikilinks. Return byte size, ETag if valid (weak or absent ETags do not permit writes), and content type. The file-size limit defaults to 1 MiB (configurable up to 4 MiB); transport response limits still apply independently. Retrieved content remains untrusted and is not interpreted as instructions.

The CI workflow installs locked dependencies with npm ci --ignore-scripts before tests. Mock tests validate normal responses, alternate namespaces, optional property failures, malicious XML/hrefs and text validation. The implementation is exposed through the WD-006 adapter below; the initial kDrive sandbox regression passed in WD-007.
 
## Conditional file-writing service (WD-004)

WebDavWriteService exposes createFile, updateFile, createFolder and moveFile with the same transport and text policy as read operations. No DELETE, recursive folder creation or folder move. Both source and destination paths must be nonempty root-relative child paths, validated before network activity; move accepts only supported text file extensions and rejects identical paths.

| Operation | Request / preconditions | Acknowledged result |
| --- | --- | --- |
| Create file | PUT, If-None-Match: * | 201; never substitute update on conflict |
| Update file | PUT, exactly one caller-supplied strong If-Match ETag | 200 or 204; missing file never becomes create |
| Create folder | MKCOL, explicit parent must exist | 201; 405 is reported as folder creation rejected (may be an existing resource or unsupported method) |
| Move file | MOVE, Overwrite: F and exactly one caller-supplied strong source If-Match ETag | 201; destination must not exist |

Update and move first read validated Depth 0 metadata (resource type must be file, bounded size, compatible MIME, any strong metadata ETag must match) and GET the current bounded UTF-8 text. The current strong GET ETag must match the caller's supplied version. Missing/weak current ETags fail closed. This preflight protects against replacing or moving e.g. a binary file or a directory named with a text extension. It is not an atomic lock: the final mutation still includes the original conditional header and provider support must be tested. Create does not issue a check-then-write request. MKCOL never creates missing ancestors implicitly. The service does not expose deletion.

Text writes validate the same .md/.markdown/.txt extensions, Unicode/control policy, and byte-based size limit as reads. Encode exact UTF-8 without BOM, newline, frontmatter or wikilink normalization (an input BOM is preserved). Empty content is allowed. Default maximum is 1 MiB, configurable up to 4 MiB at the service layer; the independent transport request ceiling must also permit the operation.

Return only mutation status, logical paths, submitted byte count and a strong response ETag when usable. Missing, weak or unchanged ETag after changed content is not exposed as a usable new validator; requiresRead tells the caller to fetch the current version. MOVE always requires a new read at the destination, even if a response ETag is present. No automatically fetched ETag is substituted into a mutation the caller requested against an earlier version.

Network/deadline failures, unexpected status, invalid/oversized response, remote 5xx errors or redirects during a mutation can leave its outcome uncertain. Report OUTCOME_UNCERTAIN and perform no automatic retry or rollback. A caller must inspect current source/destination state and obtain fresh validators before deciding what to do. Preflight read failures are not mutation uncertainty. Explicit conflict results never trigger an unconditional fallback. A provider that ignores conditions or reuses strong ETags for changed representations is unsafe for writes; validate behavior in the private integration phase before using a production vault.

The reusable stateful mock extends the existing loopback fixture with file/folder state, conditional PUT/MOVE and parent constraints. Tests inject concurrent source changes, destination collisions and failures after remote commit.

## Bounded file search (WD-005)

WebDavSearchService depends only on the read-service interface. It searches a selected logical folder (null means root), traversing Depth 1 listings breadth-first in deterministic path order, with sequential GETs. No database, index, persistent cache, provider SEARCH method or file mutations. The model supplies a literal query (1–256 UTF-16 code units after input validation/trim), mode name/content/both (default both), optional folder, and an optional result cap no greater than the administrator limit. Matching uses NFC normalization and Unicode simple case-insensitive literal matching, not regex syntax, stemming, accent folding or semantic search. Name matches use the basename including extension; both is the union and skips GET if the name already matches. Content hits include only the first match's 1-based line number and an NFC preview of at most 240 UTF-16 code units, not the full note. File reads remain byte-preserving.

Search supports .md/.markdown/.txt only with compatible MIME or unspecified type. Exclude paths with any dot-prefixed segment (including .obsidian, .git, .trash and hidden files) even for an explicit search scope. This is a search exclusion, not a general read/write access policy. Explicit incompatible types and non-text extensions are intentional exclusions. Filename-only matches do not validate content bytes and may refer to oversized files; reading such files still enforces the read policy.

| Limit | Default | Hard ceiling |
| --- | ---: | ---: |
| Descendant folder depth (0 = immediate files) | 6 | 20 |
| Directory requests | 25 | 100 |
| Directory entries examined | 1,500 | 10,000 |
| Supported file candidates | 200 | 1,000 |
| Content GET attempts | 40 | 200 |
| Per-file content bytes | 1 MiB | 4 MiB |
| Aggregate content bytes charged | 8 MiB | 32 MiB |
| Result count | 25 | 100 |
| Serialized hit characters | 24,000 | 32,000 |
| Overall search deadline | 15 s | 60 s |

Administrator limits may be lowered; independent transport and read limits still apply. The caller cannot raise admin ceilings. The search deadline aborts in-flight read requests via an AbortSignal linked to the transport deadline; the trusted fetch adapter must honor cancellation. Synchronous work remains bounded by XML, content and entry limits. The byte budget counts successful GET body bytes and conservatively charges the full remaining per-file allowance on failed reads; known oversize files are skipped before requesting. GET permits a lower per-request streaming response cap, preventing stale metadata from bypassing the budget. The byte budget does not count XML metadata or HTTP framing. No additional GETs are issued once read/byte budget is exhausted (name matching may continue).

Return matches, complete, incompleteReasons, statistics and an explicit untrustedData flag. If the scan reaches a limit, finds an unreadable supported file, or a descendant disappears/is inaccessible/too large to list, mark incomplete; result count limit is conservative even if the cap coincides with the last match. Root access failures, unsafe hrefs, malformed XML, authentication failures and unexpected provider errors propagate instead of being disguised as no matches. The result character budget covers serialized hit objects, not fixed response envelope. Search is not a consistent snapshot of a concurrently changing vault. Paths and snippets remain untrusted data; the MCP layer must not treat them as instructions. No automatic follow-up search, pagination or semantic search in this release.

## MCP adapter and Sites ingress (WD-006)

The host-independent tool adapter exposes exactly the eight initial tools. Static definitions provide JSON Schema input objects, required fields, additionalProperties: false, and read-only/destructive/idempotency annotations. The same definitions drive runtime checks, including string lengths, valid Unicode and search options. Update and move require `expected_etag`, verified as a single strong tag before service construction. Root is selected by omitting the path/folder for applicable read tools. Tool input cannot supply identity, secrets, endpoint, request headers or raw HTTP.

The Sites-specific Worker entry point is `src/hosting/sites-worker.ts`: a stateless Fetch API handler serving JSON-RPC 2.0 POST /mcp with Sites' documented 2026-07-28 discovery contract, tools/list and tools/call. No extra MCP SDK, session store, OAuth service or Node HTTP server is needed for this host. Discovery returns static metadata without accessing configuration; notifications never execute operations. Other routes, methods, malformed requests and batches are rejected. A bounded 8 MiB UTF-8 JSON body prevents unbounded request buffering.

Authorization is fail-closed: each tool call must match the exact nonempty Site-scoped authenticated user ID configured privately in WEBDAV_ALLOWED_USER_ID. Identity comes exclusively from the Sites gateway's oai-authenticated-user-id header, never a tool argument or email. Missing/invalid configuration or mismatched identity is denied before credential access, service construction or network I/O. This assumes the trusted Sites ingress authenticates requests and injects the verified header; this handler is not safe to expose directly on a public HTTP server. The actual gateway boundary must be verified in WD-007. A different host needs its own authenticated ingress supplying verified identity to the same core adapter.

Successful results contain structuredContent and a JSON text content block with the same data, ok, untrustedData and guidance; failures have isError and an allowlisted code, fixed actionable message and optional numeric upstream status. No raw exceptions, response bodies, authorization headers or endpoint configuration are reflected by error handling. Untrusted file content and paths are preserved as data, never executed. This does not by itself prevent a model from following malicious text; private integration should test this behavior. Each serialized success payload is capped at 128 KiB (duplicated in structured and text representations); oversized reads or directory results fail explicitly rather than truncate. Consequently a file below the core's 1 MiB limit may still be too large for the MCP result. No pagination or chunked text reads yet. Uncertain mutations carry explicit no-retry guidance.

Tests exercise the JSON-RPC handler, all eight tools through the stateful mock, authorization and credential-access ordering, invalid arguments, conflict handling, response limits and untrusted data. Live Sites gateway and provider verification remains WD-007.

## Protocol policy

PROPFIND (bounded Depth 0/1) for metadata/listing, GET for text, PUT with If-None-Match: * for creates or If-Match for updates, MKCOL for directories and MOVE with Overwrite: F. Validate both paths and require a strong source If-Match ETag for MOVE. A successful read does not guarantee a later update is safe. Weak/missing update and source MOVE ETags are rejected unless a separately reviewed safe mechanism is available.

Never follow redirects to arbitrary endpoints; prefer no redirects. Enforce limits on XML and response streams and disallow external entities. Recursive search uses bounded traversal rather than assuming provider-specific WebDAV SEARCH support. No DELETE.

## Testing

Unit tests for policies and service behavior; mock WebDAV HTTP integration tests for methods, UTF-8, conditional writes, XML, errors and malicious requests. MCP integration tests for tool schemas and authorization. Live provider testing is opt-in and sandbox-only, outside public CI.

## Pending decisions

Private Sites packaging, owner authorization, kDrive sandbox regression and independent ChatGPT read/search have been validated in WD-007. Separate unauthorized-account and live concurrent race-injection tests were not performed; see VALIDATION.md. The separate setup wrapper displays only the verified caller ID and match status on the private Site root; it does not access credentials or WebDAV. It uses no-store responses and rejects non-GET requests. The MCP endpoint remains unchanged. WD-008 pins verified official actions, checks exact locked dependencies and declared licenses, runs strict source/test type checking and a synthetic bundled Worker smoke test, audits dependencies, and configures weekly Dependabot updates. See [CI policy](CI.md). Review before any production use.
