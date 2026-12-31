# Feasibility record

Date: 31 December 2026. Private proof of concept, separate from this public repository. This is a sanitized summary of the project test reports, not a reproducible public test suite.

| Phase | Result |
| --- | --- |
| 0A | ChatGPT Sites and private personal MCP selected for feasibility testing. |
| 0B | Independent ChatGPT conversation accessed plugin; synthetic persistent storage, dummy secret, caller identity, create/read/update and stale ETag rejection passed. |
| 0C | Alternative controlled HTTPS fixture confirmed outbound connectivity, Basic authentication, GET, PUT and PROPFIND. Initial HTTP 402 results were destination-specific; precise issuer not established. |
| 0D | Dedicated kDrive test root validated real WebDAV access and conditional operations; production vault not used. |

Phase 0D reported successful depth-0/1 PROPFIND (207), MKCOL (201), conditional creation (201), duplicate rejection (412), exact UTF-8 read (200), strong ETag, stale update rejection (412), conditional update (204), changed ETag/content, and MOVE with collision rejection (412) and new destination (201). The moved-from path returned 404; destination content and existing collision target were preserved.

## Decisions

Proceed with a generic TypeScript core and a separate private ChatGPT Sites hosting adapter. No database unless needed. Do not publish credentials, private URLs, personal paths or deployment IDs. The POC remains in place while the public implementation is developed and tested.

The tests establish feasibility, not production security or broad WebDAV provider compatibility. Those require the implementation and additional tests.
