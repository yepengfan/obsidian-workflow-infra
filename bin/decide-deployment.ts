import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { awsJson } from './code-deployment-state.js';
import { fileReasons, parseChangedFiles, planReasons } from './deployment-policy.js';

// Chooses the GitHub environment for Apply. Every failure adds a reason, and any
// reason selects `production`, whose required reviewer approves the deployment.
const automatic = 'production-auto';
const shaSchema = z.string().regex(/^[a-f0-9]{40}$/u);
const { SOURCE_SHA, GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...env } });
  if (result.error || result.status !== 0) throw Error(`${command} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout;
}
const github = (endpoint: string): unknown => JSON.parse(run('gh', ['api', `repos/${GITHUB_REPOSITORY}/${endpoint}`]));
const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

/**
 * The commit of the newest main run whose `apply` job succeeded. Run results
 * come from GitHub Actions itself; deployment records can be written by API.
 */
function deployedCommit(): string {
  const { workflow_runs: runs } = z.object({ workflow_runs: z.array(z.object({ id: z.number().int(), head_sha: shaSchema })) })
    .parse(github('actions/workflows/plan-and-apply.yml/runs?branch=main&event=workflow_run&status=completed&per_page=50'));
  for (const { id, head_sha: sha } of runs) {
    const { jobs } = z.object({ jobs: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })) })
      .parse(github(`actions/runs/${id}/jobs?filter=all&per_page=100`));
    if (jobs.some(job => job.name === 'apply' && job.conclusion === 'success')) return sha;
  }
  throw Error('No successful apply job in the last 50 deployment runs');
}

const reasons: string[] = [];
/** Records the reasons a check returns, or its failure as a reason. */
function check(failure: string, reasonsFor: () => string[]) {
  try { reasons.push(...reasonsFor()); } catch (error) {
    console.error(failure, error instanceof Error ? error.message : 'Unknown error');
    reasons.push(`${failure} See the job log.`);
  }
}

let deployed = '';
const sha = SOURCE_SHA ?? '';
check('The last deployed commit or the files changed since then could not be determined.', () => {
  shaSchema.parse(sha);
  const commit = deployedCommit();
  run('git', ['merge-base', '--is-ancestor', commit, sha]);
  const files = parseChangedFiles(run('git', ['diff', '--name-status', '--no-renames', '--no-ext-diff', '-z', commit, sha]));
  deployed = commit;
  return fileReasons(files);
});
check('The saved plan could not be read or is not in the expected form.', () => planReasons({
  plan: readJson('infrastructure-plan.json'),
  changeSet: readJson('infrastructure-plan/ObsidianMcp.change-set.json'),
  liveTemplate: awsJson(['cloudformation', 'get-template', '--stack-name', 'ObsidianMcp', '--template-stage', 'Original', '--query', 'TemplateBody']),
  reviewedTemplate: readJson('cdk.out/ObsidianMcp.template.json'),
}, { sha, repositoryId: GITHUB_REPOSITORY_ID ?? '' }));
check(`The current main revision or the main-only rule of the ${automatic} environment could not be confirmed (docs/github-actions.md).`, () => {
  run('bash', [fileURLToPath(new URL('./check-deployment-source.sh', import.meta.url))], { DEPLOYMENT_ENVIRONMENT: automatic });
  return [];
});

const since = deployed ? `Compared with the last deployed commit ${deployed}.` : 'The last deployed commit is unknown.';
appendFileSync(GITHUB_STEP_SUMMARY!, reasons.length ?
  `\n## Approval required\n\nThis deployment waits for the owner's approval because:\n\n${reasons.map(reason => `- ${reason}`).join('\n')}\n\n${since}\n` :
  `\n## Automatic deployment\n\nOnly practice rules changed, and the plan only replaces the function package in place. Apply starts without a second approval.\n\n${since}\n`);
appendFileSync(GITHUB_OUTPUT!, `environment=${reasons.length ? 'production' : automatic}\n`);
