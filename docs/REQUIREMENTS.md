# Requirements

## Objective

Enable ordinary ChatGPT conversations, including mobile, to work with the user's own WebDAV-hosted knowledge files without a running PC. Obsidian and Infomaniak kDrive are initial interoperability targets, not hard dependencies.

## Initial tool contract

| Tool | Purpose |
| --- | --- |
| list_files | Bounded directory listing |
| read_file | Read UTF-8 text and return ETag |
| create_file | Create a new file, never overwrite |
| update_file | Replace text only if the supplied strong ETag matches |
| create_folder | Create a directory |
| search_files | Bounded literal search of filenames and supported text contents; explicit partial-result reasons |
| get_file_metadata | Retrieve file or folder metadata |
| move_file | Move a supported text file within the root only with a current strong source ETag; never overwrite the destination |

No deletion or arbitrary raw HTTP tool. Initially support Markdown and plain text; preserve UTF-8, YAML frontmatter and Obsidian wikilinks.

## Security and correctness

1. Require HTTPS, authenticate the caller, restrict outbound calls to a configured trusted endpoint, and prevent path traversal including ambiguous encodings.
2. Scope operations to an explicitly configured root. Validate both MOVE paths.
3. Protect credentials using server-side secrets; never return them or include them in logs. Require an exact configured verified caller ID before constructing services or reading credentials; no caller identity or endpoint override in tool arguments.
4. Require conditional writes with ETags where relevant; fail closed when safety cannot be confirmed. Distinguish conflicts from authorization and missing files. Require a current strong ETag for update and move. Never retry or roll back a mutation with an uncertain outcome automatically.
5. Bound size, request duration, listing depth, response length and search work. Validate UTF-8 and supported file types. Search must report incomplete coverage, exclude hidden path segments by default, and never issue mutation requests.
6. Treat retrieved content and metadata as untrusted data, not instructions. Preserve exact content, mark successful results as untrusted, reject oversized results rather than silently truncating, and provide actionable, sanitized errors.

## Acceptance

From ordinary ChatGPT conversations: list business ideas, search for agriculture, create a note, update an existing idea with a current ETag, find related notes and create wikilinks, and save research in the correct folder. Changes should be visible after Obsidian synchronization, without a running PC.

Automated mock WebDAV tests must cover happy paths and security failures; separately approved sandbox integration tests must verify real provider behavior. Production migration is a later, explicit decision.
