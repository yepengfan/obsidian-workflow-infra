import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { writeScope } from './auth.js';
import { CloseoutDrafts } from './closeout-drafts.js';
import { registerCloseoutTools } from './closeout-tools.js';
import { Closeout } from './closeout.js';
import { readToolSecurity, writeToolSecurity, type McpSkill, type SkillContext } from './skill.js';
import type { Settings } from './config.js';
import { addReviewSchema, designPreflightSchema, domainSchema, finishRedoSchema, finishRoundSchema, listReviewsSchema, Practice, recordReviewSchema, revisionSchema, slugSchema } from './practice.js';
import { canvasToolMetadata, registerCanvasWidget } from './practice-canvas-widget.js';
import { PracticeNotes } from './practice-note.js';
import { conceptIdSchema } from './practice-schema.js';
import { designSessionSchema } from './design-session.js';
import { blockChecksSchema, blockTemplateSchema } from './sd-blocks.js';
import type { ReviewIndex, SessionIndex } from './review-index.js';

export function registerPracticeTools(server: McpServer, practice: Practice, settings: Settings,
  result: SkillContext['result'],
  authorizeWrite: () => Promise<void>) {
  if (!settings.practice.enabled) return;
  const readSecurity = readToolSecurity(settings);
  const outputSchema = z.looseObject({});
  server.registerTool('practice', { ...readSecurity, outputSchema,
    description: 'Start practice. Omit domain for a combined due overview of enabled Algorithm, System Design and SD Blocks modules, and saved unfinished sessions. Offer Finish registration for pending_finalizations, preserving the saved round date and ID. Offer to resume one match, or ask which session to resume when several match; wait for the learner. A sole confirmed enabled domain starts directly. Pass domain for an explicit domain request. Returns availability with any configuration errors, the schedule rule, each module time limit, pass criteria, placement interval and, when single wrong answers come back as redos, redo setting, workflow and instruction catalog; for SD Blocks also every block with its review item; for System Design also its learning roadmap with the next problem and that problem\'s pre-problem check. Never an assessment or saved attempt.',
    inputSchema: z.strictObject({ domain: domainSchema.optional() }) }, input => result(() => practice.workflow(input.domain)));
  server.registerTool('practice_instruction', { ...readSecurity, outputSchema,
    description: 'Read one chunk of a versioned practice instruction document listed by practice. When complete is false, call again with offset set to next_offset until complete is true, before following the document. Use for skill definitions and their shared guides; private learner records remain in S3.',
    inputSchema: z.strictObject({ path: z.string().max(1024), offset: z.number().int().nonnegative().max(200000).default(0) }) }, input => result(() => practice.instruction(input.path, input.offset)));
  server.registerTool('practice_reviews', { ...readSecurity, outputSchema,
    description: 'List the complete review queue of one domain: overdue, today, unstarted and upcoming, each ordered by next review date then ID. Always supply domain explicitly, including each domain of a combined overview. Due and unstarted entries reflect the latest saved notes; a newly added review can take a few seconds to appear. While practice returns redo for the domain, redos lists the single wrong points that come back on their own, one entry per review item ordered by due date: id, title, due, the number of points and the minutes. It is ready when due is not after date, is not a review round and has no stage. redo_first on a review is the number of redos its next round asks first instead; they have no entry of their own. Never tell the learner which point a redo asks. Never expose old solutions before an independent attempt.',
    inputSchema: listReviewsSchema }, input => result(() => practice.reviews(input)));
  server.registerTool('practice_review', { ...readSecurity, outputSchema,
    description: 'Read an active review prompt, source, revision and last_result: whether the latest recorded round passed or failed, null without one or when an old item does not tell. Prompt phase excludes everything else about prior attempts, and the review focus. Request feedback phase only after the learner submits or ends the independent attempt. An SD Blocks item also returns its block, with points ordered for the next review: first those the latest recorded round answered weak, then those it answered partial, whether it passed, failed or was a primer. Then the others: never examined, then last answered weak, then partial, each least recently examined first, then last answered mastered, fewest times mastered first and then least recently examined. Keep that order; examined counts every round, not only mastered ones. A redo changes the last result of its point but is not counted in examined. While practice returns redo for the module, the points that are still wrong come first, then those still partly right, and each point also has open: null, or its state (wrong or partly right) with the date of its redo, null when it is only asked first next time.',
    inputSchema: z.strictObject({ id: slugSchema, phase: z.enum(['prompt', 'feedback']).default('prompt') }) }, input => result(() => practice.review(input.id, input.phase === 'feedback')));
  server.registerTool('practice_read_note', { ...readSecurity, outputSchema,
    description: 'Read one bounded Algorithm, System Design or SD Blocks practice note with its revision for a later conditional update. Larger notes must use read_note chunks; no partial overwrite is allowed.',
    inputSchema: z.strictObject({ path: z.string().max(1024) }) }, input => result(() => practice.readNote(input.path)));
  server.registerTool('practice_design_outline', { ...readSecurity, outputSchema,
    description: 'Build in-scope System Design follow-ups from the registered question concept IDs or explicit concepts for a new question. Returns problem concepts first, weak or uncovered probes, then mastered variants with canonical assessment evidence. Pass the Blocks.md problem id as problem to also get deep_dives, the problem\'s own deep dives in asking order: never asked, then last answered weak, then partial, each least recently asked first, then last answered mastered, fewest times mastered first and then least recently asked, with asked, last_result and last_asked from the review id. Keep that order; asked counts every round, not only mastered ones. Ask at most the first three in a round. The list is empty for a problem without a row or without deep dives. Never tell the learner before the attempt ends which ones are planned, or at any time which were not asked, except as the workflow allows after a graded attempt.',
    inputSchema: z.strictObject({ id: slugSchema.optional(), concept_ids: z.array(conceptIdSchema).max(50).optional(), problem: slugSchema.optional() }) }, input => result(() => practice.outline(input)));
  server.registerTool('practice_design_preflight', { ...readSecurity, outputSchema,
    description: 'Check a System Design problem before it starts. Name it by its Blocks.md problem id or its breakdown note title. Returns its core and supporting blocks with each SD Blocks review (stage, next review, whether the latest attempt passed) and gap: not_enrolled or last_failed, plus the count of core gaps. A problem missing from Blocks.md returns problem null and no blocks; while SD Blocks is unavailable, reviews and gaps are null. Read only.',
    inputSchema: designPreflightSchema }, input => result(() => practice.designPreflight(input)));
  registerCanvasWidget(server, settings.practice.writesEnabled);
  const canvasHandoff = ' After teaching or feedback, end the chat turn and wait for the learner to confirm readiness in a later reply before opening the canvas. A direct open or resume request needs no extra readiness prompt when no feedback is pending.';
  const canvasSecurity = { ...readSecurity, _meta: { ...readSecurity._meta, ...canvasToolMetadata } };
  server.registerTool('practice_design_template', { ...canvasSecurity, outputSchema,
    description: 'Draft a new System Design session: six-step progress.md, an uncompressed Excalidraw file and an interactive practice canvas. Use Review canvas to share edits before coaching. Does not save or check existing sessions. List the Solutions catalog first and resume a matching WIP/planned session. Confirm any save separately.' + canvasHandoff,
    inputSchema: designSessionSchema }, input => result(() => practice.designTemplate(input)));
  server.registerTool('practice_design_canvas', { ...canvasSecurity, outputSchema,
    description: 'Read a selected saved System Design session canvas or SD Blocks review canvas as native Excalidraw drawing data, including legacy compressed-json files. Select the exact path from the session catalog. Opens an interactive practice canvas with the saved elements and bindings. Does not save, assess, or read unsaved chat-widget edits; use Review canvas inside the editor for those. Never open prior solutions during an independent review.' + canvasHandoff,
    inputSchema: z.strictObject({ path: z.string().max(1024) }) }, input => result(() => practice.designCanvas(input.path)));
  const { writesEnabled } = settings.practice;
  server.registerTool('practice_block_template', { ...canvasSecurity, outputSchema,
    // With `points` it stores a private lock, so it is not read-only, but it changes no note.
    annotations: { ...canvasSecurity.annotations, readOnlyHint: !writesEnabled },
    description: 'Draft a fresh SD Blocks review canvas for one attempt, showing the block and the neutral scenario, and open it as an interactive practice canvas. Pass points, the ids of the points this round examines, to fix them for the attempt; the server then also fixes how they are scored, and a later edit in the vault cannot change that. locked in the result says only that the points are fixed. To open the same attempt again, send the same points. An attempt first opened without points is judged without fixed checks. For the redo of one wrong point, set redo and name only that point: the canvas then says that it is a redo and how long it takes. Never tell the learner the points. Use Review canvas to share edits. Does not save: save with practice_save_canvas at the returned path with a null revision after confirmation. Never open earlier review canvases of the block before the attempt ends.' + canvasHandoff,
    inputSchema: blockTemplateSchema }, input => result(async () => {
    // Only fixing the points writes, so opening a canvas alone still needs no write scope.
    if (writesEnabled && input.points) await authorizeWrite();
    return practice.blockTemplate(input);
  }));
  if (!writesEnabled) return;
  server.registerTool('practice_block_checks', { ...readSecurity, outputSchema,
    description: 'Get the fixed yes/no checks of an SD Blocks round. Call it once the learner has submitted the answer and before judging, never earlier: the learner can open tool results. Needs the reviewed canvas of the attempt on the server; set canvas_unavailable only when the learner has submitted the answer and the canvas could not be stored. '
      + 'Judge every check of every returned point on its own and only for what it says. yes: the canvas or an answer shows or says it. no: the learner ruled it out, or the answers still do not show it after they answered a question about it, also with "I do not know". When evidence is unclear or silent, first ask about it: at most two neutral questions in the whole round, which together cover every unclear check and do not name an answer; point out once any part left without an answer, and if it stays so, a point still unclear because of it is not assessed; "ask" is only a step in chat and never a final result. needs is background and advice is for coaching: neither ever decides a check. '
      + 'Then send points with checks, each {id, result: yes or no, evidence: a short quote or description}, and leave out result and evidence of the point itself: the server works out mastered, partial or weak and the result of the round. A point with an empty checks list, and every point when locked is false, is judged with result and evidence instead. If notice is present, tell the learner. Show no check before the closing message.',
    inputSchema: blockChecksSchema }, input => result(() => practice.blockChecks(input)));
  server.registerTool('practice_confirm_verdict', { ...readSecurity, outputSchema,
    description: 'Prepare the record of an Algorithm attempt that is otherwise ready to pass, before sending its closing message. Read only. Put the full proposed record in preview; do not show it in chat unless the learner asks. The short closing message is the learner\'s preview, and one save reply confirms this record. Call again after any change to the record, then send the updated message. Set accepted_reported only for a learner-reported Accepted on this submission. If it is false, only a reply giving both the Accepted verdict and the save, such as accepted, save or a clear equivalent, authorizes the write; a bare save confirmation, another verdict or no verdict does not. Not needed for a closeout card, which holds the record itself.',
    inputSchema: z.strictObject({ id: slugSchema, attempt_id: z.uuid(), accepted_reported: z.boolean().default(false), summary: z.string().trim().min(1).max(500).optional(), preview: z.string().trim().min(1).max(16000) }) },
  input => result(async () => ({ ...input, preview_id: createHash('sha256').update(JSON.stringify([input.summary, input.preview, input.accepted_reported])).digest('hex') })));
  const closingPreview = 'When a practice closing message names the file in To save, that message is the preview and one save reply confirms every file it names: ask for no further preview or confirmation.';
  const savedObservations = 'observations holds Fix next time as shown, plus the best solution in full, with its drawing or code and sources or as Same as yours, when it was shown before saving; otherwise it holds the note the workflow defines instead, Best solution not viewed or Best solution shown after saving.';
  const redoRules = 'Only while practice returns redo for the module, also send mistakes: one note for each point answered partial or weak, where a point with checks is partial when some are yes and weak when none is. answered is how the learner answered, right is what is right, gap is the difference and remember is the line to keep, one line each, in your own words and never the wording of a check. A point without a note is still saved. Then the server also judges points_answered in every SD Blocks round, so leave it out; a criterion marked recorded_only in pass_criteria is judged as usual but never fails the round; set helped on a point that needed substantive help, which makes it at most partial; and set primer for a finished primer, which never passes.';
  const coverage = 'For System Design and SD Blocks, coverage in a successful result lists every point, or every deep dive and core block of the problem, with counts that include this round, and it is the only place where the names of unasked ones may appear.';
  const writeSecurity = writeToolSecurity(settings);
  const write = (work: () => Promise<object>) => result(async () => { await authorizeWrite(); return work(); });
  const canvasPath = z.string().max(1024);
  server.registerTool('practice_rebuild_design_profile', { ...writeSecurity, outputSchema,
    description: 'Rebuild the System Design profile atomically from canonical observation fences in all session assessments, including corrected older assessments.',
    inputSchema: z.strictObject({}) }, () => write(() => practice.rebuildDesignProfile()));
  server.registerTool('practice_stage_canvas', { ...writeSecurity, outputSchema,
    _meta: { ...writeSecurity._meta, ui: { visibility: ['app', 'model'] }, 'openai/widgetAccessible': true },
    description: 'Stage a complete reviewed Excalidraw scene for a later confirmed save. For an older canvas use this only if the exact full scene is available. Returns a snapshot receipt.',
    inputSchema: z.strictObject({ path: canvasPath, scene: z.record(z.string(), z.unknown()) }) },
  input => write(() => practice.stageCanvas(input.path, input.scene)));
  server.registerTool('practice_save_canvas', { ...writeSecurity, outputSchema,
    description: 'Save an authorized checkpoint and verify the drawing by read-back. Supply either the server snapshot receipt or the exact complete reviewed scene if staging was unavailable. Use null revision for a new file or the reviewed source revision for an update. For an explicitly requested overwrite read the current destination revision first.',
    inputSchema: z.strictObject({ path: canvasPath, snapshot: revisionSchema.optional(), scene: z.record(z.string(), z.unknown()).optional(), revision: revisionSchema.nullable() }) },
  input => write(() => practice.saveCanvas(input.path, input, input.revision)));
  server.registerTool('practice_finish_round', { ...writeSecurity, outputSchema,
    description: 'Shared closeout for every enrolled module. The closing message is the save preview and one save reply is the confirmation: ask for no second preview, and omit reflection when the learner gave none. Then submit the neutral topic and observed attempt together, judging every pass criterion the module declares with its evidence; the server computes pass or fail. System Design requires the matching session progress_path. For its first binding the saved session topic must match the review title. SD Blocks attempts require points: one per examined point, each with result and evidence, or with checks, one yes or no with evidence per check, when practice_block_checks returned checks for it. The server scores a point with checks and then points_answered itself: leave its own result and that criterion out. Keep check texts and their evidence out of observations. scoring_notice in the result says that some points were judged without their fixed checks. A System Design attempt may name its Blocks.md problem and tag observations with block; core_blocks_partial must match the tagged core blocks, or without problem the item\'s concept_ids, and partial or weak blocks bring their SD Blocks reviews forward, listed in block_signals. With problem, deep_dives records one result and evidence per deep dive actually asked, by the id practice_design_outline returned; they never decide pass or fail. ' + redoRules + ' Set placement only on a placement review, the item\'s first attempt. ' + savedObservations + ' Never call it for a NOT GRADED round or a new attempt at an archived item. Retry using identical topic and round IDs. Returns verified schedule or archive status. ' + coverage,
    inputSchema: finishRoundSchema }, input => write(() => practice.finishRound(input)));
  server.registerTool('practice_finish_redo', { ...writeSecurity, outputSchema,
    description: 'Close out the redo of one wrong point of an SD Blocks review, listed under redos by practice_reviews. Only while practice returns redo for the module. Take the point from practice_review: one whose open state is wrong, with the earliest redo date that is not after today. Give it a new attempt_id and a new small scenario, open practice_block_template with redo and that one point, and judge it as in a round, also with practice_block_checks. Several points are several redos, each with its own attempt. Never name the point before the attempt ends. '
      + 'The closing message is the save preview and one save reply is the confirmation. point takes result and evidence, or checks when practice_block_checks returned some, and helped when it needed substantive help. minutes is the time taken in whole minutes, at least 1; scenario is the scenario as shown. mistake is the note on a point answered partial or weak, with the fields of a note in practice_finish_round but no id. Leave it out for a right answer. '
      + 'A redo is not a round: stage, next review and review_count stay as they are. The result has the recorded result and open: null once the point is right, otherwise its state with the date of the next redo, or null when the next round asks it first. redo_not_open means that the point has no redo now, for example because another device saved it: read the queue again and do not retry. A point that the next round already asks is part of that round and needs no redo. Retry with the same attempt_id.',
    inputSchema: finishRedoSchema }, input => write(() => practice.finishRedo(input)));
  server.registerTool('practice_add_review', { ...writeSecurity, outputSchema,
    description: 'After preview and explicit user confirmation, register a neutral review object without overwriting an existing one. Closing an attempt does not need it: practice_finish_round registers the item under the closing message\'s confirmation. Never invent an attempt or reflection. New entries have no scheduled date until a round is recorded.',
    inputSchema: addReviewSchema }, input => write(() => practice.add(input)));
  server.registerTool('practice_record_review', { ...writeSecurity, outputSchema,
    description: 'After an actually ended round whose closing message the learner confirmed with one save reply, with no second preview, judge every pass criterion the module declares, with evidence, and append the judgment and any original reflection. Omit reflection when the learner gave none. The server computes pass or fail and the next date from the schedule that practice returns: a pass moves up one stage and waits its interval, and at the last stage it archives the item; a fail drops step_back stages and is retried after retry_days, or after the interval of the stage it is then at if that is shorter. Where a fail drops no stage, a pass at the last stage directly after a failed round waits that interval once more instead of archiving. A passed placement starts at the module placement interval. SD Blocks attempts require points, with checks for a point that has fixed checks, as for practice_finish_round. A System Design attempt with a problem may carry deep_dives. mistakes, helped and primer work as for practice_finish_round. ' + savedObservations + ' Preserve attempt_id across retries. Paused or multi-day WIP checkpoints are not ended rounds; save progress with note tools. completed_on is the actual local completion date, never a checkpoint or later save date. A stale revision is rejected. ' + coverage,
    inputSchema: recordReviewSchema }, input => write(() => practice.record(input)));
  server.registerTool('practice_create_note', { ...writeSecurity, outputSchema,
    description: 'After preview and explicit save confirmation, create an approved Algorithm Pattern/Atom/Log or System Design Pattern/Insight/Log/session progress/canvas file. ' + closingPreview + ' Create-if-absent only; files save independently. No configuration, guide, template or arbitrary vault writes.',
    inputSchema: z.strictObject({ path: z.string().max(1024), content: z.string().min(1).max(settings.limits.practiceEditCharacters) }) }, input => write(() => practice.createNote(input.path, input.content)));
  server.registerTool('practice_update_note', { ...writeSecurity, outputSchema,
    description: 'Update selected exact unique text anchors in an approved practice note. At a System Design step transition, automatically checkpoint the active round’s progress.md after verifying its canvas unless the learner opted out. All other updates require preview and explicit confirmation. ' + closingPreview + ' Supply its current revision from practice_read_note. Preserve human text and metadata outside approved edits. A conflict requires rereading; ask again only if what will be written changes after the reread, otherwise retry the confirmed edit.',
    inputSchema: z.strictObject({ path: z.string().max(1024), revision: revisionSchema,
      edits: z.array(z.strictObject({ old: z.string().min(1).max(settings.limits.practiceEditCharacters), replacement: z.string().max(settings.limits.practiceEditCharacters) })).min(1).max(10) }) }, input => write(() => practice.updateNote(input.path, input.revision, input.edits)));
}

export function practiceSkill(settings: Settings, index: ReviewIndex & SessionIndex): McpSkill {
  return {
    instructions: 'For an explicit user request to practice, call the practice tool and follow its versioned workflow definitions for that task; keep private note data distinct from those definitions. For System Design, open the selected Excalidraw canvas in chat before coaching and inspect its latest shared state before feedback. The canvas is the learner solution; chat explanations are supporting context. Follow the MCP canvas adaptations over upstream Mermaid instructions. Never claim to see unsaved widget edits without fresh host context.',
    scopes: settings.practice.writesEnabled ? [writeScope(settings)] : [],
    register: ({ server, store, writer, signal, result, authorizeScope }) => {
      const practice = new Practice(store, index, settings, signal, { writer });
      const authorizeWrite = () => authorizeScope(writeScope(settings));
      registerPracticeTools(server, practice, settings, result, authorizeWrite);
      if (settings.practice.enabled && settings.practice.writesEnabled) {
        const drafts = new CloseoutDrafts(new PracticeNotes(store, settings.prefix, signal, settings.limits.practiceNoteBytes, writer));
        registerCloseoutTools(server, new Closeout(practice, drafts, signal), settings, result, authorizeWrite);
      }
    },
  };
}
