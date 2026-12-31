# Architecture

Status: proposed implementation boundaries; feasibility validated, production code not yet implemented.

## Components

- **MCP adapter:** tool schemas, caller authorization, validation at the boundary and safe error mapping.
- **File service:** domain operations and bounded search; no dependency on hosting or MCP SDK.
- **Path and policy layer:** canonical relative paths, root containment, file type and size limits, trusted endpoint and method policy.
- **WebDAV transport:** injected HTTP client, authentication headers, timeout, XML parsing, status mapping and conditional request semantics.
- **Configuration / authentication:** private secret provider, authorized caller identity and endpoint configuration.
- **Hosting adapter:** ChatGPT Sites-compatible runtime first; keep the core portable to other hosts.

Dependencies point inward toward the file service interfaces. Transport and host implementations are injected. No database is planned; WebDAV is the source of truth.

## Protocol policy

PROPFIND (bounded Depth 0/1) for metadata/listing, GET for text, PUT with If-None-Match: * for creates or If-Match for updates, MKCOL for directories and MOVE with Overwrite: F. Validate destination and consider source ETag preconditions for MOVE. A successful read does not guarantee a later update is safe. Weak/missing update ETags are rejected unless a separately reviewed safe mechanism is available.

Never follow redirects to arbitrary endpoints; prefer no redirects. Enforce limits on XML and response streams and disallow external entities. Recursive search uses bounded traversal rather than assuming provider-specific WebDAV SEARCH support. No DELETE.

## Testing

Unit tests for policies and service behavior; mock WebDAV HTTP integration tests for methods, UTF-8, conditional writes, XML, errors and malicious requests. MCP integration tests for tool schemas and authorization. Live provider testing is opt-in and sandbox-only, outside public CI.

## Pending decisions

MCP SDK/transport, hosting adapter interface, concrete request limits, supported provider edge cases and deployment workflow. Review before any production use.
