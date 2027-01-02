# WebDAV MCP

A provider-neutral Model Context Protocol server for safely browsing, searching, reading and writing Markdown and text files on WebDAV storage.

**Status:** feasibility validated; WebDAV core and eight-tool Sites-compatible MCP adapter implemented and mock-tested; private hosted validation complete (WD-007), including all eight tools against the approved kDrive sandbox and independent ChatGPT read/search. Production vault access is not enabled. The private proof of concept verified ChatGPT personal plugin integration and conditional WebDAV operations against a dedicated kDrive test directory. This repository contains the public implementation foundation, not the private proof of concept or its configuration.

## Implemented capabilities

- List directories and search text files.
- Read UTF-8 files and retrieve metadata.
- Create files and directories, update files with ETag conflict detection, and move files without overwriting.
- Support Obsidian Markdown without altering frontmatter or wikilinks.
- No deletion in the initial release.

## Development

Use Node.js 24 or newer. Install locked dependencies with `npm ci --ignore-scripts`, then run `npm run check:dependencies`, `npm run typecheck`, `npm test`, `npm run check:build` and `npm audit --audit-level=high`. Tests use a local mock WebDAV server, never live credentials in public CI. The optional `npm run build` creates a Sites Worker bundle using a private local manifest; see deployment instructions.

- [Requirements](docs/REQUIREMENTS.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Feasibility results](docs/FEASIBILITY.md)
- [Contributor and agent workflow](AGENTS.md)
- [Security policy](SECURITY.md)
- [CI and supply-chain policy](docs/CI.md)

Licensed under the [MIT License](LICENSE).
