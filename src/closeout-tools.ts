import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Closeout } from './closeout.js';
import { closeoutPreviewSchema, commitSchema, statusSchema } from './closeout-schema.js';
import { closeoutToolMetadata, registerCloseoutWidget } from './closeout-widget.js';
import type { Settings } from './config.js';
import { readToolSecurity, type SkillContext, writeToolSecurity } from './skill.js';

const outputSchema = z.looseObject({});

/** The closeout card: one tool for the agent, and two that only the card calls. */
export function registerCloseoutTools(server: McpServer, closeout: Closeout, settings: Settings, result: SkillContext['result'], authorizeWrite: () => Promise<void>) {
  registerCloseoutWidget(server);
  const read = readToolSecurity(settings), write = writeToolSecurity(settings);
  // Clients enforce visibility; it is no access control, so each call is authorized and checked by itself.
  const cardOnly = { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true };
  const authorized = (work: () => Promise<object>) => result(async () => { await authorizeWrite(); return work(); });
  server.registerTool('practice_closeout_preview', { ...write, outputSchema,
    // It stores a draft, so it is not read-only, but it changes no note.
    annotations: { ...write.annotations, destructiveHint: false }, _meta: { ...write._meta, ...closeoutToolMetadata },
    description: 'Show the closing message of an ended round as a card with its save buttons. Use it only when the learner asks for the closeout card or the workflow says so; otherwise send the closing message as text. It writes no note: it checks the whole round, works out pass or fail and the next review date, and stores the preview. '
      + 'Send everything that will be saved: topic and attempt as for practice_finish_round but without observations, which the server writes from the message; for an SD Blocks round that cannot be graded, ungraded instead of attempt; for the redo of one wrong point, redo instead of attempt; progress_path for System Design; canvas with its snapshot receipt, or canvas_unavailable; and notes, each new with content or updated with revision and edits. '
      + 'message holds the closing message in Markdown parts: results, or result_line for Algorithm, one criteria text per pass criterion such as "Time 18/20 min", fix_next_time and best_solution, with shown false only when the rules hold it back. The card adds the heading, date, criteria marks and files itself, and shows attempt.reflection word for word, so never repeat the reflection in message. '
      + 'When practice_block_checks returned checks for a point of an SD Blocks round, send them judged in attempt.points, give message.results one row per examined point with its id and name but no result, and leave points_answered out of attempt.criteria and message.criteria: the server scores the points and the round. The card and closing_message show every check with its evidence. '
      + 'Only while practice returns redo for the module: send mistakes, helped and primer in attempt as for practice_finish_round. Every round then has message.results rows with id and name but no result, also one without checks, and points_answered stays out. Leave fix_next_time out: the card shows the mistake note under each missed point, with the day it is asked again. '
      + 'redo takes attempt_id, completed_on, minutes, scenario, point and mistake as for practice_finish_redo, which the card then replaces. Its message holds only results, with one row: the id and a name for the point. It has no notes, best solution or reflection. redo_not_open means that the point has no redo now: read the queue again and do not retry. '
      + 'When the learner disputes one check, judge only that check again and call this again with the same attempt_id and completed_on, everything else unchanged, and appeal naming the point and check; any other change of a check is refused then, and is marked for the learner in every other new preview. '
      + 'verdict is for an Algorithm attempt that is ready to pass: awaiting when Accepted is not reported yet. Set primer for a finished SD Blocks primer and continues when more reviews or redos are due. '
      + 'The card replaces practice_confirm_verdict and the save replies in chat: never offer both for one attempt. After this call end the turn with one line that points to the card and says to reply "show result" if no card is visible. Only after that reply, use the text flow instead: send closing_message with the workflow\'s replies and save with the ordinary tools after a save reply. Never say that anything is saved because of this call. Exception: in the text flow of a graded SD Blocks round with checks, or of a redo with checks, every call is for its text, so send closing_message with the workflow\'s replies as the final reply at once, without the line about the card. After any change call it again, which ends the earlier card. '
      + 'When the card reports a save, check practice_reviews before continuing. For an attempt that is already recorded, the status says so.',
    inputSchema: closeoutPreviewSchema(settings.limits.practiceEditCharacters) }, input => authorized(() => closeout.preview(input)));
  server.registerTool('practice_closeout_commit', { ...write, outputSchema, _meta: { ...write._meta, ...cardOnly },
    description: 'Only for the closeout card, after the learner clicks its save button. Never call it from chat. Writes the next missing file of the preview and returns what is saved.',
    inputSchema: commitSchema }, input => authorized(() => closeout.commit(input)));
  server.registerTool('practice_closeout_status', { ...read, outputSchema, _meta: { ...read._meta, ...cardOnly },
    description: 'Only for the closeout card. Read what is saved of a preview, with the result and coverage once everything is.',
    inputSchema: statusSchema }, input => result(() => closeout.status(input)));
}
