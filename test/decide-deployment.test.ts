import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { allowedFiles, parseChangedFiles } from '../bin/deployment-policy.js';

const repositoryId = '123', bundle = 'workflows/practice.json';
const oldKey = `releases/${'1'.repeat(64)}.zip`, newKey = `releases/${'2'.repeat(64)}.zip`;
const changeSetArn = 'arn:aws:cloudformation:us-east-1:111111111111:changeSet/obsidian-mcp-update-456-1/example';
const template = (key: string) => ({
  Metadata: { McpDeploymentStage: 'runtime' }, Outputs: { McpEndpoint: { Value: 'https://example.test/mcp' } },
  Resources: {
    McpFunction: { Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: { Ref: 'CodeArtifacts' }, S3Key: key }, Environment: { Variables: { OAUTH_SCOPE: 'read' } } } },
    IndexerFunction: { Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: { Ref: 'CodeArtifacts' }, S3Key: key }, Timeout: 120 } },
    McpIntegration: { Type: 'AWS::ApiGatewayV2::Integration', Properties: { IntegrationUri: { 'Fn::GetAtt': ['McpFunction', 'Arn'] } } },
  } as Record<string, { Type: string; Properties: Record<string, unknown> }>,
});
const modify = (id: string, type: string, name: string, detail: Record<string, unknown> = { Evaluation: 'Static', ChangeSource: 'DirectModification' }) => ({
  Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: id, ResourceType: type, Replacement: 'False', Scope: ['Properties'],
    Details: [{ Target: { Attribute: 'Properties', Name: name, RequiresRecreation: 'Never' }, ...detail }] },
});
const integration = () => modify('McpIntegration', 'AWS::ApiGatewayV2::Integration', 'IntegrationUri',
  { Evaluation: 'Dynamic', ChangeSource: 'ResourceAttribute', CausingEntity: 'McpFunction.Arn' });
const packageChanges = () => [modify('McpFunction', 'AWS::Lambda::Function', 'Code'), modify('IndexerFunction', 'AWS::Lambda::Function', 'Code'), integration()];

type Commit = Record<string, string | null>;
/** A main run: the index of its commit, and the result of its apply job. */
type Run = { commit: number; apply: 'success' | 'failure' | 'skipped' };
type Scenario = {
  commits?: Commit[]; runs?: Run[]; changes?: ReturnType<typeof packageChanges>; storageChanged?: boolean;
  live?: (value: ReturnType<typeof template>) => void;
  files?: Record<string, string | null>; aws?: string; runsResponse?: unknown; environment?: unknown; changeSet?: Record<string, unknown>;
};

