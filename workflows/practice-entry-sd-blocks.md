## MCP adaptations for SD Blocks

These rules replace local file steps in the upstream SD Blocks skill.

- `practice` returns `blocks`: every block of `Blocks.md` in map order with
  its `item_id` and item state, or `item: null` before its first recorded
  attempt. A null list means discovery failed: say so and offer retry instead
  of treating every block as unreviewed.
- Read a block's article with `practice_read_note`, or with `read_note` chunks
  when it exceeds the practice note limit. `Blocks.md`, the articles, pattern
  cards and breakdowns are read-only.
- `practice_review` on an SD Blocks item returns `block.points` already in the
  **Asking order** of `Learning/Practice/Review/AGENTS.md`. Take the scenario's
  points from the top and do not reorder them by `examined`, which counts every
  round, not only mastered ones. Never show the
  learner the chosen points before the attempt ends.
- Teaching visuals shown in chat during a primer, including animations with play, pause,
  replay and a design switch, are allowed and expected; the “build a widget” ban does
  not cover them. Never show them in a placement, review or drawing check. The best
  solution in a closing message is Markdown text; draw it as a visual only if the learner
  asks in a later turn.
- When a primer or other feedback leads into a drawing check, finish the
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
  requirements first introduced in the closing message. Do not reopen points already answered.
- When the attempt ends, follow **Judge the attempt** and **Close and save** in the
  sd-blocks skill. If ANY selected point is still **Not assessed**, that is a
  `⏸ NOT GRADED` closeout, even if every assessed point was mastered: do not call
  `practice_finish_round` or change the schedule.
- The canvas is available for saving when you hold its snapshot receipt or the exact
  complete reviewed scene. The card needs the receipt; with only the scene, use the text
  flow. A screenshot or your own reconstruction is neither: use the
  **Canvas unavailable** case, skip `practice_save_canvas`, and never pass a
  reconstruction off as the original.
- In the text flow, after a save reply, save the canvas first with `practice_save_canvas` at the template's
  path, `revision: null`, using the receipt, or the scene when staging failed. Then call
  `practice_finish_round` once, with `points` and, for a placement, `placement: true`. If
  the canvas save fails, do not record the round: report it as **What is saved** in
  `Learning/Practice/Review/AGENTS.md` describes. If a `retry` cannot save it either, treat
  the canvas as unavailable and send the updated closing message. Retry only the missing
  write, retaining the original attempt UUID and date.
