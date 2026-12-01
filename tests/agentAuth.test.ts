import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentAuthenticator } from '../lib/agentAuth';
import { AGENT_SCOPES, AgentApiError } from '../lib/agentTypes';

// Deliberately fixed fictional test credentials; never load a real environment value.
const token = `icc_agent_${Buffer.alloc(32, 1).toString('base64url')}`;
const otherToken = `icc_agent_${Buffer.alloc(32, 2).toString('base64url')}`;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const base = { id: 'test-agent', tokenSha256: digest(token), scopes: ['inventory:read'], branchIds: ['main'], userIds: ['fixture-user'], expiresAt: '2026-12-31T23:59:59.000Z' };
const now = Date.parse('2026-12-01T00:00:00Z');
const config = (overrides: Record<string, unknown> = {}) => JSON.stringify([{ ...base, ...overrides }]);
function expectError(fn: () => unknown, status: number, code: string) {
  assert.throws(fn, error => {
    assert.ok(error instanceof AgentApiError); assert.equal(error.status, status); assert.equal(error.code, code);
    assert.ok(!error.message.includes(token)); assert.ok(!error.message.includes(base.tokenSha256));
    return true;
  });
}

test('valid hashed token returns only configured scopes and identifiers, not secret material', () => {
  const auth = createAgentAuthenticator(config(), () => now);
  assert.equal(auth.configured, true);
  assert.deepEqual(auth.authenticate(`Bearer ${token}`), { id: base.id, scopes: base.scopes, branchIds: base.branchIds, userIds: base.userIds });
  assert.deepEqual(auth.authenticate(`bEaReR ${token}`), auth.authenticate(`Bearer ${token}`));
  expectError(() => auth.authenticate(`Bearer ${otherToken}`), 401, 'AGENT_UNAUTHORIZED');
});

test('missing, malformed and oversized config disables agent routes without throwing at creation', () => {
  for (const raw of [undefined, '', ' ', '{secret-invalid-config', 'null', '{}', '[]', '[null]', '[[]]', 'x'.repeat(65537)]) {
    const auth = createAgentAuthenticator(raw, () => now);
    assert.equal(auth.configured, false);
    expectError(() => auth.authenticate(`Bearer ${token}`), 503, 'AGENT_NOT_CONFIGURED');
  }
});

test('malformed config fails closed for the entire key list rather than silently skipping a bad grant', () => {
  for (const bad of [
    { tokenSha256: 'not-a-digest' }, { tokenSha256: 'a'.repeat(63) }, { id: '' }, { id: 'bad id' },
    { id: 'a'.repeat(65) }, { disabled: 'false' }, { unknown: 'secret-config-value' },
    { scopes: [] }, { scopes: ['inventory:write'] }, { scopes: ['inventory:read', 'inventory:read'] },
    { branchIds: ['*', 'main'] }, { userIds: ['fixture-user', 'fixture-user'] }, { userIds: [' newline\n'] },
    { branchIds: 'main' }, { branchIds: ['a'.repeat(129)] }, { userIds: Array.from({ length: 257 }, (_, i) => `u-${i}`) },
  ]) {
    const auth = createAgentAuthenticator(JSON.stringify([base, { ...base, id: 'other-id', tokenSha256: digest(otherToken), ...bad }]), () => now);
    assert.equal(auth.configured, false);
    expectError(() => auth.authenticate(`Bearer ${token}`), 503, 'AGENT_NOT_CONFIGURED');
  }
});

test('duplicate ids and digest reuse, including hex casing, disable configuration', () => {
  for (const second of [{ ...base, tokenSha256: digest(otherToken) }, { ...base, id: 'other-id' }, { ...base, id: 'other-id', tokenSha256: base.tokenSha256.toUpperCase() }]) {
    assert.equal(createAgentAuthenticator(JSON.stringify([base, second]), () => now).configured, false);
  }
});

test('twenty independent credentials are bounded and all authenticate; the twenty-first disables integration', () => {
  const tokens = Array.from({ length: 21 }, (_, i) => `icc_agent_${Buffer.alloc(32, i + 1).toString('base64url')}`);
  const entries = tokens.map((value, i) => ({ ...base, id: `agent-${i}`, tokenSha256: digest(value) }));
  const auth = createAgentAuthenticator(JSON.stringify(entries.slice(0, 20)), () => now);
  assert.equal(auth.configured, true);
  for (let i = 0; i < 20; i++) assert.equal(auth.authenticate(`Bearer ${tokens[i]}`).id, `agent-${i}`);
  assert.equal(createAgentAuthenticator(JSON.stringify(entries), () => now).configured, false);
});

