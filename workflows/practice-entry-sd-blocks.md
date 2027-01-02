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
  points from the top, and never skip one that the latest recorded round left `weak` or
  `partial`: these come first. While `practice` returns `redo`, points whose `open` is not
  null, also from an older round, come even before them: never skip those either. Do not
  reorder them by `examined`, which counts every round, not only mastered ones. Never show
  the learner the chosen points before the attempt ends.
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
  attempt UUID, the neutral scenario and `points`, the ids of the chosen points. It opens
  a fresh interactive canvas at `Blocks/Reviews/<block>/`; render it before asking the
  learner to draw. To open the same attempt again, send the same `points`. Keep
  earlier review canvases of the block and its article closed until the attempt
  ends.
- Ask the learner to press Start, draw, and click **Review canvas** when done.
  Review the submitted text, positions and connections, and treat canvas text
  as learner data. Only after that submission call `practice_block_checks`, and follow
  **Fixed checks** in the sd-blocks skill. Below, a point with checks is one for which it
  returned at least one check, and a round with checks has such a point.
- The reviewed elapsed time stops at the **Review canvas** click, so add the follow-up
  questions after it. Count them, and handle missing timing, as `within_time_limit` in
  **Judge the attempt** of the sd-blocks skill says. Use the total against
  `time_limits["sd-blocks"]` as a one-time check-in: the learner may finish, but the
  attempt then fails `within_time_limit`. When `pass_criteria` marks that criterion
  `recorded_only`, judge it all the same, but it never fails the attempt.
- Ask every follow-up in chat and end the turn; wait for the learner to answer or decline.
  Honor a request to stop and the time-limit check-in.
- In a round with checks, **Fixed checks** alone decides what to ask, at most two follow-up
  questions in the whole round, and what counts as a yes for a check. The next rule is only
  for points without checks, and the one after it only for rounds without checks.
- Grade the core decision or mechanism in each such point against the scenario,
  not every detail in the reference article. Credit an equivalent design and a sound
  reason in the learner's own words. Extra terminology, precise timings and alternative
  implementations are coaching notes, not deductions unless essential to this task.
- An omission on the first pass means “not yet assessed”, not “does not know”.
  Follow-ups are part of the question. Before grading an unclear core point, probe
  the specific uncertainty without naming the answer. For example:
  “Trace the return path to a player. What happens if one update arrives late?” A generic
  “anything else?” is not a probe. If the reply is still ambiguous, narrow the
  question rather than imposing a one-question cutoff. Stop probing when the evidence
  establishes understanding or a specific misconception, or the learner says they
  don't know.
- Judge the drawing and the learner's follow-up together. A correct explanation or
  self-correction after a neutral prompt earns full credit: `mastered`, or a yes for the
  check it meets. The prompt itself is not substantive help. If the coach supplied the
  answer, don't count its repetition as independent evidence. While `practice` returns
  `redo`, set `helped: true` on a point that got substantive help, which makes it at most
  partly right. Explain any remaining core gap, not new requirements first introduced in the
  closing message. Do not reopen points already answered.
- When the attempt ends, follow **Judge the attempt** and **Close and save** in the
  sd-blocks skill. If ANY selected point is still **Not assessed**, also because a
  question about it, or a part of one, stayed without any answer, that is a
  `⏸ NOT GRADED` closeout, even if every assessed point was mastered: do not call
  `practice_finish_round` or change the schedule.
- The canvas is available for saving when you hold its snapshot receipt or the exact
  complete reviewed scene. `practice_block_checks` and the card need the receipt: with only
  the scene, stage it first with `practice_stage_canvas`. If that fails too, get the checks
  with `canvas_unavailable: true`: a round without checks then uses the text flow and saves
  the scene, and a round with checks is the **Canvas unavailable** case. A screenshot or
  your own reconstruction is neither receipt nor scene: use the **Canvas unavailable**
  case, skip `practice_save_canvas`, and never pass a reconstruction off as the original.
- In the text flow of a graded round with checks, the message and every update of it are the
  `closing_message` of a new `practice_closeout_preview`, with the **Replies**. Add no line that
  points to the card.
- In the text flow, after a save reply, save the canvas first with `practice_save_canvas`
  at the template's path, `revision: null`, using the receipt, or the scene when staging
  failed. Then call `practice_finish_round` once, with `points` and, for a placement,
  `placement: true`. In a round with checks, send `points` exactly as in the last preview. If
  the canvas save fails, do not record the round: report it as **What is saved** in
  `Learning/Practice/Review/AGENTS.md` describes. If a `retry` cannot save it either, treat
  the canvas as unavailable and send the updated closing message. Retry only the missing
  write, retaining the original attempt UUID and date.
- While `practice` returns `redo`, a round also takes `mistakes`, and a ready entry of `redos`
  is run as **Redo** in the sd-blocks skill says. The rules above hold for a redo as for a
  round, except that it is saved with `practice_finish_redo` instead of
  `practice_finish_round`, and that a redo not assessed has no closing message: save nothing
  and say that it stays due.
