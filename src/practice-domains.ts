import { z } from 'zod';
import { NoteError, validPath } from './paths.js';

export const domainSchema = z.enum(['algorithm', 'system-design', 'sd-blocks']);
export type PracticeDomain = z.infer<typeof domainSchema>;

export const sharedPracticeDocuments = [
  '.agents/skills/practice/SKILL.md',
  '.agents/skills/practice-review-add/SKILL.md', '.agents/skills/practice-review-today/SKILL.md',
  'Learning/Practice/Review/AGENTS.md', 'system/modules/practice-review/module.md',
];

/** Domain policy is shared by the service, instruction importer and IAM synthesis. */
export const practiceDomains = {
  algorithm: {
    label: 'Algorithm', flow: '.agents/skills/algo-solve/SKILL.md',
    module: 'system/modules/algorithm/module.md', root: 'Learning/Practice/Algorithm/',
    writes: ['Patterns/*.md', 'Atoms/*.md', 'Log/*.md'],
    documents: ['Learning/Practice/Algorithm/AGENTS.md', 'Learning/Practice/Review/Content/algorithm.md',
      'Templates/Algorithm Pattern.md', 'Templates/Algorithm Atom.md', 'Templates/Algorithm Log.md'],
  },
  'system-design': {
    label: 'System Design', flow: '.agents/skills/sysd-solve/SKILL.md',
    module: 'system/modules/system-design/module.md', root: 'Learning/Practice/System-Design/',
    writes: ['Patterns/*.md', 'Insights/*.md', 'Log/*.md', 'Solutions/*/progress.md', 'Solutions/*/*.excalidraw.md'],
    documents: ['Learning/Practice/System-Design/AGENTS.md', 'Learning/Practice/Review/Content/system-design.md',
      'Templates/SD Pattern.md', 'Templates/SD Log.md'],
  },
  'sd-blocks': {
    label: 'SD Blocks', flow: '.agents/skills/sd-blocks/SKILL.md',
    module: 'system/modules/sd-blocks/module.md', root: 'Learning/Practice/System-Design/Blocks/',
    writes: ['Reviews/*/*.excalidraw.md'],
    documents: ['Learning/Practice/Review/Content/sd-blocks.md'],
  },
} satisfies Record<PracticeDomain, { label: string; flow: string; module: string; root: string; writes: string[]; documents: string[] }>;

export const DESIGN_COACHING_LOG = practiceDomains['system-design'].root + 'Log/coaching-rounds.md';
export const DESIGN_PROFILE = practiceDomains['system-design'].root + 'Profile.md';
/** The block map: read-only for the server, maintained by the learner. */
export const BLOCK_MAP = practiceDomains['system-design'].root + 'Blocks.md';
/** The fixed checks of the blocks' points: read-only for the server, and private until a round is judged. */
export const BLOCK_CHECKS = practiceDomains['system-design'].root + 'Block Checks.md';

export function practiceDocuments(domain: PracticeDomain) {
  const definition = practiceDomains[domain];
  return [...sharedPracticeDocuments, definition.flow, definition.module, ...definition.documents];
}

export const CANVAS_REVIEW_PREFIX = 'Learning/Practice/.canvas-reviews/';
export const practiceWriteResources = ['Learning/Practice/Review/Items/*.md',
  ...Object.values(practiceDomains).flatMap(domain => domain.writes.map(path => domain.root + path)),
  DESIGN_PROFILE, CANVAS_REVIEW_PREFIX + '*.md'];

/** The domain owning a path: the one with the longest root containing it, since roots may nest. */
export function practiceNoteDomain(path: string): PracticeDomain {
  validPath(path);
  const owners = domainSchema.options.filter(domain => path.startsWith(practiceDomains[domain].root));
  const domain = owners.sort((a, b) => practiceDomains[b].root.length - practiceDomains[a].root.length)[0];
  if (!domain) throw new NoteError('invalid_path');
  return domain;
}

export function validatePracticeWritePath(path: string): PracticeDomain {
  const domain = practiceNoteDomain(path), definition = practiceDomains[domain];
  const relative = path.slice(definition.root.length);
  const allowed = definition.writes.some(pattern => new RegExp('^' + pattern.split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[^/]+') + '$', 'u').test(relative));
  if (path === DESIGN_COACHING_LOG || !allowed || /(?:^|\/)(?:AGENTS|CLAUDE|Guide|00_index)\.md$/iu.test(path)) throw new NoteError('invalid_path');
  return domain;
}
