# Deployment

No public deployment is available yet.

The validated feasibility path is a private ChatGPT Sites-hosted personal MCP plugin, using server-side secret configuration and a dedicated WebDAV test root. The private proof of concept is separate from this public repository and must remain working until a replacement passes regression testing.

## Sites hosting adapter and configuration

The portable core is wired to a stateless Sites Worker entry point at `src/hosting/sites-worker.ts`. WD-007 adds a reproducible ES-module bundle at `dist/server/index.js` and an authenticated, read-only setup page. The underlying core is unchanged. The validation deployment is owner-private and separate from the existing POC; no production vault is configured.

| Private key | Purpose |
| --- | --- |
| WEBDAV_BASE_URL | Trusted HTTPS WebDAV base directory |
| WEBDAV_ROOT | Explicit root relative to that base |
| WEBDAV_USERNAME | Dedicated provider/application account |
| WEBDAV_PASSWORD | Least-privilege WebDAV credential |
| WEBDAV_ALLOWED_USER_ID | Exact verified Site-scoped owner user ID |

The owner ID is scoped to the particular Site, so do not assume the proof-of-concept ID can be reused. Configure it privately after verifying the deployment's authenticated identity. All file operations fail closed until it is configured; static discovery remains available. The handler trusts the verified Sites gateway identity header only; do not expose it on a generic public HTTP host without an equivalent verified authentication boundary. Verify gateway header authenticity and denial for unauthorized callers before connecting storage. The core uses its default transport, file and search limits; the adapter limits requests to 8 MiB and each serialized tool result payload to 128 KiB.

Use placeholders in examples. Real credentials and private endpoint details must be set directly in the private host configuration, never copied into GitHub, public CI, tool arguments or conversation text.

## Package and publish privately

1. Register a separate owner-only Sites project; do not modify the working POC.
2. Copy `.openai/hosting.example.json` to the ignored `.openai/hosting.json` locally and replace the placeholder with the actual private project ID. Never commit that file to public GitHub.
3. Run the checks in [CI policy](CI.md), then `npm run build`. The pinned esbuild dev dependency creates the Worker ESM and copies the manifest to dist.
4. Use the supported Sites source/publishing workflow to package and publish privately. Confirm MCP capability, plugin installation and visibility. Do not copy secret values into the source or bundle.
5. Before enabling WebDAV, use an independent ChatGPT conversation to call list_files and confirm ACCESS_DENIED. Open the private Site setup page (GET /) while signed in; copy the displayed Site-scoped user ID to the private WEBDAV_ALLOWED_USER_ID runtime setting. It does not expose credentials or call WebDAV.
6. Redeploy after environment changes. With only owner identity configured, list_files should return SERVICE_NOT_CONFIGURED, confirming that identity matched without enabling storage. Verify that missing or incorrect identity fails closed. Never accept caller-supplied identity in arguments.
7. Only after explicit owner approval, set the other four values using the dedicated test directory; redeploy and run sandbox regression from an independent ChatGPT conversation. No production vault data.

## Rollback

Keep the existing proof of concept installed and unchanged until the candidate passes all rollout gates. If a candidate fails, stop using it and revert to the prior private saved version or disable its WebDAV configuration and redeploy. Do not widen visibility, change the allowed owner or silently relax conditional requests. Do not automatically retry uncertain writes. Review test data and isolate or revoke the sandbox credential if necessary.

## Rollout gates

1. Unit and mock integration tests pass.
2. Private hosted adapter passes independent ChatGPT conversation regression tests.
3. Dedicated provider sandbox passes read/write and conflict tests.
4. Repository owner approves any production vault connection.

CI runs only synthetic tests, including a synthetic Worker build and dependency checks; real Site settings are never needed. Live integration is opt-in, isolated and separately approved. No automatic production deployment from pull requests.

See [WD-007 validation results](VALIDATION.md).
