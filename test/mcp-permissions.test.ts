import { MCP_POOL_ARN_EXPORT, mcpResources } from '../infra/mcp-resources.js';
import fs from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { githubSchema, loadGitHubConfig, GitHubTrustStack } from '../infra/github-stack.js';
import { storageSchema } from '../infra/storage-config.js';
import { mcpDeploymentSchema } from '../infra/mcp-permissions.js';
import { INDEX_RESOURCES } from '../infra/practice-index-resources.js';

const storage = storageSchema.parse(JSON.parse(fs.readFileSync('config/storage.json', 'utf8')));
const config = loadGitHubConfig(storage.region);
const settings = mcpResources(storage, config.runtimeRoleName);
type Statement = { Action: string | string[]; Resource: unknown; Effect: string; Condition?: Record<string, Record<string, unknown>> };
function build(prefix = '', practiceWrites = false, journalWrites = false, readingNotesWrites = false, readingChapterWrites = false) {
  const stack = new GitHubTrustStack(new App(), 'Trust', storage, config, { ...settings, notePrefix: prefix, practiceWrites, journalWrites, readingNotesWrites, readingChapterWrites });
  const template = Template.fromStack(stack);
  const statements = (name: string): Statement[] => {
    const [id] = Object.entries(template.findResources('AWS::IAM::Role')).find(([, r]) => r.Properties.RoleName === name)!;
    return [...Object.values(template.findResources('AWS::IAM::Policy')), ...Object.values(template.findResources('AWS::IAM::ManagedPolicy'))]
      .filter(p => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === id))
      .flatMap(p => p.Properties.PolicyDocument.Statement);
  };
  return { stack, template, statements };
}
const actions = (s: Statement) => [s.Action].flat();

