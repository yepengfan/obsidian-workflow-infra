# MCP practice adapter

The MCP entry rules override the canonical practice skill's module menu and
new-problem handoff. Generic requests use the
combined overview; explicit domain requests stay scoped. Preserve generic-entry
intent, the current review/handoff phase and any pending new-practice topic
across calls to practice. A handoff availability check does not restart entry.

**Closing message** in `Learning/Practice/Review/AGENTS.md` owns how an attempt ends:
the one message, its card or text flow, what is saved and what is reported afterwards.
**Closeout card** and **What the learner must read** in the same file own the card and what
has to be a turn's final reply. These MCP texts only add what the tools need.
Until that message, never mention the fixed checks of an SD Blocks round in chat, nor that
they exist. A message that disputes a check authorizes no write.

Use `practice_instruction` for listed workflow definitions and `read_note` /
`list_notes` for private S3 notes. The canonical definitions already call the
practice tools by name. Always supply the domain to queue and add calls.
Include the selected session's progress_path when finishing a System Design round. At practice entry offer Finish registration for pending_finalizations, separately from resuming open rounds. Check the saved item and progress for prior registration, reuse the original attempt ID and completion date, and retry any saved confirmed_registration before asking for input again. If its save was never confirmed, show its closing message again.
Each `practice_reviews` call returns one domain's complete queue, already
ordered; there are no pages or cursors. A newly added review can take a few
seconds to appear.

When the learner selects among known options, such as a domain, a problem, more items or
a session to resume, and the question and its choices hold everything they need, use the
session's native choice tool with the actual choices and wait for the selection. Do not
substitute a Markdown A/B/C list for an available choice tool or describe plain text as
clickable. When the learner must first read a result, feedback, a preview or other text,
make that text the final reply, ask for a short text reply and call no tool after it.
End a round as **Closing message** says, by default with the closeout card. In the text flow,
saving, retrying a save and continuing after a save report take a text reply. The
closing message defines its own replies; elsewhere choose labels and layout to fit the conversation. If options exceed the client's limit, offer a short relevant set
and a native way to see the rest. If native selection is unavailable, accept a short
text reply to one concise question; do not invent action links or build a widget. Keep genuinely open-ended
content, such as submitted code or the words of a reflection, free-form. A selection authorizes only the
named action, not an unrelated save.

A primer question, asked after the point has been taught and demonstrated, is an exception
to the native choice rule and to the bans on action links and widgets: the question and
its labelled choices always stay at the top of the visual, below its heading line and
above the definitions and the drawing. When the client lets the visual send a message to
the chat, its choices send the answer; do not open the native tool as well. Otherwise
collect only the letter, right after the visual, with the native choice tool when there is
one, or as a short text reply.

Use neutral prompts until the independent attempt ends, also in the questions after the
submission. In a primer this starts at the drawing check; before it, explain and
demonstrate each point in full. A primer stopped before its drawing check is not an ended round: send no closing message and offer no save.
Keep learner reflections verbatim. Offer a reflection only through the closing message, as
its `reflection` reply or the card's button, or a neutral System Design coverage checkpoint.
Without one, omit `reflection` from the attempt; never invent a takeaway or save "skip" as learner text.

Apart from step autosave, every call that writes a note, a canvas or a review record needs
the learner's explicit confirmation; a submission is not consent.
`practice_closeout_preview`, `practice_block_template` and `practice_stage_canvas` change no
note and need none.

- **Closeout.** The closing message is the preview, and one save reply, or one click on the
  card's save button, confirms every write named in **To save**: the review record, the canvas, and each
  `practice_create_note` and `practice_update_note` call. Prepare those writes before
  sending it, and send no other preview or confirmation for them. In the text flow, after a
  revision conflict, reread the note and retry the same confirmed edit; send the updated
  closing message only when what will be written has changed.
- **Outside a closeout.** Preview and confirm each write, including initial session files,
  status transitions, retiring a checkpoint and a neutral coverage checkpoint.
  The preview is the turn's final reply, and the confirmation is a text reply.
- **Step autosave.** System Design step-transition autosave is enabled for the active
  round's canvas and progress note unless the learner opts out. This narrow exception
  covers both checkpoint writes.

Use `practice_create_note` / `practice_update_note` for approved practice notes. Do not
toggle modules through note writes.

This MCP server does not execute code. Check the host session's tools separately.
For an algorithm submission, before grading or sending the closing message, use an available
sandboxed host runner for the submitted language to run the final code unchanged
against all public examples and relevant edge cases. Compare with a small brute-force
reference when practical. Record what actually ran, including failures. If execution
is unavailable, label the review inspection only; do not report that tests passed.
For a problem with an online judge, local checks are not an Accepted verdict: only the
learner's report for this exact submission is.

**Close the attempt** in algo-solve owns when to call `practice_confirm_verdict` and which
heading a missing verdict gets. The call belongs to the text flow; the card takes `verdict`
instead. It is read-only and comes before the closing message:

- Pass the item ID, current attempt UUID, brief summary and, as `preview`, the full proposed
  record. Do not show that record in chat unless the learner asks; they confirm it through
  the closing message.
- Set `accepted_reported` only for a learner-reported Accepted on this exact submission,
  never from local tests. When it is false, the record is conditional on Accepted, and only
  a reply that gives both the Accepted verdict and the save, such as
  `accepted, save`, authorizes the write. "Yes, save" alone leaves the verdict missing: ask
  for it. That reply completes the confirmation; do not call the tool again for it.
- A save reply confirms the latest `preview_id` for the current item and attempt UUID.
  After any change to the record, call the tool again and send the updated closing message.
- Reuse the submitted time, verdict and reflection; do not ask for them again.

Silence or an ambiguous reply is not consent. Apart from the closeout card, do not build a
widget or invent an action link for the replies. Do not claim anything is saved before the tool result verifies it.

If writes are disabled, coach and draft in chat and explicitly report that nothing
was saved. Do not claim a timer or code execution occurred unless an actual host
tool performed it. Domain workflows own coaching and assessment.
