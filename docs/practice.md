# Practice through MCP

The practice integration adapts the existing `obsidian-workflow` skill for the
ChatGPT connection. It supports Algorithm and System Design. Generic practice
asks which domain with due work to start; an explicit domain starts directly. When only
one domain is conclusively enabled, or only one has due work, it starts automatically.
Complete the chosen domain's due reviews before new practice.
The MCP server is the only scheduler: local sessions call the same tools.
ChatGPT guides and assesses the conversation; Lambda performs typed data
operations. Lambda does not host an LLM, execute arbitrary code or run a local
Python process.

## Runtime composition

`src/skills.ts` centrally manages the ordinary note tools and enabled practice
skill, and is imported by `src/handler.ts`. Note-tool schemas and registration
live in `src/note-tools.ts`; practice registration lives in
`src/practice-tools.ts`. The handler owns HTTP, authentication, request budgets
and MCP transport, without constructing either domain service. An explicit
additional-skill list overrides optional practice registration while preserving
the ordinary note tools.

`src/skill.ts` defines the registration contract. `src/note-store.ts` defines
separate read and write ports; `src/s3.ts` implements both. Practice saves are
always create-only or pinned to a revision; only [Journal](journal.md)
overwrite and [reading notes](reading-notes.md) use an unconditional write. Services depend on
those ports, and expected errors use the transport-independent type in
`src/errors.ts`. `src/runtime.ts` wires the S3 adapter into the handler and
supplies the write capability only when a vault write feature is enabled. A reader that also
happens to implement `put` is not implicitly treated as a writer.

## Rollout state

The versioned configuration enables practice writes. System Design adds new
write paths and therefore requires its own IAM foundation update. Activation
requires two separately approved infrastructure changes: the local-SSO IAM
foundation update, followed by the application deployment through GitHub Actions.
Apply the IAM prerequisite before approving the application Apply. A merged
configuration change alone does not grant the running Lambda write access.