describe('MCP runtime permission boundary', () => {
  it.each(['', 'Knowledge/'])('permits only bounded child listings and read-only Vault objects under %j', prefix => {
    const { stack, statements } = build(prefix);
    const runtime = statements(settings.runtimeRoleName);
    expect(runtime.flatMap(actions).sort()).toEqual(['dynamodb:Query', 'logs:CreateLogStream', 'logs:PutLogEvents', 's3:GetObject', 's3:ListBucket']);
    expect(runtime.find(s => actions(s).includes('s3:ListBucket'))).toMatchObject({
      Resource: stack.resolve(`arn:${stack.partition}:s3:::${storage.buckets.vault.name}`),
      Condition: { StringLike: { 's3:prefix': [`${prefix}*`] }, StringEquals: { 's3:delimiter': '/' }, NumericLessThanEquals: { 's3:max-keys': 100 } },
    });
    expect(runtime.find(s => actions(s).includes('s3:GetObject'))!.Resource)
      .toEqual(stack.resolve(`arn:${stack.partition}:s3:::${storage.buckets.vault.name}/${prefix}*`));
    const logs = runtime.find(s => actions(s).includes('logs:PutLogEvents'))!;
    expect(logs.Resource).toEqual(stack.resolve(`arn:${stack.partition}:logs:${storage.region}:${storage.account}:log-group:/aws/lambda/${settings.functionName}:log-stream:*`));
  });
  it.each(['', 'Knowledge/'])('grants encrypted Journal writes only under Journal/ for prefix %j', prefix => {
    const { stack, statements } = build(prefix, false, true);
    const writes = statements(settings.runtimeRoleName).filter(s => actions(s).includes('s3:PutObject'));
    expect(writes).toEqual([{ Effect: 'Allow', Action: 's3:PutObject',
      Resource: stack.resolve(`arn:${stack.partition}:s3:::${storage.buckets.vault.name}/${prefix}Journal/*.md`),
      Condition: { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' } } }]);
    expect(statements(settings.runtimeRoleName).flatMap(actions)).not.toContain('s3:DeleteObject');
    expect(build(prefix).statements(settings.runtimeRoleName).flatMap(actions)).not.toContain('s3:PutObject');
  });
  it.each(['', 'Knowledge/'])('adds only encrypted Reading-Notes/ writes for reading notes under prefix %j', prefix => {
    const { stack, statements } = build(prefix, true, true, true);
    const without = build(prefix, true, true).statements(settings.runtimeRoleName).map(s => JSON.stringify(s));
    const runtime = statements(settings.runtimeRoleName);
    expect(runtime.filter(s => !without.includes(JSON.stringify(s)))).toEqual([{ Effect: 'Allow', Action: 's3:PutObject',
      Resource: stack.resolve(`arn:${stack.partition}:s3:::${storage.buckets.vault.name}/${prefix}Reading-Notes/*.md`),
      Condition: { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' } } }]);
    expect(runtime).toHaveLength(without.length + 1);
  });
  it.each(['', 'Knowledge/'])('adds only conditional, encrypted writes of a book\'s two files under prefix %j', prefix => {
    const { stack, statements } = build(prefix, true, true, true, true);
    const without = build(prefix, true, true, true).statements(settings.runtimeRoleName).map(s => JSON.stringify(s));
    const runtime = statements(settings.runtimeRoleName);
    const object = (path: string) => stack.resolve(`arn:${stack.partition}:s3:::${storage.buckets.vault.name}/${prefix}Learning/Books/${path}`);
    expect(runtime.filter(s => !without.includes(JSON.stringify(s)))).toEqual([
      { Effect: 'Allow', Action: 's3:PutObject', Resource: object('*/understanding.md'),
        Condition: { StringEquals: { 's3:if-none-match': '*', 's3:x-amz-server-side-encryption': 'AES256' } } },
      { Effect: 'Allow', Action: 's3:PutObject', Resource: [object('*/understanding.md'), object('*/meta.md')],
        Condition: { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' }, Null: { 's3:if-match': 'false' } } },
      // IAM `*` also matches `/`, so files below a book's own folder are denied again.
      { Effect: 'Deny', Action: 's3:PutObject', Resource: [object('*/*/understanding.md'), object('*/*/meta.md')] },
    ]);
    expect(runtime).toHaveLength(without.length + 3);
  });
  it('keeps note access out of every CI role and the CloudFormation role', () => {
    const { statements } = build();
    for (const name of [config.planRoleName, config.deployRoleName, config.autoDeployRoleName, config.mcpExecutionRoleName]) {
      for (const statement of statements(name).filter(s => actions(s).some(a => a === 's3:GetObject' || a === 's3:PutObject'))) {
        expect(JSON.stringify(statement.Resource)).toContain(settings.codeBucketName);
        expect(JSON.stringify(statement.Resource)).not.toContain(storage.buckets.vault.name);
        expect(JSON.stringify(statement.Resource)).not.toContain(storage.buckets.library.name);
      }
      expect(statements(name).flatMap(actions)).not.toContain('iam:PutRolePolicy');
      expect(statements(name).flatMap(actions)).not.toContain('iam:CreateRole');
    }
  });
  it('allows approval-side code uploads only to the release prefix with encryption and conditional creation', () => {
    const { stack, statements } = build();
    const put = statements(config.deployRoleName).filter(s => actions(s).includes('s3:PutObject'));
    expect(put).toHaveLength(1);
    expect(put[0]).toMatchObject({ Resource: stack.resolve(`arn:${stack.partition}:s3:::${settings.codeBucketName}/releases/*`),
      Condition: { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256', 's3:if-none-match': '*' } } });
    expect(statements(config.planRoleName).flatMap(actions)).not.toContain('s3:PutObject');
  });
  it('allows only Deploy to verify the named function configuration without downloading code', () => {
    const { stack, statements } = build();
    const lambda = statements(config.deployRoleName).filter(s => actions(s).some(a => a.startsWith('lambda:')));
    expect(lambda).toEqual([{
      Action: 'lambda:GetFunctionConfiguration',
      Effect: 'Allow',
      Resource: stack.resolve(`arn:${stack.partition}:lambda:${storage.region}:${storage.account}:function:${settings.functionName}`),
    }]);
    expect(statements(config.planRoleName).flatMap(actions).filter(a => a.startsWith('lambda:'))).toEqual([]);
  });
  it('pins Cognito, constrains API ownership, and passes only the named Lambda roles', () => {
    const { template, statements } = build();
    const execution = statements(config.mcpExecutionRoleName);
    expect(execution.flatMap(actions)).not.toContain('cognito-idp:CreateUserPool');
    for (const s of execution.filter(s => actions(s).some(a => a.startsWith('cognito-idp:') && a !== 'cognito-idp:DescribeUserPoolDomain'))) {
      expect(s.Resource).toEqual({ 'Fn::ImportValue': MCP_POOL_ARN_EXPORT });
    }
    const apiCreate = execution.find(s => s.Condition?.StringEquals?.['apigateway:Request/ApiName']);
    expect(apiCreate?.Condition?.StringEquals).toEqual({ 'aws:RequestTag/Project': 'obsidian-mcp', 'apigateway:Request/ApiName': settings.apiName });
    const roleId = (name: string) => Object.entries(template.findResources('AWS::IAM::Role')).find(([, r]) => r.Properties.RoleName === name)![0];
    const pass = execution.filter(s => actions(s).includes('iam:PassRole'));
    expect(pass).toEqual([settings.runtimeRoleName, INDEX_RESOURCES.roleName].map(name => ({ Action: 'iam:PassRole', Effect: 'Allow',
      Resource: { 'Fn::GetAtt': [roleId(name), 'Arn'] }, Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } } })));
    for (const policy of Object.values(template.findResources('AWS::IAM::Policy'))) {
      for (const s of policy.Properties.PolicyDocument.Statement as Statement[]) expect(actions(s)).not.toContain('*');
    }
  });
  it('creates only the IAM prerequisite, without changing the application or storage stacks', () => {
    const { template } = build();
    template.resourceCountIs('AWS::Lambda::Function', 0);
    template.resourceCountIs('AWS::S3::Bucket', 0);
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 0);
    for (const role of Object.values(template.findResources('AWS::IAM::Role'))) expect(role.Properties.ManagedPolicyArns).toBeUndefined();
  });
  it('permits the native stage tag-on-create check only on regional stage collections with the project request tag', () => {
    const { stack, statements } = build();
    const tagging = statements(config.mcpExecutionRoleName)
      .filter(s => s.Effect === 'Allow' && actions(s).includes('apigateway:TagResource'));
    expect(tagging).toEqual([{
      Effect: 'Allow', Action: 'apigateway:TagResource',
      Resource: stack.resolve(`arn:${stack.partition}:apigateway:${storage.region}::/apis/*/stages`),
      Condition: { StringEquals: { 'aws:RequestedRegion': storage.region, 'aws:RequestTag/Project': 'obsidian-mcp' } },
    }]);
    for (const name of [config.planRoleName, config.deployRoleName, config.autoDeployRoleName, settings.runtimeRoleName, config.codeRetentionRoleName]) {
      expect(statements(name).flatMap(actions)).not.toContain('apigateway:TagResource');
    }
    const ownershipDeny = statements(config.mcpExecutionRoleName)
      .find(s => s.Effect === 'Deny' && actions(s).includes('apigateway:TagResource'));
    expect(ownershipDeny).toMatchObject({
      Condition: { StringNotEquals: { 'aws:RequestTag/Project': 'obsidian-mcp' }, Null: { 'aws:RequestTag/Project': 'false' } },
    });
  });
  it('supports the native log-group read handler without allowing log-body reads or policy writes', () => {
    const { stack, statements } = build();
    const execution = statements(config.mcpExecutionRoleName);
    const metadata = execution.find(s => actions(s).includes('logs:DescribeIndexPolicies'));
    expect(metadata).toEqual({
      Effect: 'Allow', Action: ['logs:DescribeLogGroups', 'logs:DescribeIndexPolicies', 'logs:DescribeResourcePolicies'],
      Resource: '*', Condition: { StringEquals: { 'aws:RequestedRegion': storage.region } },
    });
    const protection = execution.filter(s => actions(s).includes('logs:GetDataProtectionPolicy'));
    const group = `arn:${stack.partition}:logs:${storage.region}:${storage.account}:log-group:/aws/lambda/${settings.functionName}`;
    const indexGroup = `arn:${stack.partition}:logs:${storage.region}:${storage.account}:log-group:/aws/lambda/${INDEX_RESOURCES.functionName}`;
    expect(protection.map(s => s.Resource)).toEqual([stack.resolve([group, `${group}:*`]), stack.resolve([indexGroup, `${indexGroup}:*`])]);
    for (const action of ['logs:GetLogEvents', 'logs:FilterLogEvents', 'logs:StartQuery', 'logs:PutIndexPolicy', 'logs:PutResourcePolicy', 'logs:PutDataProtectionPolicy']) {
      expect(execution.flatMap(actions)).not.toContain(action);
    }
    for (const name of [config.planRoleName, config.deployRoleName, config.autoDeployRoleName, settings.runtimeRoleName, config.codeRetentionRoleName]) {
      for (const action of ['logs:DescribeIndexPolicies', 'logs:DescribeResourcePolicies', 'logs:GetDataProtectionPolicy']) {
        expect(statements(name).flatMap(actions)).not.toContain(action);
      }
    }
  });
  it('allows native rollback to delete only the named functions and log groups', () => {
    const { stack, statements } = build();
    const execution = statements(config.mcpExecutionRoleName);
    const names = [settings.functionName, INDEX_RESOURCES.functionName];
    expect(execution.filter(s => actions(s).includes('lambda:DeleteFunction')).map(s => s.Resource))
      .toEqual(names.map(name => stack.resolve(`arn:${stack.partition}:lambda:${storage.region}:${storage.account}:function:${name}`)));
    const group = (name: string) => `arn:${stack.partition}:logs:${storage.region}:${storage.account}:log-group:/aws/lambda/${name}`;
    expect(execution.filter(s => actions(s).includes('logs:DeleteLogGroup')).map(s => s.Resource))
      .toEqual(names.map(name => stack.resolve([group(name), `${group(name)}:*`])));
    for (const name of [config.planRoleName, config.deployRoleName, config.autoDeployRoleName, settings.runtimeRoleName, config.codeRetentionRoleName]) {
      expect(statements(name).flatMap(actions)).not.toContain('lambda:DeleteFunction');
      expect(statements(name).flatMap(actions)).not.toContain('logs:DeleteLogGroup');
    }
  });
  it('isolates recurring retention from deployment and both private note buckets', () => {
    const { stack, statements } = build();
    const cleanup = statements(config.codeRetentionRoleName);
    const bucket = stack.resolve(`arn:${stack.partition}:s3:::${settings.codeBucketName}`);
    expect(cleanup.flatMap(actions).sort()).toEqual([
      'cloudformation:DescribeStacks', 'cloudformation:GetTemplate', 'lambda:GetFunctionConfiguration',
      's3:DeleteObjectVersion', 's3:GetObjectTagging', 's3:GetObjectVersionTagging',
      's3:ListBucketVersions', 's3:PutObjectTagging', 's3:PutObjectVersionTagging', 'ssm:GetParameter',
    ]);
    expect(cleanup.find(s => actions(s).includes('ssm:GetParameter'))?.Resource)
      .toEqual(stack.resolve(`arn:${stack.partition}:ssm:${storage.region}:${storage.account}:parameter/obsidian-mcp/prod/storage`));
    expect(cleanup.find(s => actions(s).includes('s3:ListBucketVersions'))).toMatchObject({
      Resource: bucket, Condition: { StringLike: { 's3:prefix': ['releases/*'] }, NumericLessThanEquals: { 's3:max-keys': 1000 } },
    });
    for (const s of cleanup.filter(s => actions(s).some(a => a.startsWith('s3:') && a !== 's3:ListBucketVersions'))) {
      expect(s.Resource).toEqual(stack.resolve(`arn:${stack.partition}:s3:::${settings.codeBucketName}/releases/*`));
    }
    expect(cleanup.find(s => actions(s).includes('cloudformation:GetTemplate'))?.Resource)
      .toEqual(stack.resolve(`arn:${stack.partition}:cloudformation:${storage.region}:${storage.account}:stack/ObsidianMcp/*`));
    expect(cleanup.find(s => actions(s).includes('lambda:GetFunctionConfiguration'))?.Resource)
      .toEqual(stack.resolve(`arn:${stack.partition}:lambda:${storage.region}:${storage.account}:function:${settings.functionName}`));
    expect(statements(config.deployRoleName).flatMap(actions)).not.toContain('s3:DeleteObjectVersion');
    expect(statements(config.planRoleName).flatMap(actions)).not.toContain('s3:PutObjectTagging');
    expect(statements(config.mcpExecutionRoleName).find(s => actions(s).includes('s3:PutLifecycleConfiguration'))?.Resource).toEqual(bucket);
  });
  it.each(['../', 'Notes/../', '/Notes/', 'Notes/*/', 'Notes/?/', 'Notes\\Folder/', 'Notes/\n/'])('rejects a nonliteral or escaping prefix %j', notePrefix => {
    expect(mcpDeploymentSchema.safeParse({ ...settings, notePrefix }).success).toBe(false);
  });
  it('keeps generated resource IDs out of GitHub configuration', () => {
    expect(githubSchema.safeParse({ ...config, mcpUserPoolId: 'us-east-1_Manual' }).success).toBe(false);
  });
});

it('limits optional practice saves to encrypted conditional writes on practice data only', () => {
  const { stack, statements } = build('Knowledge/', true);
  const runtime = statements(settings.runtimeRoleName);
  const writes = runtime.filter(s => s.Effect === 'Allow' && actions(s).includes('s3:PutObject'));
  expect(writes).toHaveLength(2);
  for (const policy of writes) {
    for (const resource of [policy.Resource].flat() as unknown[]) {
      expect(JSON.stringify(resource)).toContain(storage.buckets.vault.name + '/Knowledge/Learning/Practice/');
      expect(JSON.stringify(resource)).not.toContain(storage.buckets.library.name);
    }
    expect(policy.Resource).toEqual(stack.resolve([
      'Review/Items/*.md', 'Algorithm/Patterns/*.md', 'Algorithm/Atoms/*.md', 'Algorithm/Log/*.md',
      'System-Design/Patterns/*.md', 'System-Design/Insights/*.md', 'System-Design/Log/*.md',
      'System-Design/Solutions/*/progress.md', 'System-Design/Solutions/*/*.excalidraw.md', 'System-Design/Blocks/Reviews/*/*.excalidraw.md',
      'System-Design/Profile.md', '.canvas-reviews/*.md',
    ].map(path => `arn:${stack.partition}:s3:::${storage.buckets.vault.name}/Knowledge/Learning/Practice/${path}`)));
    const resolveArn = (value: unknown): string => {
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object' && 'Ref' in value && value.Ref === 'AWS::Partition') return 'aws';
      const join = (value as { 'Fn::Join': [string, unknown[]] })['Fn::Join'];
      return join[1].map(resolveArn).join(join[0]);
    };
    const allowed = (key: string) => (policy.Resource as unknown[]).map(resolveArn).some(arn =>
      new RegExp('^' + arn.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('.*') + '$', 'u')
        .test(`arn:aws:s3:::${storage.buckets.vault.name}/Knowledge/Learning/Practice/System-Design/${key}`));
    expect(allowed('Profile.md')).toBe(true);
    expect(allowed('AGENTS.md')).toBe(false);
    expect(policy.Condition?.StringEquals?.['s3:x-amz-server-side-encryption']).toBe('AES256');
  }
  expect(writes.some(s => s.Condition?.StringEquals?.['s3:if-none-match'] === '*')).toBe(true);
  expect(writes.some(s => s.Condition?.Null?.['s3:if-match'] === 'false')).toBe(true);
  const denied = runtime.filter(s => s.Effect === 'Deny' && actions(s).includes('s3:PutObject'));
  expect(denied).toHaveLength(1);
  expect(denied[0]!.Resource).toEqual(stack.resolve(['AGENTS', 'CLAUDE', 'Guide', '00_index'].map(name =>
    `arn:${stack.partition}:s3:::${storage.buckets.vault.name}/Knowledge/Learning/Practice/*/${name}.md`)));
  expect(runtime.flatMap(actions)).not.toContain('s3:DeleteObject');
  for (const name of [config.planRoleName, config.deployRoleName, config.autoDeployRoleName, config.mcpExecutionRoleName]) {
    for (const policy of statements(name).filter(s => actions(s).includes('s3:PutObject'))) {
      expect(JSON.stringify(policy.Resource)).not.toContain(storage.buckets.vault.name);
    }
  }
});
