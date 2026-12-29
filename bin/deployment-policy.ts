import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

/** Written into the function package as text; nothing here is executed or read as configuration. */
const practiceBundle = 'workflows/practice.json';
/** The only paths that may differ from the deployed commit without a production approval. */
export const allowedFiles: readonly string[] = [
  practiceBundle,
  // Hand-written sources that bin/import-practice-workflow.ts copies into the bundle.
  'workflows/practice-adapter.md',
  'workflows/practice-entry.md',
  'workflows/practice-entry-sd-blocks.md',
  'workflows/practice-entry-system-design.md',
  'workflows/practice-overview.md',
];
/** Folders that neither the function package nor the templates are built from. */
export const allowedFolders: readonly string[] = ['docs/', 'test/'];

const stackName = 'ObsidianMcp';
/** One package serves both functions, so new practice text changes the code of both. */
const functions = ['IndexerFunction', 'McpFunction'];

export type ChangedFile = { status: string; path: string };
const code = (text: string) => `\`${text.replaceAll(/[^\w./@{}()\- ]/gu, '?')}\``;
const list = (items: readonly string[]) => items.slice(0, 50).map(code).join(', ') + (items.length > 50 ? ` and ${items.length - 50} more` : '');

/** Reads `git diff --name-status --no-renames -z`. */
export function parseChangedFiles(output: string): ChangedFile[] {
  const fields = output.split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) throw Error('Unexpected git diff output');
  return Array.from({ length: fields.length / 2 }, (_, index) => ({ status: fields[2 * index]!, path: fields[2 * index + 1]! }));
}

/** Why the files changed since the deployed commit need approval; empty when they do not. */
export function fileReasons(files: readonly ChangedFile[]): string[] {
  const outside = files.filter(({ status, path }) => !['A', 'M', 'D'].includes(status) ||
    !(allowedFiles.includes(path) || allowedFolders.some(folder => path.startsWith(folder))));
  return [
    ...(outside.length ? [`Files outside the practice-rule allowlist changed: ${list(outside.map(file => file.path))}.`] : []),
    ...(files.some(({ status, path }) => status === 'M' && path === practiceBundle) ? [] :
      [`${code(practiceBundle)} was not updated, so a practice-rule change does not explain this plan.`]),
  ];
}

const planSchema = z.object({
  sourceSha: z.string(), repositoryId: z.string(), code: z.object({ key: z.string().min(1) }),
  stacks: z.array(z.object({ name: z.string(), operation: z.string(), arn: z.string(), hasChanges: z.boolean() })),
});
const changeSetSchema = z.object({
  ChangeSetId: z.string(), Description: z.string(), Status: z.literal('CREATE_COMPLETE'), ExecutionStatus: z.literal('AVAILABLE'),
  // A further page would hold changes this check has not seen.
  NextToken: z.undefined().optional(),
  Changes: z.array(z.object({ Type: z.literal('Resource'), ResourceChange: z.object({
    Action: z.string(), LogicalResourceId: z.string(), ResourceType: z.string(), Replacement: z.string().optional(),
    Scope: z.array(z.string()).default([]),
    Details: z.array(z.object({
      Target: z.object({ Attribute: z.string(), Name: z.string().optional() }),
      Evaluation: z.string().optional(), ChangeSource: z.string().optional(), CausingEntity: z.string().optional(),
    })).default([]),
  }) })),
});
type ResourceChange = z.infer<typeof changeSetSchema>['Changes'][number]['ResourceChange'];
const templateSchema = z.looseObject({ Resources: z.record(z.string(), z.looseObject({ Type: z.string(), Properties: z.record(z.string(), z.unknown()).optional() })) });
type Template = z.infer<typeof templateSchema>;

/** An in-place update that a new function package always causes. */
function expectedChange(change: ResourceChange): boolean {
  if (change.Action !== 'Modify' || change.Replacement !== 'False' || !isDeepStrictEqual(change.Scope, ['Properties']) || !change.Details.length) return false;
  const targets = (name: string) => change.Details.every(({ Target }) => Target.Attribute === 'Properties' && Target.Name === name);
  if (functions.includes(change.LogicalResourceId)) return change.ResourceType === 'AWS::Lambda::Function' && targets('Code');
  // CloudFormation lists the integration because it reads the updated function's
  // ARN. An in-place update keeps the ARN; the template check covers the rest.
  return change.LogicalResourceId === 'McpIntegration' && change.ResourceType === 'AWS::ApiGatewayV2::Integration' && targets('IntegrationUri') &&
    change.Details.every(detail => detail.Evaluation === 'Dynamic' && detail.ChangeSource === 'ResourceAttribute' && detail.CausingEntity === 'McpFunction.Arn');
}

