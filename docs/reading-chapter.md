# Reading chapters through MCP

`reading_chapter_write` saves one chapter of a book into
`Learning/Books/<book>/understanding.md` and then marks it done in the `progress`
tracker of that book's `meta.md`, which the Home page reads. The workflow and the
file format belong to `Learning/Books/AGENTS.md` in the vault. Highlights (📌) and
notes (💭) belong to [`reading_notes_write`](reading-notes.md).

## Tool

| Input | Behavior |
| --- | --- |
| `book` | Exact folder name directly inside `Learning/Books/`. |
| `chapter` | Number in the `chapters/ChNN_` file name, which must equal the `chapter` field in that file. |
| `map` (optional) | `outline`, nested `- ` bullets, and `concepts`, a list of `term` and `explanation`. They are one object because they share one AI-labelled block, which is replaced as a whole. |
| `understanding` (optional) | The reader's own new words. At least one of `map` and `understanding` is required. |

The result is `{path, heading, created, map, understanding, progress}`. `map` and
`understanding` are `saved`, `already_saved` or `not_sent`; `progress` is
`updated` or `already_updated`.

The server owns the format and the title. The heading is `## Ch{N}. {title}`, with
the title from `chapters/` minus a leading `N. `, exactly as the Home page builds
its link.

## What stays the same

The server compares the edited text with the original before saving:

- Every other chapter and section must be byte for byte the same. A new chapter is
  inserted after the closest earlier chapter number.
- Everything already under `我的理解` must still be there, unchanged, at the start of
  the block. This includes the `> 📥` seed and any placeholder comment. New text goes
  after it, below its own date line. In a chapter created by the same call, the date
  under the chapter heading covers the text, as in the record format.
- The reader's words are stored as sent. Only line endings are normalized and outer
  blank lines removed. Text that would break the record (a level 1 to 3 heading, or a
  code block or comment that never ends) is refused, not changed.
- In `meta.md`, only the sent `map` and `understanding` fields of that chapter become
  `done`. The other values, comments and the body stay the same.

A missing or empty `understanding.md` of an existing book is started with the
`/book-init` heading.

## Saving, conflicts and retries

Each file is saved on the condition that it is still at the revision just read, or
still absent. After a conflict the server rereads the file and repeats the edit, up
to three tries in total.

`understanding.md` is saved first, so the tracker never reports a chapter that is
not saved. An unusable tracker is refused before the first save. If only the second
save fails, the tool returns `progress_not_updated`. Repeating the same call is
always safe: text that is already a whole entry of the chapter is not added again,
on any later day. The same words therefore cannot be recorded twice on purpose.

## Errors

These errors return `code: guidance`; shared codes such as `timeout` have no guidance.

| Code | Meaning |
| --- | --- |
| `book_not_found` | No `meta.md` in a folder with this name. Run `/book-init` first. |
| `chapter_not_found` | No `chapters/` file for this number. |
| `unexpected_structure` | A file does not have the expected form, for example two headings for one chapter. Nothing was guessed. |
| `invalid_map`, `invalid_understanding` | The text cannot be stored as sent. |
| `revision_conflict` | The file kept changing. It was not overwritten. |
| `progress_not_updated` | The chapter is saved; the tracker is not. Repeat the call. |

## Finding the input with the read tools

`list_notes` on `Learning/Books` lists the books. `meta.md` names the highlight
sources and progress, `MOC.md` or `chapters/` lists the chapters, and
`understanding.md` holds the current text. `read_note` opens all of them.
The full-text cache is not in the bucket, so a client cannot read the book's text and
builds the map from the conversation and the highlights.

## Layering

| Module | Responsibility |
| --- | --- |
| `src/reading-chapter-tools.ts` | MCP registration and write-scope step-up. |
| `src/reading-chapter.ts` | Paths, title lookup, save order, conflicts and retries. |
| `src/chapter-record.ts` | The `understanding.md` format and the check that nothing else changed. |
| `src/progress-tracker.ts` | The `progress` edit in `meta.md`. |

## Authorization and IAM

The tool reuses the shared `<McpEndpoint>/write` scope and the owner group check.
`readingChapter.writesEnabled` in `config/mcp-runtime.json` drives both the runtime
and the IAM boundary; mismatches fail synthesis. The runtime role gains encrypted
`s3:PutObject` for `Learning/Books/*/understanding.md` (create, or replace at an exact
revision) and `Learning/Books/*/meta.md` (replace at an exact revision only). An IAM
`*` also matches subfolders, so a deny covers deeper paths. IAM cannot check that the
book exists; the application service does. Dates use `practice.timeZone`.

## Activation

Follow the [reading notes activation steps](reading-notes.md#activation). The
foundation update, Plan and production Apply all need the owner's approval. During
Apply, the previous code rejects the unknown `readingChapter` key until the code
update completes.
