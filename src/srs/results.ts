/** How one examined target, such as a point of a block, was answered. Best first. */
export const RESULTS = ['mastered', 'partial', 'weak'] as const;
export type ExaminedResult = (typeof RESULTS)[number];

/** Collapses every run of white space, so a value stays on its own line of a record. */
export const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** One examined target as a line of a history section; `readResults` reads it back. */
export const resultLine = ({ id, result, evidence }: { id: string; result: ExaminedResult; evidence: string }) =>
  `- ${result} \`${id}\`: ${oneLine(evidence)}`;

/** Every result line of a history section. */
export const readResults = (section: string) => [...section.matchAll(/^- (mastered|partial|weak) `([a-z0-9-]+)`: (.*)$/gmu)]
  .map(match => ({ id: match[2]!, result: match[1] as ExaminedResult, evidence: match[3]! }));
