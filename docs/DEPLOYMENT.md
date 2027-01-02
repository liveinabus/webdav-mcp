# Deployment

No public deployment is available yet.

The validated feasibility path is a private ChatGPT Sites-hosted personal MCP plugin, using server-side secret configuration and a dedicated WebDAV test root. The private proof of concept is separate from this public repository and must remain working until a replacement passes regression testing.

## WD-006 hosting adapter and configuration

The portable core is wired to a stateless Sites Worker entry point at `src/hosting/sites-worker.ts`. WD-007 will package the ES-module worker as `dist/server/index.js`, declare the Sites MCP capability and publish a private deployment; no live deployment is included in WD-006.

| Private key | Purpose |
| --- | --- |
| WEBDAV_BASE_URL | Trusted HTTPS WebDAV base directory |
| WEBDAV_ROOT | Explicit root relative to that base |
| WEBDAV_USERNAME | Dedicated provider/application account |
| WEBDAV_PASSWORD | Least-privilege WebDAV credential |
| WEBDAV_ALLOWED_USER_ID | Exact verified Site-scoped owner user ID |

The owner ID is scoped to the particular Site, so do not assume the proof-of-concept ID can be reused. Configure it privately after verifying the deployment's authenticated identity. All file operations fail closed until it is configured; static discovery remains available. The handler trusts the verified Sites gateway identity header only; do not expose it on a generic public HTTP host without an equivalent verified authentication boundary. Verify gateway header authenticity and denial for unauthorized callers before connecting storage. The core uses its default transport, file and search limits; the adapter limits requests to 8 MiB and each serialized tool result payload to 128 KiB.

Use placeholders in examples. Real credentials and private endpoint details must be set directly in the private host configuration, never copied into GitHub, public CI, tool arguments or conversation text.

## Rollout gates

1. Unit and mock integration tests pass.
2. Private hosted adapter passes independent ChatGPT conversation regression tests.
3. Dedicated provider sandbox passes read/write and conflict tests.
4. Repository owner approves any production vault connection.

CI runs only synthetic tests. Live integration is opt-in, isolated and separately approved. No automatic production deployment from pull requests.
