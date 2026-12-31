# Architecture

Status: feasibility validated; incremental core implementation has begun. No usable MCP server yet.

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

## Protocol policy

PROPFIND (bounded Depth 0/1) for metadata/listing, GET for text, PUT with If-None-Match: * for creates or If-Match for updates, MKCOL for directories and MOVE with Overwrite: F. Validate destination and consider source ETag preconditions for MOVE. A successful read does not guarantee a later update is safe. Weak/missing update ETags are rejected unless a separately reviewed safe mechanism is available.

Never follow redirects to arbitrary endpoints; prefer no redirects. Enforce limits on XML and response streams and disallow external entities. Recursive search uses bounded traversal rather than assuming provider-specific WebDAV SEARCH support. No DELETE.

## Testing

Unit tests for policies and service behavior; mock WebDAV HTTP integration tests for methods, UTF-8, conditional writes, XML, errors and malicious requests. MCP integration tests for tool schemas and authorization. Live provider testing is opt-in and sandbox-only, outside public CI.

## Pending decisions

MCP SDK/transport, hosting adapter interface, concrete request limits, supported provider edge cases and deployment workflow. Review before any production use.
