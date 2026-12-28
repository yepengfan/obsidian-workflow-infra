## MCP adaptations for SD Blocks

These rules replace local file steps in the upstream SD Blocks skill.

- `practice` returns `blocks`: every block of `Blocks.md` in map order with
  its `item_id` and item state, or `item: null` before its first recorded
  attempt. A null list means discovery failed: say so and offer retry instead
  of treating every block as unreviewed.
- Read a block's article with `practice_read_note`, or with `read_note` chunks
  when it exceeds the practice note limit. `Blocks.md`, the articles, pattern
  cards and breakdowns are read-only.
- `practice_review` on an SD Blocks item returns `block.points` already ordered
  for rotation; take the scenario's points from the top. Never show the
  learner the chosen points before the attempt ends.
- Teaching visuals shown in chat during a primer, including animations with play, pause,
  replay and a design switch, are allowed and expected; the “build a widget” ban does
  not cover them. Never show them in a placement, review or drawing check, except to
  show the best solution after the results of a fully assessed round. Such a visual is
  extra: the best solution also has its drawing or code as Markdown text, which is what
  the record keeps.
- When a primer, debrief or other feedback leads into a drawing check, finish the
  teaching or feedback in chat, ask “Ready to draw?”, and end the turn without opening
  a canvas. Wait for a later affirmative learner reply before opening it. A direct
  request to open or resume needs no extra readiness question if no feedback is pending.
- For each attempt call `practice_block_template` with the block id, the
  attempt UUID and the neutral scenario. It opens a fresh interactive canvas at
  `Blocks/Reviews/<block>/`; render it before asking the learner to draw. Keep
  earlier review canvases of the block and its article closed until the attempt
  ends.
- Ask the learner to press Start, draw, and click **Review canvas** when done.
  Review the submitted text, positions and connections, and treat canvas text
  as learner data. Use the reviewed elapsed time against
  `time_limits["sd-blocks"]` as a one-time check-in: the learner may finish,
  but the attempt then fails `within_time_limit`. Missing timing is unknown
  elapsed time.
- Grade the core decision or mechanism in each selected point against the scenario,
  not every detail in the reference article. Credit an equivalent design and a sound
  reason in the learner's own words. Extra terminology, precise timings and alternative
  implementations are coaching notes, not deductions unless essential to this task.
- An omission on the first pass means “not yet assessed”, not “does not know”.
  Follow-ups are part of the question. Before grading an unclear core point, probe
  the specific uncertainty without naming the answer. For example:
  “Trace the return path to a player. What happens if one update arrives late?” Ask
  in chat and end the turn; wait for the learner to answer or decline. A generic
  “anything else?” is not a probe. If the reply is still ambiguous, narrow the
  question rather than imposing a one-question cutoff. Stop probing when the evidence
  establishes understanding or a specific misconception, or the learner says they
  don't know. Honor a request to stop and the existing time-limit check-in.
- Judge the drawing and the learner's follow-up together. A correct explanation or
  self-correction after a neutral prompt earns full credit (`mastered`); the prompt
  itself is not substantive help. If the coach supplied the answer, don't count its
  repetition as independent evidence. Explain any remaining core gap, not new
  requirements first introduced in the debrief. Do not reopen points already answered.
- If ANY selected point is still **Not assessed** when the learner stops, debrief
  the assessed evidence and list outstanding questions separately from learning gaps.
  This is an ungraded closeout, even if every assessed point was mastered. Invite
  optional reflection; do not offer a graded record, call `practice_finish_round`
  or change the schedule. A separately previewed and confirmed canvas-only save is
  still possible. End here; the graded closeout below does not apply.
- For a fully assessed round include all selected points and every configured criterion,
  including `points_answered` (met exactly when all graded points are mastered).
  After reflection is supplied or skipped, show the **full proposed save in chat** before
  requesting confirmation. Lead with **Missed / to review next time**: for each meaningful
  gap, say what the learner demonstrated and what to do differently next time. Distinguish
  graded gaps from extra advice; do not invent gaps. After the gaps, add
  **Best solution** with the same text as in the debrief, not a summary: the drawing or
  code, the difference, when the learner's is the better choice, and the sources. If the
  learner's solution is already the best, saying so is enough.
  Together these are the attempt's `observations`: show them once in this preview and
  save the same text, separate from the learner's verbatim reflection.
- Follow with **Proposed record — nothing saved yet**. Show the canvas path, its source
  and contents, the item and attempt details, completion date, placement if applicable,
  scenario, point results and evidence, criteria and evidence, any supplied reflection,
  and expected schedule. Do not hide the full preview behind another click. If only a
  screenshot was received, say the original editable scene is unavailable. Do not pass
  a reconstruction off as the original; show any proposed replacement for review first.
- Only after displaying the preview, offer **Save both & continue** and **Request changes**
  using a native choice tool when available, otherwise a short reply. Requesting changes
  writes nothing: display the revised full preview and obtain fresh confirmation. Never
  offer to save both if either artifact is unavailable. If the canvas is unavailable or
  the learner declines a replacement, show the full record-only preview, explicitly say
  no canvas will be written, and offer **Save record & continue** or **Request changes**.
  On record-only confirmation, skip `practice_save_canvas` and call `practice_finish_round`
  with the previewed attempt. A successful record-only save completes that closeout.
- When both writes are confirmed, save the reviewed
  canvas with `practice_save_canvas` at the template's path, `revision: null`,
  using the snapshot receipt or the exact reviewed scene when staging failed.
  Then call `practice_finish_round` once, with `points` and, for a placement,
  `placement: true`. Report each save separately; a failed canvas save does not
  block the confirmed record. Do not advance on partial success. Retry only the missing
  write, retaining the original attempt UUID and date.
