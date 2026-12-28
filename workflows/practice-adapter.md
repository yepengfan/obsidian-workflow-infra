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

Whenever practice asks the learner to select among known options, check the tools
available in this session. If a native tool can ask a multiple-choice question or
collect a selection, invoke it with the actual choices and wait for the learner's
selection. Do not substitute a Markdown A/B/C list for an available choice tool
or describe plain text as clickable. This applies throughout the
session, not just at save time: choosing a domain or problem, showing more items,
resuming a session, retrying, continuing or stopping. Choose labels and layout to fit
the conversation. If options exceed the client's limit, offer a short relevant set
and a native way to see the rest. If native selection is unavailable, accept a short
text reply to one concise question; do not invent action links or build a widget. Keep genuinely open-ended
content, such as submitted code or the words of a reflection, free-form. A selection authorizes only the
named action, not an unrelated save.

A primer question, asked after the point has been taught and demonstrated, is an exception
to the native choice rule and to the bans on action links and widgets: the question and
its labelled choices always stay in the visual, beside the drawing. When the client lets
the visual send a message to the chat, its choices send the answer; do not open the native
tool as well. Otherwise collect only the letter, right after the visual, with the native
choice tool when there is one, or as a short text reply.

Use neutral prompts until the independent submission ends. In a primer this starts at the
drawing check; before it, explain and demonstrate each point in full. Keep learner
reflections verbatim. For every ended practice round in every domain, invite an optional
reflection. A primer stopped before its drawing check is not an ended round: ask for no
reflection and offer no save. Whether to reflect is a choice; only the reflection itself is free-form.
If the learner already supplied or explicitly skipped it this round, do not ask again.
Otherwise invoke the session's native choice tool with **Skip reflection** and
**Add a reflection**. Do not end the debrief with only a prose question when that tool
is available. Skip goes straight to the full save preview, not to a write. Accept the
learner's own text directly if the picker allows it; otherwise invite free text after
Add a reflection. Without a native tool, accept a reflection or “skip” in chat. A skip satisfies the reflection step in all domain workflows:
omit `reflection` from the attempt, never invent a takeaway or save “skip” as learner text.
Continue to the normal preview; skipping neither affects grading nor authorizes a save. Preview and obtain explicit save confirmation before every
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
on Accepted and ask in the same reply whether the judge accepted this exact submission.
When `accepted_reported` is false, require both an explicit Accepted verdict and consent
to save this preview. “Yes, save” alone confirms only the save, not the verdict; ask for
the missing result. A non-accepted or unknown verdict does not authorize the conditional
write. When Accepted was already reported, ask only for save confirmation.
Present the proposed record once. Prefer a native one-click confirmation, choosing the
wording and interaction that fit the conversation and client. If Accepted has not been
reported, make the action explicitly report Accepted for this submission and authorize
saving this preview in the same click. If already reported, the action confirms only
the save. If the client offers no native action, accept a short chat response instead.
Do not build a widget, invent an action link, or treat silence as consent.
A preview is not consent. Save only after explicit confirmation for the current item,
attempt UUID and `preview_id`. If the proposal changes or a reply is ambiguous, show
the current preview and ask again. Do not claim anything is saved before verification.
After a verified save,
report the returned next review date and continue with the next due item, if any.
If saving fails, stay on this attempt and report the failure.

If writes are disabled, coach and draft in chat and explicitly report that nothing
was saved. Do not claim a timer or code execution occurred unless an actual host
tool performed it. Domain workflows own coaching and assessment.
