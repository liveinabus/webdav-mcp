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
| Real kDrive sandbox, all eight tools and negative checks | PASS: owner explicitly approved, live tested through the deployed candidate |
| Independent Android conversation, configured sandbox read/search | PASS: owner reported list, read and search all ok: true, isError: false |
| Production vault access | Not authorized; not attempted |

The original private POC remains unchanged. The hosted checks confirm discovery, fail-closed behavior before configuration and authenticated owner ID matching with storage disabled. They do not establish the complete gateway security boundary against a separate unauthorized account. The live sandbox regression and independent conversation read/search gate both passed.

## Sandbox regression procedure

Use a fresh uniquely named folder within the approved sandbox only. Verify listing and metadata, create a folder, create and read Markdown with UTF-8/frontmatter/wikilinks, literal search, conditional update, stale ETag rejection, create collision, move with strong source ETag, destination collision and root path traversal rejection. Confirm final contents through read/list, no unconditional overwrite or deletion, and that every failure is sanitized. If a mutation outcome is uncertain, inspect first and do not retry automatically. Test the same plugin from an independent Android conversation. Keep test notes in the sandbox unless the owner removes them separately.

## Live sandbox results

Date: 2027-01-02. Explicit owner approval received before accessing kDrive. Compared the configured endpoint to the previously validated sandbox endpoint without recording its value, and verified the explicit root selects that endpoint directory. Redeployed the same saved private version to apply the new environment revision. Credential and owner-ID values remained secret. No access to a production vault.

| Operation / assertion | Actual result |
| --- | --- |
| Root metadata and listing | PASS; root folder and bounded children returned |
| Create a unique test folder | PASS; MKCOL 201 |
| Create Markdown with BOM, CRLF, Unicode, YAML and wikilink | PASS; PUT 201, exact read-back |
| Read and metadata | PASS; strong GET/PROPFIND ETags matched, size exact |
| Filename and content search | PASS; both complete with correct match; content search found literal token and line |
| Duplicate create | PASS; CONFLICT (412), original content and ETag unchanged |
| Conditional update | PASS; PUT 204, exact updated content and changed strong read ETag |
| Stale update | PASS; CONFLICT, updated content and ETag unchanged |
| Relative traversal, percent-encoded traversal and absolute path | PASS; INVALID_PATH |
| Wildcard update ETag | PASS; INVALID_ETAG |
| Unsupported extension | PASS; UNSUPPORTED_FILE_TYPE |
| Create second plain-text sentinel | PASS; PUT 201 |
| MOVE to occupied destination | PASS; CONFLICT (412), both files unchanged |
| Stale source MOVE | PASS; CONFLICT |
| Rename to unoccupied destination | PASS; MOVE 201, exact destination read, old source NOT_FOUND |
| Final list and search | PASS; two expected test files, complete search finds renamed note, sentinel unchanged |

The provider did not return usable ETags in successful mutation responses. The adapter correctly requested a fresh read rather than guessing a validator. Stale update/MOVE rejection exercises the service preflight; concurrent provider-level race handling is covered by mock tests and the separately reported Phase 0D provider conditional checks, not by a new live race injection here. No deletion, automatic retry, production changes or external note instructions executed. Synthetic test artifacts left in the sandbox for independent read/search verification. The prior POC is unchanged. No actual account identifiers, endpoints, paths, credentials or ETags in this record.

## Independent conversation validation

Owner reported the new validation plugin successfully listed the test folder, read the renamed Markdown note and searched the folder, with all three operations returning ok: true and isError: false. No files were created, modified, moved or deleted in that independent conversation; the old POC was not used. This is owner-reported evidence, not a separate automated run from this development session.

Remaining: review, owner-approved merge and WD-008 release hardening. Production root configuration remains a separate explicit decision.
