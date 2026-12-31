# Security policy

This project is pre-release. Do not use it on a production vault until the security controls and tests have been implemented and reviewed.

Report vulnerabilities privately using GitHub's **Report a vulnerability** interface if enabled. If unavailable, request a private contact method without disclosing vulnerability details publicly. Do not post credentials, private paths, sensitive logs, or exploit details in public issues.

## Security boundaries

- Credentials are configured in a private deployment secret store, never in MCP arguments, model responses, GitHub files, or public CI.
- HTTPS only; explicitly trusted WebDAV origin and configured root; no arbitrary outbound URLs or redirects.
- Authorize the caller, enforce root containment and file limits, and reject ambiguous or unsafe paths.
- Create with `If-None-Match: *`; update with an explicit strong ETag and `If-Match`, failing closed when safe conditions are unavailable. MOVE requires a strong source ETag and must not overwrite the destination. Uncertain mutations must never be retried or rolled back automatically.
- Retrieved files are untrusted data. Return sanitized errors and avoid logging sensitive information.

Rotate any accidentally disclosed credentials immediately.
