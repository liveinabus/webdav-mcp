# Deployment

No public deployment is available yet.

The validated feasibility path is a private ChatGPT Sites-hosted personal MCP plugin, using server-side secret configuration and a dedicated WebDAV test root. The private proof of concept is separate from this public repository and must remain working until a replacement passes regression testing.

## Planned configuration

- Trusted HTTPS WebDAV endpoint and root.
- Dedicated account or least-privilege application credential, where the provider supports it.
- Authorized caller identity, secret storage, file and search limits, request timeouts.

Use placeholders in examples. Real credentials and private endpoint details must be set directly in the private host configuration, never copied into GitHub, public CI, tool arguments or conversation text.

## Rollout gates

1. Unit and mock integration tests pass.
2. Private hosted adapter passes independent ChatGPT conversation regression tests.
3. Dedicated provider sandbox passes read/write and conflict tests.
4. Repository owner approves any production vault connection.

CI runs only synthetic tests. Live integration is opt-in, isolated and separately approved. No automatic production deployment from pull requests.
