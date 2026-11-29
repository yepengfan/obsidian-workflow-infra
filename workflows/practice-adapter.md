# MCP practice adapter

The MCP entry rules override the canonical practice skill's module menu and
new-problem handoff. Generic requests use the
combined overview; explicit domain requests stay scoped. Preserve generic-entry
intent, the current review/handoff phase and any pending new-practice topic
across calls to practice. A handoff availability check does not restart entry.

Use `practice_instruction` for listed workflow definitions and `read_note` /
`list_notes` for private S3 notes. The canonical definitions already call the
practice tools by name. Always supply the domain to queue and add calls.
Include the selected session's progress_path when finishing a System Design round. At practice entry offer Finish registration for pending_finalizations, separately from resuming open rounds. Check the saved item and progress for prior registration, reuse the original attempt ID and completion date, and retry any saved confirmed_registration before asking for input again.
Each `practice_reviews` call returns one domain's complete queue, already
ordered; there are no pages or cursors. A newly added review can take a few
seconds to appear.

Use neutral prompts until the independent submission ends. Keep learner
reflections verbatim. Preview and obtain explicit save confirmation before every
write call, including initialization, checkpoints and status transitions. A
submission is not consent. System Design step-transition autosave is enabled for the active round's canvas and progress note unless the learner opts out. This narrow exception covers both checkpoint writes. Use `practice_create_note` / `practice_update_note`
for approved practice notes. Do not toggle modules through note writes.

This MCP server does not execute code. Check the host session's tools separately.
For an algorithm submission, before grading or previewing a save, use an available
sandboxed host runner for the submitted language to run the final code unchanged
against all public examples and relevant edge cases. Compare with a small brute-force
reference when practical. Record what actually ran, including failures. If execution
is unavailable, label the review inspection only; do not report that tests passed.
For a problem with an online judge, local checks are not an Accepted verdict:
without a judge result for the final submission, mark `tests_pass` unmet and explain
which evidence is missing. Distinguish a learner-reported verdict from a host run.

For an otherwise ready Algorithm save with an online verdict missing or already
reported Accepted, reuse the submitted time and reflection; do not ask again.
Call `practice_confirm_verdict` with the item ID, current attempt UUID, brief summary
and full proposed record. Set `accepted_reported` only for a learner-reported Accepted
on this exact submission, never from local tests. Otherwise make the preview conditional
on Accepted. A known non-accepted verdict must not be presented as Accepted.
Opening it is not consent. For a button response, require its item ID, attempt UUID
and `preview_id` to match the latest card for the current proposal. If anything changes,
issue a new card; if an old card is clicked, do not save. Only the matching learner response confirming Accepted
and the preview authorizes the normal save; never apply an old card to a new attempt
or a changed preview. Other choices do not authorize a write. If the host cannot
show or send button responses, accept the same choices in chat. After a verified save,
report the returned next review date and continue with the next due item, if any.
If saving fails, stay on this attempt and report the failure.

If writes are disabled, coach and draft in chat and explicitly report that nothing
was saved. Do not claim a timer or code execution occurred unless an actual host
tool performed it. Domain workflows own coaching and assessment.
