# {{label}} practice

Start {{domain}} directly without offering a domain or practice/review menu.
Apply the shared English conversation and clarification rules in
`Learning/Practice/Review/AGENTS.md`. Behavioral practice is outside this
integration. The selected domain governs its review scope and new practice. If
this call follows a generic combined overview, retain that overview's new-practice domain
question and pending explicit intent; calling this tool does not erase them.

Read `{{flow}}`, its domain guide and
`Learning/Practice/Review/Content/{{domain}}.md` using `practice_instruction`.
The server checks the live practice-review and selected domain's module guards.

When pending_finalizations contains an ended WIP round, offer Finish registration using its existing progress.md. Keep it separate from practice resumption. Report discovery failure when this field is null.

On a fresh generic entry, use the returned unfinished_sessions before the
new-practice handoff, even when both due queues are empty. With one match,
show its topic and saved step and ask whether to resume. With multiple matches,
list them with their folder or date and ask which one to resume. Offer ordinary
practice as an alternative and wait; never auto-select. A null list means
discovery failed: say so and offer retry. On selection, load the System Design
workflow and read that exact folder's progress.md. Verify its current WIP tag and absence of a round_completed_on date,
then reopen its saved canvas and continue the checkpoint before any new topic
or due-review handoff. A declined reminder is not repeated during this entry.

List this domain's due reviews using `practice_reviews` with
`domain: {{domain}}`. One call returns the complete queue, with overdue/today
ordered by next review date then ID. While `practice` returns `redo` for this domain, the
entries of `redos` whose `due` is not after `date` are due work too, here and below: sort
them in by date, then ID, and count them apart from the reviews. Use
`.agents/skills/practice-review-today/SKILL.md` for each selected item, replacing
local CLI operations with the corresponding MCP tools. Present a neutral prompt
using `practice_review` before the independent attempt. Request feedback/history
only after the attempt ends. Do not open a prior System Design canvas or solution
before an independent review ends. End each attempt with the **Closing message** in
`Learning/Practice/Review/AGENTS.md`, which is also its save preview. Keep a stable
attempt ID and actual completion date across retries.

When the learner replies `next` to the save report, refresh the queue and start the next due item.
After a card save, go on as **Closeout card** in the same file describes.
Paused attempts stay on the current item. With writes
disabled, explain that the round is unsaved and keep its draft in chat; do not
pretend the persisted queue advanced. Honor a request to continue without saving.

**Interactive entry** in the same file keeps reviews and new practice apart. When this
domain had no due reviews at the start, enter `{{flow}}` for a new problem. For a generic
overview, return to its new-practice domain choice instead, unless explicit new-practice
intent is pending or only one domain is confirmed enabled. After the last due review, stop:
offer a problem the learner already named, by name, and wait. After new practice, stop
without starting a review. A failed queue read does not show that nothing was due.
Without a supplied topic, ask for a new problem;
do not reuse the last reviewed problem or resume an unrelated WIP session.
The domain workflow owns guidance and assessment. If the
problem needs a review item, prepare it as in steps 1-2 of
`.agents/skills/practice-review-add/SKILL.md` with `domain: {{domain}}`; the confirmed
save registers it. Use the
packaged domain templates for pattern cards and daily logs. Respect requests to
pause, stop, or continue an existing attempt.