async function decide(scenario: Scenario = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deployment-decision-'));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
      if (result.status !== 0) throw Error(result.stderr);
      return result.stdout.trim();
    };
    const write = (file: string, text: string | null) => {
      const target = path.join(dir, file);
      if (text === null) return fs.rmSync(target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      return fs.writeFileSync(target, text);
    };
    git('init', '-q');
    const base: Commit = { [bundle]: 'v0', 'workflows/practice-adapter.md': 'v0', 'src/runtime.ts': 'v0', 'docs/practice.md': 'v0', '.github/workflows/ci.yml': 'v0' };
    const shas = [base, ...scenario.commits ?? [{ [bundle]: 'v1' }]].map(files => {
      for (const [file, text] of Object.entries(files)) write(file, text);
      git('add', '-A'); git('commit', '-q', '-m', 'Change');
      return git('rev-parse', 'HEAD');
    });
    const sha = shas.at(-1)!;
    const live = template(oldKey); scenario.live?.(live);
    const inputs: Record<string, string | null> = {
      'infrastructure-plan.json': JSON.stringify({ schemaVersion: 1, sourceSha: sha, repositoryId, code: { key: newKey }, stacks: [
        { name: 'ObsidianWorkflowStorage', operation: 'update', arn: 'storage', hasChanges: scenario.storageChanged ?? false },
        { name: 'ObsidianMcp', operation: 'update', arn: changeSetArn, hasChanges: true }] }),
      'infrastructure-plan/ObsidianMcp.change-set.json': JSON.stringify({ ChangeSetId: changeSetArn, Description: `repo=${repositoryId} sha=${sha} operation=update`,
        Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE', Changes: scenario.changes ?? packageChanges(), ...scenario.changeSet }),
      'cdk.out/ObsidianMcp.template.json': JSON.stringify(template(newKey)),
      ...scenario.files,
    };
    for (const [file, text] of Object.entries(inputs)) if (text !== null) write(file, text);
    // Newest first, as GitHub lists them.
    const runs = (scenario.runs ?? [{ commit: 0, apply: 'success' }]).map((run, index) => ({ id: index + 1, head_sha: shas[run.commit]!, apply: run.apply })).reverse();
    const environment = { deployment_branch_policy: { custom_branch_policies: true }, protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'owner' } }] }] };
    fs.mkdirSync(path.join(dir, 'stubs'));
    const stub = (tool: string, body: string) => fs.writeFileSync(path.join(dir, 'stubs', tool), `#!/usr/bin/env node\nconst args = process.argv.slice(2);\n${body}`, { mode: 0o700 });
    stub('aws', `if (args[1] !== 'get-template' || args[args.indexOf('--stack-name') + 1] !== 'ObsidianMcp') process.exit(90);
      console.log(${JSON.stringify(scenario.aws ?? JSON.stringify(live))});`);
    stub('gh', `const endpoint = args[1], runs = ${JSON.stringify(runs)};
      const respond = value => { console.log(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(0); };
      if (endpoint.endsWith('/git/ref/heads/main')) respond(${JSON.stringify(sha)});
      if (endpoint.includes('/deployment-branch-policies')) respond({ total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] });
      if (endpoint.endsWith('/environments/production-auto')) respond(${JSON.stringify(scenario.environment ?? environment)});
      if (endpoint.includes('/environments/')) respond(${JSON.stringify(environment)});
      if (endpoint.includes('/actions/workflows/plan-and-apply.yml/runs?')) {
        const query = new URLSearchParams(endpoint.split('?')[1]);
        if (query.get('branch') !== 'main' || query.get('event') !== 'workflow_run') process.exit(91);
        respond(${JSON.stringify(scenario.runsResponse ?? null)} ?? { workflow_runs: runs });
      }
      const run = runs.find(run => endpoint.includes('/actions/runs/' + run.id + '/jobs?'));
      if (run) respond({ jobs: [{ name: 'plan', conclusion: 'success' }, { name: 'apply', conclusion: run.apply }] });
      process.exit(92);`);
    const [output, summary] = [path.join(dir, 'output'), path.join(dir, 'summary')];
    // A failing decision script rejects here.
    await promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), path.resolve('bin/decide-deployment.ts')], { cwd: dir, timeout: 25_000, env: {
      ...process.env, PATH: `${path.join(dir, 'stubs')}:${process.env.PATH}`, SOURCE_SHA: sha, GITHUB_REPOSITORY: 'owner/repo', GITHUB_REPOSITORY_OWNER: 'owner',
      GITHUB_REPOSITORY_ID: repositoryId, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } });
    return { output: fs.readFileSync(output, 'utf8'), summary: fs.readFileSync(summary, 'utf8'), shas };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const requiresApproval = async (scenario: Scenario, ...named: string[]) => {
  const { output, summary } = await decide(scenario);
  expect(output).toBe('environment=production\n');
  expect(summary).toContain('## Approval required');
  for (const text of named) expect(summary).toContain(text);
  return summary;
};

