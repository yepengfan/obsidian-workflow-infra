# Reading notes through MCP

`reading_notes_write` saves one book's Reading Notes file: its highlights (📌) and
notes (💭), grouped by chapter, as a whole Markdown file directly inside the
vault's root `Reading-Notes/` folder. It writes no other note. A chapter's map and
the reader's own understanding belong to [`reading_chapter_write`](reading-chapter.md).

## Tool

| Input | Behavior |
| --- | --- |
| `path` | Must match `^Reading-Notes\/[^\/]+\.md$` (case-sensitive), at most 1,024 characters. No subfolders. The ordinary [path rules](mcp-server.md#tools-and-retrieval) also apply, so backslashes, control characters and S3 keys over 1,024 UTF-8 bytes are rejected. A Chinese character takes 3 bytes. |
| `content` | The complete Markdown, 1 to 500,000 characters, counted as UTF-16 code units (an emoji counts as two). |

The call replaces the file, or creates it when it is absent. It does not append,
merge or check a revision, so text missing from `content` is lost. The result is
`{path, bytes}`, where `bytes` is the UTF-8 size written.

## Size limits on the way

500,000 Chinese characters are about 1.5 MB of UTF-8, or 3 MB when a client sends
JSON `\u` escapes. Both fit the configured `limits.requestBytes` (5 MiB), which the
Lambda entry point and the MCP transport enforce, as well as the 6 MB Lambda
invocation payload and the 10 MB API Gateway request limits.
`test/reading-notes.test.ts` sends both forms through the Lambda handler.

## Reading saved files

The read tools can already see `Reading-Notes/`, because they cover every Markdown
note under the note prefix. `read_note` returns a large file in chunks of at most
16 KiB. Body search reports files over 256 KiB as `too_large`.

## Authorization and IAM

The tool reuses the shared `<McpEndpoint>/write` scope and the owner group check.
`readingNotes.writesEnabled` in `config/mcp-runtime.json` drives both the
runtime and the IAM boundary; mismatches fail synthesis. The runtime role gains
only encrypted `s3:PutObject` on `<notePrefix>Reading-Notes/*.md`, from
`readingNotesWriteResources` in `src/reading-notes.ts`. An IAM `*` also
matches subfolders; the path pattern in the application service rejects those.

## Activation

1. After merge, review and apply the IAM foundation update through local SSO,
   following [the permission-update procedure](github-actions.md#one-time-foundation-and-github-environment-setup).
   Until then the trust check skips Plan and Apply.
2. Rerun the `plan and apply` run, review its Plan and approve production Apply.
3. Refresh the tool metadata in each connected client. The write scope is
   unchanged, so a connection that already holds it does not need to reconnect.
4. Save a test file, read it back with `read_note`, then save it again.

During Apply, Lambda can briefly start with the new `MCP_OPTIONS` before the new
code. The previous code rejects the unknown `readingNotes` key until the code
update completes.