test('expiry is mandatory, timezone-explicit and calendar-valid; no locale or normalized impossible dates', () => {
  for (const expiresAt of [undefined, null, '', '2026-12-31', '2026-12-31T23:59:59', '12/31/2026', '2026-02-29T00:00:00Z', '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-31T24:00:00Z', '2026-12-31T23:60:00Z', '2026-12-31T23:59:60Z', '2026-12-31T23:59:00+24:00']) {
    assert.equal(createAgentAuthenticator(config({ expiresAt }), () => now).configured, false, String(expiresAt));
  }
  assert.equal(createAgentAuthenticator(config({ expiresAt: '2028-02-29T12:00:00+08:00' }), () => now).configured, true);
});

test('exact expiry is denied, zero clock is respected, and expiry is checked on every request', () => {
  let clock = 0;
  const auth = createAgentAuthenticator(config({ expiresAt: '1970-01-01T00:00:01Z' }), () => clock);
  assert.equal(auth.authenticate(`Bearer ${token}`).id, base.id);
  clock = 999; assert.equal(auth.authenticate(`Bearer ${token}`).id, base.id);
  clock = 1000; expectError(() => auth.authenticate(`Bearer ${token}`), 401, 'AGENT_UNAUTHORIZED');
  clock = 1001; expectError(() => auth.authenticate(`Bearer ${token}`), 401, 'AGENT_UNAUTHORIZED');
});

test('disabled, expired and unknown tokens share the same sanitized unauthorized response', () => {
  for (const auth of [createAgentAuthenticator(config({ disabled: true }), () => now), createAgentAuthenticator(config({ expiresAt: '2025-01-01T00:00:00Z' }), () => now)]) {
    assert.equal(auth.configured, true);
    expectError(() => auth.authenticate(`Bearer ${token}`), 401, 'AGENT_UNAUTHORIZED');
  }
  expectError(() => createAgentAuthenticator(config(), () => now).authenticate(`Bearer ${otherToken}`), 401, 'AGENT_UNAUTHORIZED');
});

test('invalid headers, duplicate/comma values and noncanonical tokens never authenticate', () => {
  const auth = createAgentAuthenticator(config(), () => now);
  const encoded = Buffer.alloc(32, 0).toString('base64url');
  const noncanonicalToken = `icc_agent_${encoded.slice(0, -1)}B`;
  const noncanonicalAuth = createAgentAuthenticator(config({ tokenSha256: digest(noncanonicalToken) }), () => now);
  for (const value of [undefined, null, {}, [`Bearer ${token}`], token, `Basic ${token}`, ` Bearer ${token}`, `Bearer  ${token}`, `Bearer\t${token}`, `Bearer ${token} `, `Bearer ${token}\n`, `Bearer ${token}\r\nX-Test: injected`, `Bearer ${token}, Bearer ${token}`, `Bearer ${token}=`, `Bearer icc_agent_${'a'.repeat(42)}`, 'Bearer ' + 'x'.repeat(10000)]) {
    expectError(() => auth.authenticate(value), 401, 'AGENT_UNAUTHORIZED');
  }
  expectError(() => noncanonicalAuth.authenticate(`Bearer ${noncanonicalToken}`), 401, 'AGENT_UNAUTHORIZED');
});

test('principal mutation cannot escalate subsequent requests; explicit wildcards and empty deny-lists retain exact meaning', () => {
  const auth = createAgentAuthenticator(config(), () => now);
  const principal = auth.authenticate(`Bearer ${token}`);
  principal.scopes.push('progress:write'); principal.branchIds.push('*'); principal.userIds.splice(0); principal.id = 'changed';
  assert.deepEqual(auth.authenticate(`Bearer ${token}`), { id: base.id, scopes: base.scopes, branchIds: base.branchIds, userIds: base.userIds });
  const admin = createAgentAuthenticator(config({ scopes: [...AGENT_SCOPES], branchIds: ['*'], userIds: ['*'] }), () => now);
  assert.equal(admin.authenticate(`Bearer ${token}`).scopes.length, AGENT_SCOPES.length);
  const noAccess = createAgentAuthenticator(config({ branchIds: [], userIds: [] }), () => now).authenticate(`Bearer ${token}`);
  assert.deepEqual(noAccess.branchIds, []); assert.deepEqual(noAccess.userIds, []);
});

test('unavailable clock fails closed without leaking the thrown diagnostic', () => {
  for (const clock of [() => NaN, () => Infinity, () => { throw Error('sensitive clock diagnostic'); }]) {
    const auth = createAgentAuthenticator(config(), clock);
    expectError(() => auth.authenticate(`Bearer ${token}`), 503, 'AGENT_UNAVAILABLE');
  }
});