const describeChange = (change: ResourceChange) => {
  const names = [...new Set(change.Details.map(({ Target }) => Target.Name ?? Target.Attribute))];
  return `${change.Action} ${change.LogicalResourceId} (${change.ResourceType}${names.length ? ', ' + names.join(' and ') : ''}${
    change.Replacement && change.Replacement !== 'False' ? ', replacement ' + change.Replacement : ''})`;
};

const differingKeys = (left: Record<string, unknown>, right: Record<string, unknown>) =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(key => !isDeepStrictEqual(left[key], right[key])).sort();

/** Names each difference, such as `McpFunction.Environment` or `Outputs`. */
function templateDifferences(live: Template, reviewed: Template): string[] {
  const { Resources: before, ...liveSections } = live, { Resources: after, ...reviewedSections } = reviewed;
  return [...differingKeys(liveSections, reviewedSections), ...differingKeys(before, after).flatMap(id => {
    const properties = differingKeys(before[id]?.Properties ?? {}, after[id]?.Properties ?? {});
    return before[id] && after[id] && properties.length ? properties.map(name => `${id}.${name}`) : [id];
  })];
}

/** The template with both functions' package key replaced, which is all a practice-rule update may change. */
function withPackage(template: Template, key: string): Template {
  const result = structuredClone(template);
  for (const id of functions) {
    const target = z.object({ Code: z.looseObject({ S3Key: z.string() }) }).parse(result.Resources[id]?.Properties);
    result.Resources[id]!.Properties = { ...result.Resources[id]!.Properties, Code: { ...target.Code, S3Key: key } };
  }
  return result;
}

export type PlanEvidence = { plan: unknown; changeSet: unknown; liveTemplate: unknown; reviewedTemplate: unknown };
/** Why the saved plan needs approval; empty when it only replaces the function package. Throws on unreadable input. */
export function planReasons(evidence: PlanEvidence, source: { sha: string; repositoryId: string }): string[] {
  const plan = planSchema.parse(evidence.plan);
  if (plan.sourceSha !== source.sha || plan.repositoryId !== source.repositoryId) throw Error('The plan belongs to another revision');
  const changed = plan.stacks.filter(stack => stack.hasChanges);
  const others = changed.filter(stack => stack.name !== stackName || stack.operation !== 'update').map(stack => `${stack.name} (${stack.operation})`);
  if (others.length) return [`The plan changes more than the ${stackName} function package: ${list(others)}.`];
  if (changed.length !== 1) throw Error('The plan does not hold exactly one changed application stack');

  const changeSet = changeSetSchema.parse(evidence.changeSet);
  if (changeSet.ChangeSetId !== changed[0]!.arn || changeSet.Description !== `repo=${source.repositoryId} sha=${source.sha} operation=update`) {
    throw Error('The change set is not the planned one');
  }
  const changes = changeSet.Changes.map(change => change.ResourceChange);
  const unexpected = changes.filter(change => !expectedChange(change)).map(describeChange);
  const missing = functions.filter(id => !changes.some(change => change.LogicalResourceId === id));
  // The template comparison also covers outputs and metadata, which a change set does not list.
  const template = (value: unknown) => templateSchema.parse(typeof value === 'string' ? JSON.parse(value) : value);
  const differences = templateDifferences(withPackage(template(evidence.liveTemplate), plan.code.key), template(evidence.reviewedTemplate));
  return [
    ...(unexpected.length ? [`The plan holds changes other than the function package: ${list(unexpected)}.`] : []),
    ...(missing.length ? [`The plan does not update the package of ${list(missing)}, as a practice-rule change would.`] : []),
    ...(differences.length ? [`The template differs from the deployed one beyond the function package: ${list(differences)}.`] : []),
  ];
}
