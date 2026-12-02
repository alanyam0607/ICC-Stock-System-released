import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createAgentKeyStore } from '../lib/agentKeyStore';
import { createAgentUserAccess } from '../lib/agentUserAccess';

test('Supabase client sends bounded conditional scope updates for existing and revised keys', async () => {
  // Use the actual client with an in-memory transport. It cannot call a live service.
  const user = {
    id: 'owner',
    username: 'fixture',
    full_name: 'Fixture',
    password: 'test-only-password',
    branchId: 'home',
    role: 'master',
  };
  let stored: any;
  const patches: { url: URL; body: Record<string, any> }[] = [];
  const database = createClient('https://example.invalid', 'test-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const table = url.pathname.split('/').at(-1);
        let rows: any[];
        if (table === 'users') rows = [user];
        else if (table === 'branches') rows = [{ id: 'home', name: 'HQ', type: 'main' }];
        else if (table === 'agent_access_keys') {
          if (init?.method === 'POST') stored = JSON.parse(String(init.body));
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body));
            patches.push({ url, body });
            stored = { ...stored, ...body };
          }
          rows = stored && !Number(url.searchParams.get('offset')) ? [stored] : [];
        } else throw Error('Unexpected fixture table');
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  });
  const userAccess = createAgentUserAccess({ database, signingSecret: Buffer.alloc(32, 1).toString('base64url') });
  const store = createAgentKeyStore({ database, userAccess });
  const session = await userAccess.login({ userId: user.id, password: user.password });
  const { key, token } = await store.create(session, {
    scopes: ['courses:read'],
    expiresInDays: 7,
    label: 'Mock',
  });
  const upgraded = await store.updateScopes(session, key.id, {
    scopes: session.availableScopes,
    expectedVersion: key.version,
  });
  assert.equal(upgraded.confirmed, true);
  assert.equal(patches[0].url.searchParams.get('grant_snapshot->>scope_revision'), 'is.null');
  assert.equal(patches[0].url.searchParams.get('scopes'), 'eq.{"courses:read"}');
  await store.updateScopes(session, key.id, { scopes: ['courses:read'], expectedVersion: upgraded.key.version });
  assert.equal(
    patches[1].url.searchParams.get('grant_snapshot->>scope_revision'),
    'eq.' + patches[0].body.grant_snapshot.scope_revision,
  );
  for (const { url, body } of patches) {
    assert.equal(url.searchParams.get('revoked_at'), 'is.null');
    assert.equal(url.searchParams.get('owner_id'), 'eq.owner');
    assert.equal(url.searchParams.get('id'), 'eq.' + key.id);
    assert.deepEqual(Object.keys(body).sort(), ['grant_snapshot', 'scopes']);
    for (const value of [token, stored.token_sha256, session.passwordFingerprint])
      assert.ok(!url.href.includes(value));
    assert.ok(url.href.length < 4096);
  }
  assert.deepEqual((await store.authenticate('Bearer ' + token)).scopes, ['courses:read']);
});
