import { CfnOutput, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { CfnApi, CfnIntegration, CfnRoute, CfnStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { CfnManagedLoginBranding, CfnUserPoolClient, CfnUserPoolGroup, CfnUserPoolResourceServer, type CfnUserPool, type CfnUserPoolDomain } from 'aws-cdk-lib/aws-cognito';
import { CfnFunction, CfnPermission } from 'aws-cdk-lib/aws-lambda';
import { CfnLogGroup } from 'aws-cdk-lib/aws-logs';
import type { CfnBucket } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { runtimeOptionsSchema, vaultWritesEnabled } from '../src/config.js';
import type { CodeBundle } from '../bin/runtime-package.js';
import { mcpDeploymentSchema, type McpDeploymentConfig } from './mcp-permissions.js';
import { addMetadataSearch } from './metadata-search.js';
import { addPracticeIndex } from './practice-index.js';

export const mcpAppSchema = runtimeOptionsSchema.extend({ notePrefix: mcpDeploymentSchema.shape.notePrefix });
export type McpApplication = { options: ReturnType<typeof mcpAppSchema.parse>; code: CodeBundle; noteBucket: string };

export function addMcpRuntime(scope: Construct, deployment: McpDeploymentConfig, application: McpApplication,
  pool: CfnUserPool, domain: CfnUserPoolDomain, bucket: CfnBucket, logDays: number) {
  const stack = Stack.of(scope);
  // Admit metadata/handshake bursts within the Lambda concurrency budget.
  const requestBurstCapacity = 10;
  const { notePrefix, ...rawOptions } = application.options;
  if (notePrefix !== deployment.notePrefix) throw Error('Runtime prefix must match the IAM boundary');
  const options = runtimeOptionsSchema.parse(rawOptions);
  // Previous runtimes use their bundled limits during a configuration-first rollout.
  const { claudeCallbackUrls, geminiCallbackUrls, limits, ...runtimeOptions } = options;
  if (options.metadataSearch !== (deployment.metadataSearch ?? false)) throw Error('Metadata search configuration must match the IAM boundary');
  const metadata = options.metadataSearch ? addMetadataSearch(scope) : undefined;
  if (options.practice.writesEnabled !== (deployment.practiceWrites ?? false)) throw Error('Practice write configuration must match the IAM boundary');
  if (options.journal.writesEnabled !== (deployment.journalWrites ?? false)) throw Error('Journal write configuration must match the IAM boundary');
  if (options.readingNotes.writesEnabled !== (deployment.readingNotesWrites ?? false)) throw Error('Reading notes write configuration must match the IAM boundary');
  if (options.readingChapter.writesEnabled !== (deployment.readingChapterWrites ?? false)) throw Error('Reading chapter write configuration must match the IAM boundary');
  const writes = vaultWritesEnabled(options);
  const ownerGroup = new CfnUserPoolGroup(scope, 'OwnersGroup', {
    userPoolId: pool.ref, groupName: options.ownerGroup,
    description: 'Authorized private Obsidian MCP users; membership is managed in Cognito',
  });
  ownerGroup.overrideLogicalId('OwnersGroup');
  // Preserve externally managed membership, but remove an empty group when its
  // first creation rolls back. No AWS role is assigned to group members.
  ownerGroup.applyRemovalPolicy(RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE);
  const api = new CfnApi(scope, 'McpApi', { name: deployment.apiName, protocolType: 'HTTP', tags: { Project: 'obsidian-mcp' } });
  api.overrideLogicalId('McpApi');
  const endpoint = `${api.attrApiEndpoint}/mcp`;
  const resourceServer = new CfnUserPoolResourceServer(scope, 'NotesResourceServer', {
    userPoolId: pool.ref, identifier: endpoint, name: 'Private Obsidian notes',
    scopes: [{ scopeName: 'read', scopeDescription: 'Read explicitly selected private Markdown notes' },
      ...(writes ? [{ scopeName: 'write', scopeDescription: 'Save confirmed practice data, Journal notes, reading notes and book chapter records only' }] : [])],
  });
  resourceServer.overrideLogicalId('NotesResourceServer');
  // Cognito binds custom scopes to the requested resource-server identifier.
  const scopeName = `${resourceServer.ref}/read`;
  const oauthResources: (CfnUserPoolClient | CfnManagedLoginBranding)[] = [];
  const addClient = (id: 'ChatGpt' | 'Claude' | 'Gemini', clientName: string, callbacks: string[]) => {
    const oauthEnabled = callbacks.length > 0;
    const client = new CfnUserPoolClient(scope, `${id}Client`, {
      userPoolId: pool.ref, clientName, generateSecret: true,
      allowedOAuthFlowsUserPoolClient: oauthEnabled,
      // Permit the OIDC scopes advertised by native Cognito discovery.
      ...(oauthEnabled ? { allowedOAuthFlows: ['code'], allowedOAuthScopes: ['openid', 'email', 'phone', 'profile', scopeName, ...(writes ? [`${resourceServer.ref}/write`] : [])], callbackUrLs: callbacks } : {}),
      supportedIdentityProviders: ['COGNITO'], explicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'],
      accessTokenValidity: 15, idTokenValidity: 15, refreshTokenValidity: 7,
      tokenValidityUnits: { accessToken: 'minutes', idToken: 'minutes', refreshToken: 'days' },
      enableTokenRevocation: true, preventUserExistenceErrors: 'ENABLED',
      // Cognito can reject code exchange if an enabled OIDC scope cannot read its claims.
      readAttributes: ['email', 'email_verified', 'phone_number', 'phone_number_verified'], writeAttributes: ['email'],
    });
    client.overrideLogicalId(`${id}Client`); client.addResourceDependency(resourceServer);
    const branding = new CfnManagedLoginBranding(scope, `${id}LoginBranding`, { userPoolId: pool.ref, clientId: client.ref, useCognitoProvidedValues: true });
    branding.overrideLogicalId(`${id}LoginBranding`); branding.addResourceDependency(domain);
    oauthResources.push(client, branding);
    new CfnOutput(scope, `${id}ClientId`, { value: client.ref });
    return client;
  };
  const chatGptClient = addClient('ChatGpt', 'obsidian-chatgpt', options.callbackUrls);
  const claudeClient = claudeCallbackUrls.length ? addClient('Claude', 'obsidian-claude', claudeCallbackUrls) : undefined;
  const geminiClient = geminiCallbackUrls.length ? addClient('Gemini', 'obsidian-gemini', geminiCallbackUrls) : undefined;
  const clientIds = [chatGptClient.ref, ...(claudeClient ? [claudeClient.ref] : []), ...(geminiClient ? [geminiClient.ref] : [])];
  const logs = new CfnLogGroup(scope, 'RuntimeLogs', { logGroupName: `/aws/lambda/${deployment.functionName}`, retentionInDays: logDays });
  logs.overrideLogicalId('RuntimeLogs');
  const runtime = new CfnFunction(scope, 'McpFunction', { functionName: deployment.functionName,
    runtime: 'nodejs24.x', handler: 'index.handler', architectures: ['x86_64'], memorySize: 512, timeout: 10,
    role: `arn:${stack.partition}:iam::${stack.account}:role/${deployment.runtimeRoleName}`, reservedConcurrentExecutions: requestBurstCapacity,
    code: { s3Bucket: bucket.ref, s3Key: application.code.key },
    environment: { variables: {
      NOTE_BUCKET: application.noteBucket,
      NOTE_PREFIX: deployment.notePrefix, OAUTH_ISSUER: `https://cognito-idp.${stack.region}.amazonaws.com/${pool.ref}`,
      OAUTH_CLIENT_ID: chatGptClient.ref, OAUTH_CLIENT_IDS: JSON.stringify(clientIds),
      OAUTH_SCOPE: scopeName, MCP_RESOURCE: endpoint, MCP_OPTIONS: JSON.stringify(runtimeOptions), MCP_LIMITS: JSON.stringify(limits),
    } }, tags: [{ key: 'Project', value: 'obsidian-mcp' }],
  });
  runtime.overrideLogicalId('McpFunction'); runtime.addResourceDependency(logs); runtime.addResourceDependency(ownerGroup);
  if (metadata) { runtime.addResourceDependency(metadata.catalog); runtime.addResourceDependency(metadata.workgroup); }
  const integration = new CfnIntegration(scope, 'McpIntegration', { apiId: api.ref, integrationType: 'AWS_PROXY', integrationUri: runtime.attrArn, payloadFormatVersion: '2.0', timeoutInMillis: 11000 });
  integration.overrideLogicalId('McpIntegration');
  const routes = [ ['McpRoute', 'ANY /mcp'], ['MetadataRoute', 'GET /.well-known/oauth-protected-resource'], ['MetadataPathRoute', 'GET /.well-known/oauth-protected-resource/mcp'] ].map(([id, key]) => {
    const route = new CfnRoute(scope, id!, { apiId: api.ref, routeKey: key!, authorizationType: 'NONE', target: `integrations/${integration.ref}` });
    route.overrideLogicalId(id!); return route;
  });
  const stage = new CfnStage(scope, 'McpStage', { apiId: api.ref, stageName: '$default', autoDeploy: true, tags: { Project: 'obsidian-mcp' }, defaultRouteSettings: { throttlingBurstLimit: requestBurstCapacity, throttlingRateLimit: 2 } });
  stage.overrideLogicalId('McpStage'); routes.forEach(route => stage.addResourceDependency(route));
  const permission = new CfnPermission(scope, 'ApiInvokePermission', { action: 'lambda:InvokeFunction', functionName: runtime.ref,
    principal: 'apigateway.amazonaws.com', sourceAccount: stack.account, sourceArn: `arn:${stack.partition}:execute-api:${stack.region}:${stack.account}:${api.ref}/*/*` });
  permission.overrideLogicalId('ApiInvokePermission');
  for (const resource of [resourceServer, ...oauthResources, api, logs, runtime, integration, ...routes, stage, permission]) {
    // Reconstructible runtime resources must roll back with a failed deployment.
    // The user pool/domain and code storage retain their separate protection.
    resource.applyRemovalPolicy(RemovalPolicy.DESTROY, { applyToUpdateReplacePolicy: true });
  }
  addPracticeIndex(scope, { noteBucket: application.noteBucket, notePrefix: deployment.notePrefix, codeBucket: bucket.ref, codeKey: application.code.key });
  new CfnOutput(scope, 'McpEndpoint', { value: endpoint });
  new CfnOutput(scope, 'NotesScope', { value: scopeName });
  new CfnOutput(scope, 'OwnerGroupName', { value: ownerGroup.ref });
}