describe('the decision to deploy without approval', { timeout: 30_000, concurrent: true }, () => {
  it('deploys practice text, documentation and tests automatically', async () => {
    const { output, summary, shas } = await decide({ commits: [{ [bundle]: 'v1', 'workflows/practice-adapter.md': 'v1' }, { 'docs/new.md': 'text', 'test/new.test.ts': 'text' }] });
    expect(output).toBe('environment=production-auto\n');
    expect(summary).toContain('## Automatic deployment');
    expect(summary).toContain(shas[0]);
  });
  it('accepts a plan without the integration and a live template returned as text', async () => {
    expect((await decide({ changes: packageChanges().slice(0, 2), aws: JSON.stringify(JSON.stringify(template(oldKey))) })).output).toBe('environment=production-auto\n');
  });

  it.each(['src/runtime.ts', '.github/workflows/ci.yml', 'bin/deployment-policy.ts', 'package-lock.json', 'workflows/new.md', 'docs.ts'])('requires approval when %s also changed', async file => {
    const summary = await requiresApproval({ commits: [{ [bundle]: 'v1', [file]: 'v1' }] }, `\`${file}\``);
    expect(summary).not.toContain(`\`${bundle}\``);
  });
  it('names both sides of a move into an allowed folder', async () => {
    await requiresApproval({ commits: [{ [bundle]: 'v1', 'src/runtime.ts': null, 'docs/runtime.ts': 'v0' }] }, '`src/runtime.ts`');
  });
  it('requires approval when no practice text explains the plan', async () => {
    await requiresApproval({ commits: [{ 'docs/practice.md': 'v1' }] }, `\`${bundle}\` was not updated`);
  });
  it.each(['failure', 'skipped'] as const)('still counts a server change whose deployment ended as %s', async apply => {
    const summary = await requiresApproval({ commits: [{ 'src/runtime.ts': 'v1' }, { [bundle]: 'v1' }], runs: [{ commit: 0, apply: 'success' }, { commit: 1, apply }] }, '`src/runtime.ts`');
    expect(summary).toContain('Files outside the practice-rule allowlist');
  });
  it('compares with the newest deployed commit', async () => {
    const { output, summary, shas } = await decide({ commits: [{ 'src/runtime.ts': 'v1' }, { [bundle]: 'v1' }], runs: [{ commit: 0, apply: 'success' }, { commit: 1, apply: 'success' }] });
    expect(output).toBe('environment=production-auto\n');
    expect(summary).toContain(shas[1]);
  });
  it.each([
    { name: 'no run applied', scenario: { runs: [{ commit: 0, apply: 'failure' as const }] } },
    { name: 'no runs', scenario: { runs: [] } },
    { name: 'an unreadable response', scenario: { runsResponse: 'invalid' } },
    { name: 'a commit missing from history', scenario: { runsResponse: { workflow_runs: [{ id: 1, head_sha: 'b'.repeat(40) }] } } },
  ])('requires approval when the deployed commit is unknown: $name', async ({ scenario }) => {
    await requiresApproval(scenario, 'The last deployed commit is unknown.');
  });

  it.each([
    { name: 'an IAM change', change: modify('RuntimeRole', 'AWS::IAM::Role', 'Policies'), named: 'Modify RuntimeRole (AWS' },
    { name: 'an environment variable', change: modify('McpFunction', 'AWS::Lambda::Function', 'Environment'), named: 'Environment' },
    { name: 'an added resource', change: { Type: 'Resource', ResourceChange: { ...modify('Extra', 'AWS::S3::Bucket', 'Name').ResourceChange, Action: 'Add' } }, named: 'Add Extra' },
    { name: 'a removed resource', change: { Type: 'Resource', ResourceChange: { ...modify('Extra', 'AWS::S3::Bucket', 'Name').ResourceChange, Action: 'Remove' } }, named: 'Remove Extra' },
    { name: 'a replacement', change: { Type: 'Resource', ResourceChange: { ...modify('McpFunction', 'AWS::Lambda::Function', 'Code').ResourceChange, Replacement: 'Conditional' } }, named: 'replacement Conditional' },
    { name: 'a direct integration change', change: modify('McpIntegration', 'AWS::ApiGatewayV2::Integration', 'IntegrationUri'), named: 'McpIntegration' },
    { name: 'a tag change', change: { Type: 'Resource', ResourceChange: { ...modify('McpFunction', 'AWS::Lambda::Function', 'Code').ResourceChange, Scope: ['Properties', 'Tags'] } }, named: 'McpFunction' },
  ])('requires approval for $name in the plan', async ({ change, named }) => {
    await requiresApproval({ changes: [...packageChanges(), change] }, 'changes other than the function package', named);
  });
  it('requires approval when the plan does not update both functions', async () => {
    await requiresApproval({ changes: packageChanges().slice(0, 1) }, 'does not update the package of `IndexerFunction`');
  });
  it('requires approval when storage would change', async () => {
    await requiresApproval({ storageChanged: true }, 'ObsidianWorkflowStorage');
  });
  it.each([
    { named: '`McpFunction.Environment`', live: (value: ReturnType<typeof template>) => { value.Resources.McpFunction!.Properties.Environment = {}; } },
    { named: '`McpIntegration`', live: (value: ReturnType<typeof template>) => { delete value.Resources.McpIntegration; } },
    { named: '`Outputs`', live: (value: ReturnType<typeof template>) => { value.Outputs.McpEndpoint.Value = 'other'; } },
  ])('compares the whole deployed template and names $named', async ({ named, live }) => {
    await requiresApproval({ live }, 'beyond the function package', named);
  });
  it.each<{ name: string; scenario: Scenario }>([
    { name: 'a missing change set', scenario: { files: { 'infrastructure-plan/ObsidianMcp.change-set.json': null } } },
    { name: 'an invalid change set', scenario: { files: { 'infrastructure-plan/ObsidianMcp.change-set.json': '{' } } },
    { name: 'a truncated change set', scenario: { changeSet: { NextToken: 'more' } } },
    { name: 'another change set', scenario: { changeSet: { ChangeSetId: 'other' } } },
    { name: 'another revision', scenario: { changeSet: { Description: 'other' } } },
    { name: 'a missing plan', scenario: { files: { 'infrastructure-plan.json': null } } },
    { name: 'an unreadable live template', scenario: { aws: 'Resources:' } },
  ])('requires approval for $name', async ({ scenario }) => {
    await requiresApproval(scenario, 'The saved plan could not be read');
  });
  it.each([{ message: 'Not Found' }, { deployment_branch_policy: null, protection_rules: [] }])('requires approval until the automatic environment is limited to main (%o)', async environment => {
    await requiresApproval({ environment }, 'production-auto environment could not be confirmed');
  });

  it('allows only existing practice texts and rejects malformed diff output', () => {
    expect([...allowedFiles].sort()).toEqual(fs.readdirSync('workflows').map(name => `workflows/${name}`).sort());
    for (const output of ['M', 'M\0', 'M\0a']) expect(() => parseChangedFiles(output)).toThrow();
    expect(parseChangedFiles('')).toEqual([]);
  });
});
