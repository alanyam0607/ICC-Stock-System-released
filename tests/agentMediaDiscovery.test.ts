import test from 'node:test';
import assert from 'node:assert/strict';
import { agentDiscovery, agentOpenApi } from '../lib/agentOpenApi';
import { AGENT_SCOPES, type AgentPrincipal } from '../lib/agentTypes';

const receipt = '/me/expenses/receipt-upload';
const photo = '/course-sessions/{id}/photo-upload';
const principal: AgentPrincipal = {
  id: 'test-personal',
  ownerId: 'test-owner',
  ownerRole: 'tutor',
  branchIds: ['main'],
  userIds: ['test-owner'],
  scopes: [],
};

test('media discovery exposes only the matching opted-in personal operation, never broad or read-only access', () => {
  for (const [scopes, expected] of [
    [[], []],
    [['expenses:read', 'courses:read'], []],
    [['expenses:write'], [receipt]],
    [['progress:write'], [photo]],
    [
      ['expenses:write', 'progress:write'],
      [receipt, photo],
    ],
  ] as [AgentPrincipal['scopes'], string[]][]) {
    const discovery = agentDiscovery({ ...principal, scopes });
    const paths = discovery.operations
      .filter((operation) => operation.path.endsWith('-upload'))
      .map((operation) => operation.path);
    assert.deepEqual(paths.sort(), expected.sort());
    for (const path of [receipt, photo]) {
      assert.equal(Boolean(discovery.schema.paths[path]), expected.includes(path));
    }
  }
  const legacy = agentDiscovery({ ...principal, ownerId: undefined, scopes: [...AGENT_SCOPES] });
  assert.ok(!legacy.operations.some((operation) => operation.path.endsWith('-upload')));
  assert.equal(legacy.schema.paths[receipt], undefined);
  assert.equal(legacy.schema.paths[photo], undefined);
});

test('discovered media contract uses upload-specific headers and status, while business submission keeps its own contract', () => {
  const { schema } = agentDiscovery({ ...principal, scopes: ['expenses:write', 'progress:write'] });
  for (const path of [receipt, photo]) {
    const operation = (schema.paths[path] as any).post;
    assert.equal(operation['x-personal-key-only'], true);
    assert.deepEqual(operation.security, [{ AgentBearer: [] }]);
    assert.ok(operation.parameters.some((p: any) => p.name === 'X-Confirm-ImgBB' && p.required));
    for (const code of ['200', '201']) {
      assert.equal(operation.responses[code].content['application/json'].schema.properties.submitted.const, false);
    }
  }
  const expense = agentOpenApi.paths['/me/expenses'].post;
  assert.ok(expense.parameters.some((parameter) => parameter.name === 'Idempotency-Key'));
  assert.ok(!expense.parameters.some((parameter) => parameter.name === 'X-Confirm-ImgBB'));
  assert.equal(
    agentOpenApi.paths['/course-sessions/{id}/progress'].put.parameters.length,
    1,
    'Progress uses its existing compare-and-swap, not upload idempotency',
  );
});
