import test from 'node:test';
import assert from 'node:assert/strict';
import { createPortalAccountClient, portalUserFromRow } from '../lib/portalAccountClient';

const safe = { id: 'u-fixture', username: 'fixture@YMT', role: 'tutor', branchId: 'main', full_name: 'Fixture', tutor_id: 'T1', teaching_rate: 0, admin_rate: 0 };
const invite = { invite: { branch_id: 'main', role: 'tutor', expires_at: null }, branch: { id: 'main', name: 'Main', type: 'main' } };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('verified invite only accepts server branch/role and never returns private invite metadata', async () => {
  let url = ''; let options: RequestInit | undefined;
  const api = createPortalAccountClient(async (input, init) => { url = String(input); options = init; return response({ ...invite, invite: { ...invite.invite, token: 'secret', created_by: 'admin' }, password: 'secret' }); });
  const controller = new AbortController();
  assert.deepEqual(await api.invite('token&branch=evil', controller.signal), invite);
  assert.equal(url, '/api/portal/v1/invite?token=token%26branch%3Devil');
  assert.equal(options?.credentials, 'same-origin'); assert.equal(options?.cache, 'no-store'); assert.equal(options?.signal, controller.signal);
  for (const malformed of [null, { ...invite, invite: { ...invite.invite, role: 'master' } }, { ...invite, branch: { ...invite.branch, id: 'other' } }, { ...invite, invite: { ...invite.invite, expires_at: 'invalid' } }]) {
    await assert.rejects(createPortalAccountClient(async () => response(malformed)).invite('token'));
  }
});

test('registration sends plaintext only to the server allowlist and projects a credential-free user', async () => {
  let calls = 0;
  const api = createPortalAccountClient(async (url, options) => {
    calls++; assert.equal(url, '/api/portal/v1/register'); assert.equal(options?.method, 'POST');
    assert.equal(options?.credentials, 'same-origin'); assert.ok(options?.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(String(options?.body)), { inviteToken: 'stored-invite', user: { id: 'u-fixture', username: 'fixture@YMT', password: 'raw secret', full_name: 'Fixture' } });
    return response({ user: { ...safe, password: '$2b$privatehash', token_sha256: 'secret', phone: 'private' }, token: 'should-not-be-a-session' });
  });
  const result = await api.register('stored-invite', { id: 'u-fixture', username: 'fixture@YMT', password: 'raw secret', full_name: 'Fixture', role: 'master', branchId: 'evil', phone: '123' } as any);
  assert.equal(result.id, safe.id); assert.equal(result.teachingRate, 0);
  assert.doesNotMatch(JSON.stringify(result), /password|privatehash|token|phone/); assert.equal(calls, 1);
});

test('registration does not accept mismatched ID/role or automatically retry unknown responses', async () => {
  const input = { id: safe.id, username: safe.username, password: 'raw secret', full_name: 'Fixture' };
  for (const body of [{ user: { ...safe, id: 'another' } }, { user: { ...safe, role: 'master' } }, { user: null }]) {
    await assert.rejects(createPortalAccountClient(async () => response(body)).register('invite', input));
  }
  let calls = 0;
  await assert.rejects(createPortalAccountClient(async () => { calls++; throw new Error('private transport URL'); }).register('invite', input), /未能確認伺服器回應/);
  assert.equal(calls, 1);
});

test('public-course users request has course scope and strips role, contact, rates and SCRC', async () => {
  const api = createPortalAccountClient(async url => {
    assert.equal(url, '/api/portal/v1/public-course-users?courseId=course%26one');
    return response({ users: [{ ...safe, scrc_url: 'private document', email: 'private email' }] });
  });
  assert.deepEqual(await api.publicCourseUsers('course&one'), [{ id: safe.id, username: safe.username, full_name: safe.full_name }]);
  for (const body of [{}, { users: null }, { users: [{ ...safe }, { ...safe }] }]) await assert.rejects(createPortalAccountClient(async () => response(body)).publicCourseUsers('course'));
});

test('non-2xx and malformed responses never become success or false empty lists', async () => {
  await assert.rejects(createPortalAccountClient(async () => response({ error: { message: '邀請已使用' } }, 409)).invite('token'), /邀請已使用/);
  await assert.rejects(createPortalAccountClient(async () => new Response('<html>Proxy error</html>', { status: 502 })).publicCourseUsers('course'));
  assert.throws(() => portalUserFromRow({ ...safe, role: 'unknown' }));
});