Once deployed, `practice_add_review`, `practice_record_review`,
`practice_create_note` and `practice_update_note` are available to owners with
both read and write OAuth scopes. The workflow previews proposed changes and
obtains explicit save confirmation; see [Closing an attempt](#closing-an-attempt). System Design reuses the existing `/write`
OAuth scope. Refresh the connection's tool metadata after deployment; an owner
already authorized for writes does not need a new scope.

Follow the activation procedure below and verify save, cancellation, conflict
and retry behavior in an explicitly approved disposable session. Local tests
validate the protocol and persistence logic; ChatGPT confirmation behavior and
live S3 writes still require acceptance checks.

Start with a generic request:

> Let's practice. Show my due work across available domains.

Or explicitly choose a domain:

> Start my Algorithm practice.

> Start my System Design practice, then the Ticketmaster problem.

For the second request, call `practice` with `domain: "system-design"`.

`practice` is an MCP tool the model can call. Connecting the server does not
install local `SKILL.md` files as native ChatGPT slash commands. The tool returns
the user-requested workflow and an instruction catalog. The model retrieves
referenced definitions using `practice_instruction` and private data using MCP
read tools. Actual ChatGPT workflow interpretation still requires a human smoke
test; deterministic tests prove the protocol and persistence behavior.

## Source of truth

`workflows/practice.json` is a generated, versioned snapshot of the canonical
workflow repository's public tracked definitions, including guides, templates
and review content definitions for both domains.
`workflows/practice-entry.md`, `workflows/practice-overview.md` and
`workflows/practice-adapter.md` are the maintained MCP adaptations; the importer
includes them in the snapshot. A domain's own adaptations live in
`workflows/practice-entry-<domain>.md` and are appended to the entry only for
that domain, so Algorithm never receives the System Design or SD Blocks canvas
rules. The service fills domain-entry placeholders and
returns a shared catalog for generic entry or a domain-specific catalog for
ready results. The shared catalog now includes the canonical top-level practice
skill. The MCP adapter explicitly overrides its module-menu and new-problem
handoff rules with the entry policy described below. The canonical guides call
the practice tools by name, so no tool mapping is needed.
The snapshot contains no private review items, submissions, notes, credentials
or environment files.
The manifest records the upstream commit and each source file's SHA-256.
Text punctuation is normalized from long dashes to plain dashes in the imported
representation. Historical notes in S3 are never normalized or bulk rewritten.

Refresh deliberately from a clean local canonical checkout:

```sh
npx --no-install tsx bin/import-practice-workflow.ts /path/to/obsidian-workflow
npm run check
```

Review the generated diff; never edit the snapshot manually. Refresh does not
fetch code, execute upstream scripts, upload to S3 or deploy anything.
CI and Lambda use the committed snapshot. Runtime ZIP builds from the same
committed snapshot remain deterministic.

After merge, a change of only the snapshot, the texts in `workflows/`, `docs/` and
`test/` [deploys without a second approval](github-actions.md#automatic-apply-for-practice-rules).
A change of tool wording in `src/practice-tools.ts` is server code and still needs it.

The live S3 practice-review manifest controls `enabled`, the global `schedule`
rule and `shared_criteria`. Its `consumers` table registers each module that
uses spaced review: `enabled`, `module`, `flow`, `time_limit` and an optional
`placement_interval` (see [Queue and schedule](#queue-and-schedule)). Each module
declares `pass_criteria` in its own `module.md`, referring to shared criteria
by id or defining its own with an `id` and a `rule`. A module is usable only
when all five hold, checked before its actions:

1. practice review is enabled (`practice_module_disabled`); a manifest missing these settings, such as one without `consumers`, fails every module with `invalid_practice_config`
2. its consumer entry is enabled (`consumer_disabled`, or `consumer_not_registered` when absent)
3. its own module is enabled (`domain_module_disabled`, `invalid_domain_module`)
4. its entry, pass criteria and own data are valid (`invalid_consumer_config`, `invalid_review_time_limit`, `invalid_placement_interval` for one that is not a schedule interval, `invalid_pass_criteria` for none, an unknown shared id, a repeated id or a missing rule; for SD Blocks, `block_map_missing` or `invalid_block_map` as described in [SD Blocks](#sd-blocks))
5. its workflow was imported: `flow` matches the definition in this server's snapshot (`workflow_mapping_changed_refresh_required`)

`practice` reports a module switched off by 2 or 3 as `disabled` and any other
failure as `unavailable`, with the reason and, where the check found several
problems, each one in `errors`. A disabled Algorithm module
does not block System Design, or vice versa. Entries for other domains in the
shared manifest are ignored.
A changed workflow mapping requires a reviewed source refresh,
rather than loading arbitrary executable code. Missing/invalid configuration
fails closed. Module configuration and guide files cannot be saved through the
practice write tools.

## Tool surface

| Tool | Behavior |
| --- | --- |
| `practice` | With no domain, discover availability and return an overview or sole-domain workflow. With an explicit domain, return its guarded workflow. |
| `practice_instruction` | Read a bounded chunk of one packaged instruction document. Continue from `next_offset` until `complete` is true. |
| `practice_reviews` | Read one domain's complete review queue from the index. An explicit domain is required on every call. |
| `practice_review` | Return a neutral prompt, revision and `last_result` (`passed`, `failed` or null); feedback phase may include history. An SD Blocks item also returns its block, with points in the order the next round asks them. |
| `practice_read_note` | Read one complete bounded Algorithm, System Design or SD Blocks note and its revision for a potential edit. |
| `practice_design_outline` | Return in-scope follow-ups and canonical evidence; see [System Design evidence](#system-design-evidence). With `problem`, also the problem's own deep dives in asking order; see [Deep dives](#deep-dives). |
| `practice_design_preflight` | Return a problem's blocks with their SD Blocks reviews and gaps; see [Pre-problem check and roadmap](#pre-problem-check-and-roadmap). |
| `practice_design_template` | Draft unsaved session progress, Excalidraw files and native `canvas.drawing` data for a new System Design topic. |
| `practice_design_canvas` | Read the exact selected session or block review canvas as native drawing data, with its source revision; supports plain JSON and legacy compressed-json without saving. |
| `practice_block_template` | Draft an unsaved SD Blocks review canvas, showing the block and the scenario, at `Blocks/Reviews/<block>/<day>-<attempt>.excalidraw.md`. With `points` it first locks them and their checks; see [Fixed checks](#fixed-checks). With `redo` and one point it is the canvas of a [redo](#redos). |
| `practice_block_checks` | Return the locked checks of an SD Blocks attempt for judging, after the learner has submitted; read-only. |
| `practice_add_review` | Create an unstarted review object without overwriting an existing one. |
| `practice_record_review` | Append an ended attempt/reflection and calculate scheduling deterministically. |
| `practice_confirm_verdict` | Prepare the full record of an Algorithm attempt before its closing message in the text flow; read-only. |
| `practice_closeout_preview` | Check an ended round, store it and show its closing message as a card; see [Closeout card](#closeout-card). |
| `practice_closeout_commit`, `practice_closeout_status` | Used by the card only: save the next file of a preview, or read what is saved. |
| `practice_finish_round` | Close out a confirmed attempt with its criteria judgment, including System Design assessment and profile saves. |
| `practice_finish_redo` | Record the redo of one wrong point without changing its item's stage or dates; see [Redos](#redos). |
| `practice_rebuild_design_profile` | Rebuild the generated index; see [System Design evidence](#system-design-evidence). |
| `practice_stage_canvas` | Stage a reviewed drawing and return its snapshot receipt. |
| `practice_save_canvas` | Conditionally save a reviewed drawing and verify it by reading it back. |
| `practice_create_note` | Create an approved practice data Markdown file if absent. |
| `practice_update_note` | Apply selected unique text-anchor edits with an expected revision. |

Write tools, `practice_confirm_verdict` and `practice_block_checks` are absent from the catalog while writes are disabled.
Every write requires both the resource-bound read and write scopes and owners
group membership. Tool annotations request careful host handling but are not
proof of human approval. The workflow requires showing the intended change and
obtaining explicit confirmation before saving. Verify that behavior in ChatGPT
before activating production writes; never use a `confirmed: true` argument as
an authorization mechanism.

## Entry policy and compatibility

`practice` no longer defaults to Algorithm. Its result has `status`:

| State | Meaning |
| --- | --- |
| `overview` | At least one domain is available; read each queue, then let the learner choose, or start the only domain with due work. |
| `ready` | An explicit domain passed its checks, or discovery confirmed exactly one enabled domain with all other checks conclusive. |
| `unavailable` | No supported domain is usable. Explain the reasons and stop before queue reads. |

Discovery reads the shared manifest once and at most two registry-defined module
guards, with bounded parallelism and the existing abort signal. The entry call
reads no learner records or review queues. `available_domains` lists usable
choices; `unavailable_domains` distinguishes confirmed `disabled` from
`unavailable`, with public reason codes. `availability: partial` means a missing,
unreadable or invalid guard, mapping or time limit prevented a conclusive check.
It never permits sole-domain auto-entry. Global practice disablement and invalid
shared configuration remain errors. Cancellation and unexpected failures are
propagated rather than converted into successful availability results.
For explicit-domain calls, availability describes that requested domain only;
other modules need not be enabled or checked.

For generic entry, ChatGPT composes existing `practice_reviews` calls with an
explicit domain for each available module. Each call returns that domain's
complete queue, ordered by next date and stable ID. With a native choice tool it offers
one choice per domain with due work, showing its due count, minutes per item and first
title. Without one it sends a text overview with complete counts, up to five neutral
titles per domain and the unstarted items. Upcoming items are not due. An
incomplete or failed scan is marked partial with lower-bound counts and missing
coverage. It cannot establish zero due work or complete ordering. Retry or an
explicit narrower-domain selection is offered; scans restart on local-date
changes. Availability and queue completeness are separate: a complete guard
check does not imply a complete queue scan.

When due work exists, wait for the choice. Exactly one domain with due work starts
directly, unless a partial check, an unfinished session or a pending registration needs a
decision first. An explicitly selected item is reviewed first after verifying its active state and persisted domain,
then the remaining due items in that domain follow date/ID order. Other domains'
outstanding work is named again after the last due review. Each review uses its own domain's
workflow and time limit. Pause, resume, stop and direction changes take precedence.

Reviews and new practice never run into each other. After the last due review of the
chosen scope, practice stops; a problem or domain the learner already asked for is
offered by name. After new practice, no review starts by itself. A complete empty
overview goes straight to the new-practice domain question, rechecking availability
at the handoff; a sole confirmed enabled domain needs no question. An explicit domain
with nothing due at the start goes straight to a new problem.

This is an intentional compatibility change for callers omitting domain:
`practice_reviews` now rejects a missing domain rather than querying Algorithm.
Refresh tool metadata after deployment. Stable-ID prompt and record calls still
use the persisted item's domain; they need no additional argument. No server-side
session or preference store is introduced. The agent retains conversational
intent; Lambda remains stateless. No write paths, IAM grants or OAuth scopes are
added by this entry change.

## Queue and schedule

The queue reads one domain's active rows from the
[practice review index](practice-index.md) in a single call, with no pages or
cursors. Records of a domain without a registered consumer are indexed but never
listed, and are rejected by selected-review and record operations.

The index trails note saves by seconds. Before returning, every due or unstarted
row is confirmed against its note's current revision, at most four reads at a
time. A changed note replaces its row, so a just-recorded round never reappears
as due. Rows with a redo are confirmed in the same way. Upcoming Algorithm rows are returned without reading notes; the daily
reconcile bounds their staleness. System Design also confirms upcoming rows and
normalizes their schedules as described below. A newly added review can take a
few seconds to appear.
An unreadable index returns `review_index_unavailable`, and a malformed due note
returns an error, never a false empty queue. Refresh after recording a round.

Due items are overdue/today, ordered by `next_review` then stable ID. Upcoming
and unstarted objects are separate. A neutral prompt excludes earlier answers,
reflection history and post-attempt focus. Feedback is requested after the
independent attempt. The owner still has ordinary note-read access; the phase
separation is a coaching rule, not an access control against the owner.

Every module follows one schedule rule, read from the live manifest's
`schedule`. A module cannot change it.

- An item starts at stage 0: it has never passed. Stage N waits
  `intervals[N - 1]` days (1, 3, 7, 14, 30), counted from the day the
  attempt ended.
- A pass moves up one stage. A pass at the top stage, with
  `archive_after_final: true`, sets `status: archived`, `archived_on` to the
  completion day and `next_review: null`; without it the item repeats the top
  interval. Archived items leave the queue and refuse further records.
- A fail drops `on_fail.step_back` stages, never below 0. With 0 the item keeps
  its stage. It is retried after `on_fail.retry_days`, but never later than the
  interval of the stage it is then at; stage 0 uses the first interval.
- With `step_back: 0`, a pass at the top stage directly after a failed round does
  not archive. The item stays there and waits the top interval once more, and the
  next pass archives it. Another fail starts the retry again.
- Whether the latest round passed comes from the item's history, as in a replay. If
  that cannot be read back, `last_result` decides, and an item with neither archives.
- Early attempts count like on-time ones.
- A module whose consumer entry sets `placement_interval` can record an item's
  first attempt as a placement (`placement: true`). A passed placement moves
  straight to the stage that waits that interval, instead of stage 1; a failed
  one is an ordinary fail. A placement on a later attempt is refused with
  `placement_requires_first_attempt`, and one in another module with
  `placement_not_supported`. The history entry's result line records
  `Placement`, so a replay reaches the same stage.

The settings are live, so a change of the manifest applies to the next recorded
round without a deployment. Saved stages and dates stay as they are. Two examples:

| Settings | Fail at the 14-day stage | Fail at the 30-day stage |
| --- | --- | --- |
| `step_back: 1`, `retry_days: 1` | 7-day stage, retry after 1 day, a pass waits 14 days | 14-day stage, retry after 1 day, a pass waits 30 days, the next pass archives |
| `step_back: 0`, `retry_days: 3` | 14-day stage, retry after 3 days, a pass waits 30 days | 30-day stage, retry after 3 days, a pass waits 30 days, the next pass archives |

Every ended attempt is judged, including a first attempt at a new problem. The
agent submits `criteria`: every criterion in the module's `pass_criteria`, once
each, with `met` and its `evidence`. The core rejects a missing, extra or
repeated criterion with `criteria_mismatch` before any write, and computes the
result itself: an attempt passes only when every criterion is met, apart from those a
module with [redos](#mistake-notes-and-redos) only records. The item
stores `last_result` and `unmet_criteria`; the history entry lists each
criterion with its evidence. Retrying a registered attempt ID does not advance
again, including after archive.

Items recorded before this rule were migrated once with
`bin/migrate-review-schedule.ts`, which replays each history from stage 0.
Legacy outcomes convert as agreed: `independent` meets every criterion,
`assisted` misses `no_substantive_help`, and `incomplete` misses the module's
completion criterion (`tests_pass` or `all_steps_done`). A placement replays at
its module's placement stage. `completed`, written
when a System Design attempt omitted its outcome, never recorded independence
and misses `no_substantive_help`. Replay reads an attempt only at a full entry
heading with its result line, and criteria only from that entry's own
`#### Pass criteria` block, so learner text cannot change the result. Run it on a temporary
vault copy first:

```sh
npx --no-install tsx bin/migrate-review-schedule.ts /path/to/vault-copy --report report.json
npx --no-install tsx bin/migrate-review-schedule.ts /path/to/vault-copy --write
```

Without `--write` it only reports. With `--write` it refuses to run while any
item has an error, rewrites only the schedule frontmatter, keeps every history
entry as recorded and verifies that a second pass changes nothing.

A replay applies the manifest's settings of today to every round, so it gives the recorded
result only for rounds recorded under the same settings. After a change of `on_fail`, a run with
`--write` would rewrite the stages of items that failed before it: a changed setting needs no migration.

The configured IANA timezone determines today; UTC does not silently replace
the vault calendar. `completed_on` preserves the actual completion date on a
later save. Future dates and dates preceding the last recorded review are
rejected.

### Mistake notes and redos

An optional top-level `redo` in the practice-review manifest turns this on for the
domains it lists. Without it nothing here applies: results and written records stay
as they were. It sits outside `schedule`, so an older server ignores it. A value that is
not valid fails every module with `invalid_practice_config`, like the rest of the manifest.

```yaml
redo: {after_days: 3, minutes: 5, domains: [sd-blocks]}
```

- `practice` returns `redo` by domain. An attempt may then carry `mistakes`, one
  `{id, answered, right, gap, remember}` per point answered `partial` or `weak`. A note for
  another point is refused before any write (`mistakes_mismatch`). A missing note is not:
  the point is recorded without one. While a domain has no redos, `mistakes` is ignored.
- The history entry gets a `#### Mistakes` section after its results, with one heading per
  missed point and the note below it. `src/srs/mistakes.ts` owns the format:

  | Heading | When |
  | --- | --- |
  | `` ##### `id` · wrong · redo 2027-03-05 `` | A wrong point, `after_days` after the round |
  | `` ##### `id` · wrong · first next time `` | Every point of the round was wrong, so the whole round comes first |
  | `` ##### `id` · partly right · first next time `` | A partly right point |

- A redo is a record of its own between the rounds, `### 2027-03-05 · Redo <id>`. It has no
  round number, is not in `review_count` or `attempt_ids`, and its ID goes into `redo_ids`.
  `practice_finish_redo` writes it; see [Redos](#redos).
- The latest result of a point decides its state: right closes it, and a missed one is open.
  Only results with a heading in `Mistakes` open a point, so older records open none.
- `open_points` in the item's properties is a copy of that state for the queue and the
  dashboards, `[{id, state, date, due}]`. `date` is the day of the record that left the point
  open, and only a wrong point with a redo has `due`. It is saved in the same conditional write as the record, and absent when nothing is open. A point that
  left `Blocks.md` is not listed. The history decides, and the copy is used only when the
  history cannot be read back. A round saved after the setting was removed still closes the
  points it answers right.
- `practice_review` adds `open` to each point of a block: `null`, or `state` with the `redo`
  date or `null`.
- Learner text cannot pass for a redo. Once an item can have one, a line of learner text that
  would read as a redo heading is saved with a backslash before it, which Markdown does not show.
  Only as many redos are read as `redo_ids` names, counted from the newest.

A domain with redos is also judged more lightly, since one wrong answer comes back by itself:

- **Points.** The server works out `points_answered` in every SD Blocks round, with or without
  fixed checks: met unless every examined point is wrong. A value the client sends is ignored.
- **Recorded criteria.** `recorded_only` in the module's own `module.md` lists declared
  criteria that never fail an attempt, such as `[no_substantive_help, within_time_limit]`. They
  are judged like the others. One that is not met is written as `Recorded` instead of `Not met`
  and is not in `unmet_criteria`. At least one criterion must be left to decide
  (`invalid_pass_criteria`). The list has no effect while the domain has no redos.
- **Help.** A point with `helped: true` is at most `partial`. Its evidence says so when fixed
  checks decide it.
- **Primer.** An attempt with `primer: true` never passes: `points_answered` is not met. The
  closeout card takes this from its own `primer`.
- **Placement.** A passed placement with a wrong point starts at stage 1.
- **Last stage.** A pass does not archive the item while a point is wrong, also one this round
  did not ask. The item waits the top interval once more. A partly right point does not hold it,
  and neither does a point that left `Blocks.md`.
- **Order.** `practice_review` puts the points that are wrong first, then the partly right ones,
  then the order under [SD Blocks](#sd-blocks).

A redo in the history is the latest result of its point, with or without the setting, but it does
not count as a round: `examined` and the number of times mastered stay as they are.
`bin/migrate-review-schedule.ts` replays all of this. It cannot know which points existed at the
time, so a round that archived its item is taken to have left none of them wrong.

### Redos

While a domain has redos, `practice_reviews` also returns `redos`: one entry per active item,
`{id, title, due, points, minutes}`, ordered by `due` then ID. It never names a point. Only wrong
points with a date count; `queuedRedo` in `src/srs/mistakes.ts` holds the rule, and the dashboard
in the vault follows the same one:

- The redos are merged into the normal round when that is due by today, or no later than one day
  after the first redo. They then have no entry, and the review has `redo_first`, their number.
  This is worked out on every read, so it stays right when a date moves.
- Otherwise the entry has the earliest date and counts the points due by then, or by today when
  that is later. `minutes` is the setting's `minutes` for each of them.
- A point that left `Blocks.md` has no redo, and neither has an archived item.

A redo has a canvas of its own. `practice_block_template` with `redo: true` and exactly one point
heads it `Redo: <block>` and names the setting's `minutes`. Without the setting it is refused
(`redos_not_enabled`).

`practice_finish_redo`, or the [card](#closeout-card), records one point: `{id, attempt_id, completed_on, minutes, scenario, point,
mistake}`. `point` is judged as in a round, by its [fixed checks](#fixed-checks) when its canvas
locked some. `mistake` is the note on a missed point, without an ID.

- **One write.** The record, `redo_ids` and `open_points` change together. Stage, `next_review`,
  `last_review`, `review_count` and `last_result` stay as they are.
- **Which point.** It must be wrong with a date, and last answered before `completed_on`
  (`redo_not_open`). A redo may be early, or be saved while the normal round is due too.
- **Two devices.** When another write reaches the note first, the redo is checked against the new
  note, at most three times, and refused if the point is no longer open.
- **Retry.** A recorded `attempt_id` returns its result and adds nothing, also after the setting
  was removed. One ID cannot serve two points, or a redo and a round (`attempt_already_recorded`).
- **Order.** The history is in date order. A redo before the item's last record, or a round before
  its last redo, is refused (`review_date_precedes_last_review`).
- **Result.** `result`, and `open`: `null` for a point that is right, otherwise its state with the
  next redo date, or `null` when the next round asks it first.

## Closing an attempt

An attempt ends with one short message. It is both the feedback and the save preview, and
one save reply, or one click on its card, confirms every write it names, including the
`practice_create_note` and `practice_update_note` files. **Closing message** in the
imported `Learning/Practice/Review/AGENTS.md` owns its parts, replies and special cases.
Three parts are specific to MCP:

- For an Algorithm attempt that is otherwise ready to pass, the text flow gives
  `practice_confirm_verdict` the full proposed record before the message. The learner sees
  only the message. The card takes `verdict` instead.
- A canvas can be saved only from its snapshot receipt or, in the text flow of a round
  without [fixed checks](#fixed-checks), its exact complete scene. Otherwise the closeout
  saves no canvas.
- In the text flow of a graded round with fixed checks, the message is the `closing_message`
  of `practice_closeout_preview`, which holds the server's results and every check.

A reflection is optional. Without one, omit `reflection`: no reflection section is written,
and grading and scheduling are unchanged. Supplied reflections are stored verbatim,
separate from observations and submitted work. `observations` holds the best solution only
when it was shown before saving; otherwise it holds a short note saying so.

### Closeout card

`practice_closeout_preview` shows the closing message as an MCP Apps card with its buttons, so
one click saves everything. The card is the default, and the text flow is the fallback;
**Closing message** decides which one a client uses. The parts:

- **Preview.** The server checks the whole round with the rules of `practice_finish_round`,
  works out the result and next review date, and stores it under
  `Learning/Practice/.canvas-reviews/closeout/`. No note is written. There is one preview per
  attempt: a newer one ends the older card. An unsaved preview can be saved for 7 days.
- **Save.** The card calls `practice_closeout_commit` until everything is saved. Each call
  writes one file, in the order canvas, notes, review record, session and profile, so each fits
  the request deadline. A retry, double click or lost answer writes only what is missing, and
  the round keeps its date. A file changed elsewhere is never overwritten: the card asks for a
  new preview, which keeps what is already saved.
- **Result.** If the result or next review date would differ from what the learner confirmed,
  nothing is recorded. Coverage appears only after the save, never in the preview.
- **Last step after a fail.** When a pass repeats the last step instead of archiving the item,
  `card.schedule.note` says why. The card shows it below the date and `closing_message` below the heading.
- **Dispute a check.** A round with [fixed checks](#fixed-checks) lists every check of its points.
  The button asks the chat to judge one of them again. The new preview keeps the attempt and its
  date and sends `appeal: {point, check}`; it is refused with `appeal_mismatch` if any other check,
  its evidence or the date differs. Without `appeal`, every check that differs from the previous preview is marked.
- **Your reflection.** The card shows `attempt.reflection` above **To save**, and after the save among
  the result and saved files. It is the text the record gets, as plain text and line for line;
  `closing_message` shows it in a code fence that the text cannot close. It is left out when the
  record will not hold it, such as for an archived item. If chat recorded the attempt first with
  other words, the status says `reflection_differs` and the card shows none.
- **Mistake notes.** While a domain has [redos](#mistake-notes-and-redos), its card has `mistake_notes: true`.
  Each missed point then carries `mistake`: its note, or `null` when none was sent, and when it is asked
  again, on its `redo` date or `first` in the next round. It is neither when the pass archives the item. The
  server scores every round, so each row of `message.results` needs its point's ID and no result.
  `fix_next_time` is neither shown nor recorded. The checks are one fold, the results are called right,
  partly right and wrong, and a criterion the server worked out from the points is left out, since the
  table says the same. Something that is only recorded says so and has no cross (`mark`). If chat recorded the
  attempt with other notes, the status says `mistakes_differ` and the card hides its own.
- **Redo.** `redo` instead of `attempt` takes the fields of `practice_finish_redo` without `id`, and `message`
  holds one row of results and nothing else (`redo_mismatch`). `card.redo` says how the point comes back and how
  many redos are `left`, and `schedule` stays `unchanged`. The saved card shows no steps and no other points. The
  card asks for a new preview when the point has no redo any more, or when its next date, or the stage or
  next review of the block, would differ from what the learner confirmed.
- **Saved card.** `practice_closeout_status` adds `progress` once everything is saved: the live
  schedule's `steps` in days, the item's `stage`, and whether it is `archived`, waits for a `retry`
  after a fail, or was `placed` past the earlier steps. `next_pass` says what a pass in the next round
  does, by the same rule that records it: `moves_up`, `repeats` the last step once after a fail, `archives`,
  or `stays` on a schedule that archives nothing. `progress` is left out when it cannot be worked out.
  The card shows it with the points of this round and the other points. Once the chat has taken the
  message, only a small control to send it again stays; otherwise the full button does.
- **After the save** the stored preview keeps a receipt without its content. A reopened
  saved card shows the result and reflection from the tool result that the chat kept, and what is
  saved from the server. A preview that is
  never saved stays there, as the runtime role cannot delete.

The commit and status tools are marked as card-only, but that is a hint to clients, not access
control: the server authorizes and checks every call. `src/closeout.ts` owns the flow,
`src/closeout-subject.ts` what is recorded, a round or a redo, `src/closeout-card.ts` the message rules and `src/closeout-view.ts` the page. Clients cache the page
by its URI, so a changed page gets a new version in `src/closeout-widget.ts` and the earlier URIs stay.

## Multi-day System Design practice

Progress checkpoints and completed review rounds have separate lifecycles. A
session may remain WIP across multiple days. Confirmed updates to progress.md or
the canvas save the current work without creating a review item or changing an
existing item's due date, stage or review count. Preserve the session's original
started date and resume its saved progress when the learner continues.

Pausing or reaching the end of a day is not a failed attempt. Only an attempt
that actually ended is judged. The card records it, or in the text flow
`practice_finish_round` after an ended attempt whose closing message the learner
confirmed; it delegates scheduling to the same registration flow as
`practice_record_review`. A paused existing review may remain due or
overdue until that recording succeeds.

For example, start on November 12, save checkpoints on November 13 and 14, and
end the first attempt on November 14. Its first review is due November
15, whether it passed or failed. If confirmation and saving happen on November 15, retain
`completed_on: 2026-11-14`; do not count from the start or save date. Checkpoint
saves alone start no countdown. A later review uses its applicable
stage interval, still measured from that attempt's actual completion date.

## Concurrency and note edits

S3 creation uses `If-None-Match: *`; updates use the previously read ETag in
`If-Match`. Conflicts never fall back to unconditional writes. Reread the file,
reconcile the intended change, and show it and reconfirm when it differs from what was
confirmed.
`attempt_id` is stable across retries. An already recorded ID returns
`recorded: false` without appending another round or advancing the schedule.

Approved paths are defined once in `src/practice-domains.ts`, shared by runtime
validation, workflow import and IAM synthesis:

- Algorithm: direct Markdown children of Patterns, Atoms and Log.
- System Design: direct Markdown children of Patterns, Insights and Log;
  `Solutions/<session>/progress.md` and
  `Solutions/<session>/<canvas>.excalidraw.md`.

Review attempts use their dedicated tools. The shared review folder remains
unchanged; the backend enforces each record's domain. Configuration, guides,
indexes, templates, reference articles, shared attachments and other session
files are not writable through generic note tools. The generated profile uses
the dedicated [evidence flow](#system-design-evidence). Multiple note saves are
independent operations. Report each result honestly, including partial success.

## System Design attempts

There are no guided rounds or fixed round counts. A first attempt at a new
problem may be coached; every later review is an independent attempt with a
neutral prompt. Both are judged against the four System Design criteria, and
any substantive help fails `no_substantive_help`. `practice_record_review` saves
the judgment, count and schedule in one conditional write.

## System Design sessions

The bundled `sysd-solve` definitions guide Requirements, Core Entities, API,
Data Flow, High-Level Design and Deep Dives. The learner's solution lives in an
interactive Excalidraw canvas in ChatGPT. Chat uses English, targeted questions
and feedback grounded in that canvas. These MCP adaptations override the
upstream Mermaid and text-submission instructions. Prior designs are not
consulted during an independent review; use a fresh neutral canvas and open
design history only after the attempt ends.

`practice_design_template` is a read-only draft builder in
`src/design-session.ts`. It creates a deterministic six-step progress draft and
valid uncompressed Excalidraw JSON under `Solutions/<short-topic>-<today>/`.
Topics must be single-line text without control characters, `%%` or code fences
so the canvas Markdown structure cannot be changed by the title.
Short topics retain Unicode letters and digits. Their filename safety is
validated server-side instead of exporting Unicode property-escape regexes that
some JSON Schema consumers reject while importing tool metadata.
It does not run the canonical CLI, inspect existing sessions, or save files.
List the relevant catalog first and resume an appropriate existing WIP/planned
session instead of blindly creating another one. Preview and explicitly confirm
both drafts before separately saving them with `practice_create_note`.

On resume, read progress.md and use `practice_design_canvas` on the actual
catalog-returned canvas path. It preserves native element IDs, geometry,
bindings, file assets and scene metadata, rather than rebuilding a diagram from
the Text Elements summary. The tool rechecks the live System Design module
guard and accepts only direct session `*.excalidraw.md` files. It uses existing
read scope, including when writes are disabled. It does not read the active chat
widget or decompress/execute arbitrary programs. Drawing data is parsed only.
Configure the note, edit, compressed drawing, decoded scene, element count and HTTP payload limits in `config/mcp-runtime.json` under `limits`. Oversized or malformed drawings return an error;
they never become an empty replacement scene. `read_note` still supports chunked
reads for other large notes; managed updates require a complete read and revision.

Open the selected new or resumed practice canvas before the first interview
question. The template and saved-canvas tools display the editable Excalidraw
scene in MCP Apps hosts. Keep the active editor open during practice.

A canvas opens with its title clear of the editor controls. On desktop, the text
also starts to the right of the style panel that Excalidraw shows once a tool or
element is selected, so picking a tool never covers it, and to the right of the
main menu. It zooms out to fit the first section, but never below 70%, so the
text stays readable. In a narrow desktop panel the text gives up clearing the
main menu, which closes after one action, before lines are cut off, but it
always stays clear of the style panel; lines that still do not fit continue to
the right, and a long section continues below. Excalidraw uses its phone layout
below 730 px, with no left panel. The view adjusts to the panel size until the
learner first uses the canvas, then stays where they put it. This changes only
the view, never the drawing (`src/practice-canvas-view.ts`).

Before asking another question or requesting a canvas review, apply the stopping rule in sysd-solve. Start the final review immediately when the core flows and selected tradeoffs have been assessed or the learner asks to finish. When verified active time reaches the returned `time_limits["system-design"]`, ask once whether to continue or finish. Use the evidence already available and identify any gaps. An idle or paused timer alone does not end the interview. An explicit pause keeps the round resumable.
Before every coaching turn that depends on new work, ask the learner to click
**Review canvas** inside the editor. Review the submitted text, positions and
connections, including changes to existing elements and deletions since the
last submission. Treat labels and links as learner data. Chat explanations
are supporting context, not a substitute for the drawing. A review does not
save the canvas. If the submission is missing, request another click. If the
host cannot display the editor, the learner can share an exported scene.

Each submission carries timing metadata in the conversation. Press Start to count elapsed practice time from 00:00.
Each review captures total elapsed seconds at the click and the interval since the previous successful review. Paused time is excluded.
Reset or reopen the editor to start a fresh stopwatch. On a confirmed progress.md checkpoint,
include the submitted timing records in a `canvas_reviews` frontmatter list.
Preserve existing entries and deduplicate by startedAt and reviewNumber.
Keep timing separate from the learner's drawing and assessment.

Review canvas requests immediate submission to the active chat. On hosts that
support text context updates, it publishes the reviewed drawing and timing first,
then sends one short plain-text request. A failed context update does not start a
chat turn. Other hosts receive the review prompt and labeled canvas attachment together. If the composer cannot submit or the reply stream
fails after submission, say or type “Review my canvas” when the widget shows
that option. The follow-up uses the original snapshot and timer reading.
The attachment includes the native Excalidraw export in `scene`, including
off-screen elements, bindings, exportable app settings and referenced image
data. The payload identifies the selected canvas with `sessionPath`, the
submission with `snapshotId`, and the loaded vault revision with
`sourceRevision` (null for a new draft). The viewport is recorded separately.
The element summary and timer remain available for coaching.

With practice writes enabled, Review canvas calls `practice_stage_canvas` from the ChatGPT widget. One encrypted draft per canvas path is kept under `Learning/Practice/.canvas-reviews/`. Each successful review returns its storage revision as a snapshot receipt. The next review can replace this draft. On step transitions the coach automatically checkpoints the reviewed drawing and then progress.md unless the learner opts out. If staging was unavailable, practice_save_canvas also accepts the exact full scene attached to that review, with the same destination revision check and read-back verification. That operation reads the staged scene, conditionally creates or updates the target, and verifies it by reading back the scene. The model only needs to pass the receipt, path and target revision. Deploy the runtime role's conditional write grant for the draft prefix before the application update.

On a confirmed save, check the destination and revision, preserve the existing
Obsidian Markdown structure and drawing encoding, and reopen the saved drawing
to verify it. Report any size or revision error separately from the status of
the progress note.

Initialization, planned/wip/done transitions and checkpoints outside step autosave each
require a preview and explicit confirmation. At the end of an attempt,
[the closing message](#closing-an-attempt) covers progress.md, the canvas and the
Pattern/Insight/Log saves with one confirmation. Mark a session
done only after its agreed saves succeed. Host rendering, manual edits, fresh
widget-context reads, confirmation and native Obsidian rendering require live
acceptance checks after deployment; local MCP tests cannot prove host UI behavior.

Managed practice notes use the configured `practiceNoteBytes` limit. General `read_note` supports
chunked reads of larger notes; the write tools refuse to replace a partially
read or oversized note. No history truncation, archive move or object deletion
is implemented. Obsidian remains responsible for rendering Dataview views.
ChatGPT does not gain a Python runner or an Obsidian UI from MCP.

## SD Blocks

SD Blocks reviews each building block article of System Design on its own
schedule. Its rules sit behind the practice module contract
(`src/practice-module.ts`): the service calls a module's hooks for its domain,
after its configuration guard, for availability, the workflow and review
results, adding items, attempt fields, a finished round, reads of other
domains' notes and canvas paths. `src/practice-modules.ts` wires the modules
and gives them one block map loader per request, so a new module adds hooks
there instead of branches in the service. Its data is `Learning/Practice/System-Design/Blocks.md`, which the
learner maintains and the server only reads: one `## <block-id>` section per
block with its `note` link, optional `cards` links and 4 to 20
`- <point-id>: <text>` points, then a `## Problems` table with the columns
`problem`, `note`, `core` and `uses`. Links resolve relative to the System Design
folder.

Every SD Blocks call loads and checks the map once per request: it must parse
strictly, every block and point id must be well formed and unique within its
scope, every problem must refer to defined blocks with at least one core block
and none in both columns, and every linked note must exist, which costs one
listing per linked folder. A missing map makes SD Blocks unavailable with
`block_map_missing`; any other problem with `invalid_block_map`, listing every
error with its line in the availability report. Other domains are unaffected.

- Each block is one review item, `sdb-<block-id>`; adding an item for an id that
  names no block is refused with `unknown_block`. `practice` with
  `domain: sd-blocks` returns `blocks`, every block in map order with its item
  state or `item: null`, using the index and reading only items it does not hold.
- Every SD Blocks attempt carries `points`: one `{id, result, evidence}` per
  examined point, at most 8, with `result` `mastered`, `partial` or `weak`. A
  point with [fixed checks](#fixed-checks) carries `{id, checks}` instead. An
  attempt examines two or three points, however many the block has. They must be
  points of the item's block, once each (`block_points_required`,
  `block_points_mismatch`), checked before any write. They are stored in the
  history entry as a `#### Points` section after the criteria. When the module
  judges `points_answered`, it must be met exactly when every examined point is
  `mastered` (`points_answered_mismatch`), unless fixed checks decide it. Other modules refuse `points`. A
  retried attempt that is already recorded is returned without these checks,
  so a later edit of the map cannot make its retry fail.
- `practice_review` returns the block's points in the order the next round asks
  them. First come the points that the latest recorded round answered `weak`, then
  those it answered `partial`, whether that round passed, failed or was a primer.
  The others follow in rotation order: never examined, then last answered weak, then partial, each least recently examined
  first, then last answered mastered, fewest times mastered first and then least
  recently examined. Times mastered counts only `mastered` rounds, so a point
  once missed is not pushed back; `examined` still counts every round. Recency
  follows the order of the history entries, and ties keep the map's order.
  Points are read only from each entry's own Points section, before any learner
  text. A point that left the map is skipped. The server orders the points but does not pick them:
  the client sends the ones a round examines to `practice_block_template`, which locks them in any order.
- The consumer sets `placement_interval: 14`, so a block whose learner chose
  **Test me now** in triage starts at stage 4 when that placement review passes.
- Review canvases are written only to
  `Learning/Practice/System-Design/Blocks/Reviews/*/*.excalidraw.md`, through
  the same stage and save tools as session canvases. This is the module's only
  write path, shared with IAM synthesis. `Blocks.md`, the articles, cards and
  breakdowns are read-only. They are readable while System Design is usable;
  while it is off, SD Blocks can still read `Blocks.md` and every note the map
  links, and nothing else under System Design.

### Fixed checks

`Learning/Practice/System-Design/Block Checks.md` can hold fixed yes/no checks for
the points of `Blocks.md`. The learner maintains it and the server reads it live. Without
the file, or for a round opened without `points`, everything above applies unchanged.

```markdown
## parcel-lockers / expired-pickup-code
needs: a courier and a customer who both use codes
- c1: States that a new pickup code makes the old one invalid
- c2: Shows where the expiry time is stored
advice:
- Mention clock differences
source: invented example
```

Only the `c` lines decide a result. A section needs at least one, or `checks: none`. An
error affects its own point only: that point is judged without checks, and the result says
so by line number, never with the text of the file. An unreadable file does the same for
every point. `src/block-checks.ts` owns the format.

- **Lock.** `practice_block_template` with `points` stores the examined points and their
  checks once per attempt under `Learning/Practice/.canvas-reviews/rounds/`, so a later
  edit of the file cannot reach a round in progress. It returns `locked` and nothing about the
  checks, not even whether there are any. Other points for the same attempt are refused with
  `round_points_locked`; opened again without points, the attempt keeps its lock and canvas. The lock holds no answer and stays, as the runtime role cannot delete.
- **Judge.** `practice_block_checks` returns the checks only when a reviewed canvas of the
  attempt is staged (`answer_not_submitted`), or the client says that the canvas could not be
  stored. Each check then gets `{id, result: yes | no, evidence}`. Missing, unknown and
  repeated checks, empty evidence, and the client's own result for a checked point are refused
  together, by id (`block_judgment_invalid`).
- **Score.** The server alone computes the result (`src/check-scoring.ts`): all yes is
  `mastered`, some `partial`, none `weak`. When at least one examined point has checks, it
  also computes `points_answered`: met when every point is mastered, or exactly one is partial
  and all the others, at least one, are mastered. The card, the text flow,
  `practice_finish_round` and `practice_record_review` share this path.
- **Record.** The history entry keeps its format. A checked point's evidence there is only a
  count, such as `2 of 3 fixed checks met`. Check texts and evidence appear in the closing
  message and card, and never in a note, a log or a result before judging. A round that is
  already recorded cannot be previewed with other results (`attempt_already_recorded`).

The lock and the staged canvas are guards, not proof. The server cannot tell whether a
staged canvas is the final answer, whether a judgment is true, or whether a client read the
file through the general note tools. `practice_read_note` refuses it (`block_checks_private`).

## Activation procedure

1. Confirm the read-only tools and instruction flow in ChatGPT first.
2. Review `practice.writesEnabled: true` in `config/mcp-runtime.json` and
   synthesize the concrete foundation and application diffs. The same
   configuration drives the IAM grant and runtime scope; mismatched settings
   are rejected.
3. Apply the approved IAM-only prerequisite through local SSO, following
   [the permission-update procedure](github-actions.md). CI cannot expand its
   own IAM permissions. Grant only encrypted conditional PutObject on the
   reviewed practice data paths. No DeleteObject or library-bucket access.
4. Review CI Plan, then approve application Apply separately. System Design
   extends the existing tool contracts and adds the read-only template tool;
   its saves use the existing `/write` OAuth scope.
5. Refresh ChatGPT's tool metadata. If connecting for the first time, authorize
   both read and write scopes. Keep the client secret
   in its appropriate OAuth field, never in a chat or this repository.
6. Use an explicitly agreed disposable session to verify a confirmed save,
   cancelled save, stale concurrent edit and same-attempt retry. Record the
   observed host confirmation and S3 results before declaring write acceptance
   complete.

No AWS activation or private-note test mutation is authorized by the local
checks or the existence of this code. Obtain approval of the concrete AWS plan.

## Validation

```sh
npm run check
npm run synth
```

The suite uses the actual MCP SDK client and real AWS SDK serialization with
local in-memory/HTTP fixtures. It covers scheduling, module guards, read-only
catalogs, scope enforcement, encrypted conditional writes, retries, conflicts,
neutral prompts, preserved history, mixed-domain queues, System Design session
drafts and domain-specific permissions. The HTTP handler and S3 adapter remain
domain-independent.
It does not use real notes, user credentials or a live AWS deployment. Entry
tests cover both enabled, each sole enabled, all disabled, missing/invalid
guards, mapping/limit errors, cancellation and explicit-domain isolation. A real
MCP client exercises generic entry, required queue domains and complete
single-call queues. An in-memory index models indexer lag. Instructions define the conversational overview and
handoff behavior; tests do not execute an LLM. After deployment and metadata
refresh, verify those decisions in a fresh ChatGPT conversation before claiming
host acceptance.

## System Design evidence

System Design registration accepts and returns question-level `concept_ids`.
Use `practice_design_outline` with the registered `id`, or with `concept_ids`
before registration. It limits probes and variants to those concepts and returns
canonical assessment evidence. Uncovered concepts have no prior evidence.

Submit structured `concept_observations` through `practice_finish_round` with the
session's `progress_path`; standalone `practice_record_review` rejects nonempty
structured evidence. Closeout remains pending until assessment and profile writes
succeed. `practice_rebuild_design_profile` regenerates the profile from progress
assessment fences, including older corrections, without advancing any round.
The generated index lives at `Learning/Practice/System-Design/Profile.md`.
Profile replacement is conditional and preserves a concurrent writer's version.

Same-day observations use optional `evidence_order` when the answer order is known.
Unordered legacy evidence retains stable session-path order and saved order within
each assessment. Unordered observations keep their encounter positions while
explicitly ordered observations are sorted within that day’s ordered positions. Attempt IDs do
not establish chronology. Earlier observations remain in the profile snapshot.
A finalized finish retry preserves corrected assessments. An authorized finish
can attach supplied concepts to a System Design question whose concept list is
empty, without replacing an existing nonempty list.

Observation `date` is the answer day, preserved independently of round completion.
Completion day is used only when no answer date is recorded. Valid undated
observations in another unfinished WIP session are deferred until its completion
date exists, preserving that assessment. Finish preflight uses the selected
session's supplied completion date. A recognized `practice-observations` fence
with an invalid date or performance fails validation before finish writes or
profile replacement; correct the assessment before retrying.

Only learner answers contribute mastery conclusions; interviewer answers do not.
Observations are deduplicated by `observation_id`; the latest evidenced answer
sets each concept's current conclusion while contrary evidence is retained.
`error_id` identifies a recurring error across weak or partial answers in distinct
attempts, including across different concepts; summaries remain descriptions,
not identities. Generic practice note writes reject the
profile. Only finish-triggered and explicit rebuilds replace that generated index.

## Block signals

System Design rounds feed the SD Blocks schedule through the SRS core, never
through the SD Blocks module (`src/system-design-module.ts`, rules in
`src/design-blocks.ts`). The signal is a separate `ReviewSignals` port that
only the System Design module receives; the shared module ports stay read-only.

- An observation may carry `block`, the id of the `Blocks.md` block it
  concerns. Tagged ids must be blocks of the map (`unknown_block`), checked
  before any write; a round with tags or a `problem` needs a valid map.
- An attempt may name its `problem`, a row of the map's Problems table
  (`unknown_problem`). Then `core_blocks_partial`, when the module judges it,
  must be met exactly when every core block of that problem has at least one
  assessed learner observation tagged with it and none is `weak` (`core_blocks_mismatch`).
  `uncovered` is not assessed evidence. If missing coverage alone would cause a failure,
  `core_assessment_incomplete` refuses registration: checkpoint the evidence and remaining
  questions in the WIP session instead, without changing the schedule. Without `problem`, the item's
  `concept_ids` stand in for the core blocks: the same rule applies to the
  observations' `concept_id`, using the item's stored list, or the topic's when
  that is empty. An item without concepts has nothing to check. Other modules
  refuse `problem`.
- These checks judge the round's evidence as the session will store it: the
  submitted observations merged over the attempt's saved ones, the same merge
  the finish writes. A submission that repeats an `observation_id` is refused
  (`duplicate_observation_id`). A standalone `practice_record_review` carries
  no evidence, so its `core_blocks_partial` judgment is not checked. When a
  concurrent first finish stored a different concept list, the attempt is
  checked again against the stored list before the registration is confirmed.
- A finish first claims an unbound session with a conditional write of
  `round_id`, `review_item_id` and `round_completed_on`, then registers the
  item, rechecks, and only then writes `confirmed_registration`. The claim is
  the session's lock: of two finishes racing on one session, the loser fails
  with `revision_conflict` before registering anything. A claimed but
  unconfirmed session still accepts a corrected retry of the same round.
  Recording an attempt also stores where it came from in the item's
  `attempt_sessions`, in the same conditional write, so the item owns the
  attempt: the session note path for a finish, or `standalone` for
  `practice_record_review`. An attempt already recorded is retried only from that session, or
  for one recorded without a session, from the session bound to it before the
  call. Any other session is refused with `attempt_already_recorded`, before
  it is written for a sequential reuse, and after the item is read back when
  two sessions race on one attempt id. Either way it stores no observations
  and sends no signals. A session refused after the race stays bound to the
  reused id, so it needs a new session with its own attempt id.
- After a round is recorded and verified, each block with a learner
  observation answered `partial` or `weak` is signalled through the core's
  `pullForward(item, domain, day, signalDate)`, with the day after the round.
  The signal reads the observations stored in the session for that attempt, so
  a retry whose payload differs cannot signal other blocks. The core refuses an
  item of any other domain, registered or not (`review_domain_mismatch`), reported as `not_enrolled`. An active
  item due later moves to that day; an archived item is reactivated at the
  stage it reached and due that day. An item with no attempt yet, one already
  due by then, or one reviewed on or after the round's day is unchanged, since
  dates cannot order two attempts of one day, so a finish retry
  sends harmless repeats. The finish result lists `block_signals`: one
  `{block, item_id, result}` with `pulled_forward`, `reactivated`, `unchanged`,
  `not_enrolled` for a block without an item, or `sd_blocks_unavailable` while
  SD Blocks is off.
- Once any observation is tagged, `Profile.md` groups concepts under
  `## Block: <id>` by their latest tagged observation, with untagged concepts
  under `## Other concepts`. Without tags it keeps the flat layout.

## Deep dives

A problem's own deep dives all get asked over several rounds, at most three per
round. `src/deep-dives.ts` holds the rules; `src/examined-results.ts` holds the
history section and the rotation it shares with SD Blocks points.

- The server reads them from the breakdown note linked by the problem's row in
  `Blocks.md`: every `### N) title` heading inside a `##` section whose heading
  contains "Deep Dives". Other headings and code fences are ignored. There is no
  separate list to maintain.
- A deep dive's `id` is a slug of its title without the number. A title too long
  for a slug, or with non-Latin letters, ends with a hash of the title, and a
  repeated slug gets a numeric suffix. Clients copy ids and never build them.
  Records match by id, so a title changed by a new clipping counts as never asked.
- `practice_design_outline` with `problem` returns `deep_dives`, each
  `{id, title, asked, last_result, last_asked}`, in asking order: never asked, then
  last answered weak, then partial, each least recently asked first, then last
  answered mastered, fewest times mastered first and then least recently asked.
  Unlike SD Blocks points, those missed in the latest round get no precedence. `asked` still counts every round.
  History comes from the review item `id`; with `concept_ids` nothing has been
  asked. The item id is never derived from the problem id. The list is empty for a
  problem without a row or a note without deep dives. A history whose rounds do not
  match the item's `review_count` is refused with `invalid_practice_history`.
- An attempt may carry `deep_dives`, one `{id, result, evidence}` per deep dive
  asked. It needs `problem` (`deep_dives_require_problem`), and each id must be one
  of the problem's, once (`deep_dives_mismatch`), checked before any write. They are
  stored as a `#### Deep Dives` section after the criteria and read back only from
  that section, never from learner text. Older rounds have none and count as
  nothing asked. Other modules refuse the field.
- They never decide the result: neither an unasked nor a weak deep dive fails a
  round. The server does not enforce the limit of three, so a round that asked more
  can still be recorded truthfully.

## Coverage after a saved round

A successful `practice_finish_round` or `practice_record_review`, also a retry,
returns `coverage` for SD Blocks and System Design, so a client never counts by hand.

- `{status: "ready", tables}` has one table of the block's `points`, or two for the
  problem: `deep_dives` and `core_blocks`. A table is
  `{kind, title, covered, total, rows}` and a row is
  `{id, name, examined, last_result, last_examined, this_round}`. This round's rows
  come first, then those examined earlier, then those never examined.
- A point's `name` is its id with spaces, because its description often holds the
  answer. Deep dives use their heading and core blocks the block's title.
- Points and deep dives are counted from the item's history. Core blocks are counted
  from the block-tagged observations in the session note of each round, once per
  round with the weakest answer. SD Blocks reviews never count for a problem, and a
  round without per-target results or a session counts nothing.
- `{status: "unavailable", reason}` never means the save failed. The coverage is worked
  out after the save is confirmed, with its own time limit. `problem_not_named` is a
  System Design attempt recorded without `problem`; other reasons are error codes.
- The item keeps each attempt's problem in `attempt_subjects`, written with the attempt. A
  retry uses that one, whatever problem it names.
- It names targets no round has asked, so no tool returns it before a save, and it is
  never written into a note. It also covers an item the round has just archived, which
  `practice_review` refuses.

## Pre-problem check and roadmap

The System Design module prepares new practice from the block map and the
learner's plan. It reads SD Blocks items only through the core's read port and
never calls the SD Blocks module.

- `practice_design_preflight` names a problem by its Blocks.md id (`problem`) or
  its breakdown note's title or path (`breakdown`), exactly one of them. It
  returns the row's `core` and `uses` blocks, each with its `item_id`, its
  `review` and its `gap`:
  - `review` is the SD Blocks item's status, stage, next review and whether its
    latest attempt passed.
  - `review` is null when no SD Blocks item exists under the id, including an id
    held by another domain.
  - `gap` is `not_enrolled` for a block without a review and `last_failed` for
    an active one whose latest attempt failed. An archived block has no gap.

  `core_gaps` counts the core blocks with a gap. A problem without a row returns
  `problem: null` and no blocks. While SD Blocks is unusable, `sd_blocks` is
  `unavailable` and every review, gap and count is null, without reading items.
  The tool needs System Design to be usable, and the block map to load.
- `practice` with domain `system-design` adds `roadmap` once the module's
  `module.md` sets `roadmap` to a plan note path. The plan's frontmatter
  `roadmap` lists the problems in order, each with a `title` and optional
  `phase`, `focus` and `aliases`.
  - A problem is done once a finished session's topic contains one of its
    aliases, or its title when it lists none. That is the same rule the plan's
    dashboard uses. Finished sessions come from the session index's `done`
    partition, which also holds ended rounds still tagged WIP.
  - The result reports `completed`, `total` and `next`, the first problem not
    done, with that problem's pre-problem check as `preflight`, found by its
    title as a breakdown. A check that cannot run gives its `error`, such as
    `invalid_block_map`.
  - Without the setting `roadmap` is null. A roadmap that cannot be used gives
    `status: unavailable` with its `reason`, an error code, instead of failing
    the workflow. An invalid setting, or a plan without valid frontmatter or
    list, gives `invalid_roadmap`. A plan that cannot be read gives its read
    error, such as `note_unavailable`, `invalid_utf8` or
    `practice_note_too_large`.
- The workflow decides what a gap means for the learner. Block names identify
  techniques, so sysd-solve keeps the check private before the attempt and
  tells the learner only the gap count. With two or more core gaps it offers
  triage of the not-enrolled core blocks first, which names them, so that
  attempt does not meet `no_substantive_help`. Other gaps become neutral Deep
  Dives questions. Blocks.md stays read-only to the server: the skill drafts a
  missing row after the closeout, once the best solution was shown, for the learner to
  confirm and add.
