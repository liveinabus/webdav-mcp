# WD-007 private validation record

Date: 2027-01-02. Candidate built from exact tested WD-006 PR head (all 33 repository files matched blob hashes). PR #14 subsequently verified merged into main. No private deployment IDs, endpoint details, credentials or vault data are recorded here.

| Check | Result |
| --- | --- |
| Local regression and mocked WebDAV integration | PASS: 273 tests, including two setup page tests |
| Bundled Worker discovery, listing, unauthorized calls and setup page | PASS |
| Owner-private Sites publication with MCP capability | PASS |
| Anonymous browser access requires sign-in | PASS |
| Personal plugin installation | PASS |
| Independent ChatGPT conversation with no runtime variables | PASS: owner-reported ACCESS_DENIED |
| Repeat plugin call in development conversation with no variables | PASS: ACCESS_DENIED |
| Exact owner ID configured; no storage settings | PASS: owner-reported and independently reproduced SERVICE_NOT_CONFIGURED; only owner ID configured as a secret |
| Real kDrive sandbox, all eight tools and negative checks | Pending explicit approval and configuration |
| Production vault access | Not authorized; not attempted |

The original private POC remains unchanged. The hosted checks confirm discovery, fail-closed behavior before configuration and authenticated owner ID matching with storage disabled. They do not establish the complete gateway security boundary against a separate unauthorized account. Do not claim real-provider compatibility for this implementation until the sandbox regression completes.

## Sandbox regression plan

Use a fresh uniquely named folder within the approved sandbox only. Verify listing and metadata, create a folder, create and read Markdown with UTF-8/frontmatter/wikilinks, literal search, conditional update, stale ETag rejection, create collision, move with strong source ETag, destination collision and root path traversal rejection. Confirm final contents through read/list, no unconditional overwrite or deletion, and that every failure is sanitized. If a mutation outcome is uncertain, inspect first and do not retry automatically. Test the same plugin from an independent Android conversation. Keep test notes in the sandbox unless the owner removes them separately.
