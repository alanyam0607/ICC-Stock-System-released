// Isolated PostgreSQL regression. Synthetic data only; no network or production credentials.
// npm install --prefix tests/postgres; node --import tsx tests/postgres/check-application-actions.mjs
// Or: PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite node --import tsx tests/postgres/check-application-actions.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createMasterReview } from '../../lib/agentMasterReview.ts';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const KEY = '11111111-1111-4111-8111-111111111111';
const OTHER_KEY = '22222222-2222-4222-8222-222222222222';
const OWNER = 'qa-master';
const SCOPES = ['applications-review:read', 'applications-review:write'];
const GRANTS = {
  branchIds: ['main'],
  userIds: [OWNER],
  scopeGrants: Object.fromEntries(SCOPES.map((scope) => [scope, { branchIds: ['*'], userIds: ['*'] }])),
};
const RPC = 'public.agent_master_application_action(uuid,text,jsonb,text,text,text,jsonb,text)';
const passed = [];
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const run = async (name, fn) => {
  await fn();
  passed.push(name);
};
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read = async (recordId, branchId = 'branch-a', key = KEY, owner = OWNER) =>
  call({ recordId, branchId, limit: 2 }, {}, key, owner);
const call = async (query, decision = {}, key = KEY, owner = OWNER) =>
  (
    await rows(
      'SELECT public.agent_master_application_action($1::uuid,$2::text,$3::jsonb,$4::text,$5::text,$6::text,$7::jsonb,$8::text) AS result',
      [
        key,
        owner,
        JSON.stringify(query),
        decision.version ?? null,
        decision.hash ?? null,
        decision.action ?? null,
        decision.patch == null ? null : JSON.stringify(decision.patch),
        decision.idempotencyKey ?? null,
      ],
    )
  )[0].result;
const app = (id, type = 'Account', status = 'Pending Payment', extra = {}) => ({
  id,
  type,
  status,
  fromBranchId: 'branch-a',
  toBranchId: 'main',
  createdAt: '2026-12-04T01:00:00Z',
  shippedAt: null,
  referenceId: 'QA-REFERENCE',
  items: [
    {
      itemId: 'item-' + type,
      requestedQty: 1,
      confirmedQty: 1,
      studentName: 'Synthetic Student',
      metaDate: '2026-12-04',
      expectedDate: '2026-12-05',
      courseName: 'Synthetic Course',
      isPhysical: false,
      retainedMetadata: { marker: 'preserve' },
    },
  ],
  ...extra,
});
const insert = (table, value) => {
  assert.ok(['applications', 'users', 'branches', 'inventory_items'].includes(table));
  return rows(
    `INSERT INTO public.${table} SELECT * FROM jsonb_populate_record(NULL::public.${table},$1) RETURNING id`,
    [JSON.stringify(value)],
  );
};
const getApp = async (id) => (await rows('SELECT * FROM public.applications WHERE id=$1', [id]))[0];
const businessSnapshot = () =>
  Promise.all(
    ['applications', 'distribution_records', 'stocks', 'stock_movements', 'users', 'branches'].map((table) =>
      rows(`SELECT * FROM public.${table} ORDER BY 1`),
    ),
  );
const events = () => rows('SELECT * FROM public.agent_application_action_events ORDER BY 1,2');
const resetRole = () => db.exec('RESET ROLE');
const service = () => db.exec('SET ROLE service_role');
const setGrant = (scopes = SCOPES, grants = GRANTS) =>
  rows('UPDATE public.agent_access_keys SET scopes=$1,grant_snapshot=$2 WHERE id=$3', [
    scopes,
    JSON.stringify(grants),
    KEY,
  ]);
const prepare = async (recordId, action, patch, idempotencyKey, branchId = 'branch-a') => {
  const current = await read(recordId, branchId);
  assert.equal(current.rows?.length, 1, JSON.stringify(current));
  const version = current.rows[0].version;
  assert.match(version, /^[a-f0-9]{64}$/);
  return {
    query: { recordId, branchId },
    decision: { version, action, patch, hash: hash([action, patch]), idempotencyKey },
  };
};
const apply = (prepared) => call(prepared.query, prepared.decision);

try {
  await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;`);
  await db.exec(readFileSync('tests/postgres/portal-schema.sql', 'utf8'));
  await db.exec(`CREATE TABLE public.agent_access_keys(id uuid PRIMARY KEY,owner_id text,grant_snapshot jsonb,
    scopes text[],revoked_at timestamptz,expires_at timestamptz,
    CONSTRAINT agent_access_keys_scopes_check CHECK(cardinality(scopes) BETWEEN 1 AND 19));
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;`);
  for (const branch of [
    { id: 'main', name: 'Synthetic HQ', type: 'main' },
    { id: 'branch-a', name: 'Synthetic A', type: 'branch' },
    { id: 'branch-b', name: 'Synthetic B', type: 'branch' },
    { id: 'warehouse', name: 'Synthetic Warehouse', type: 'warehouse' },
  ])
    await insert('branches', branch);
  await insert('users', {
    id: OWNER,
    username: 'qa-master',
    full_name: 'Synthetic Master',
    role: 'master',
    branchId: 'main',
    password: 'QA-NOT-A-LIVE-PASSWORD',
  });
  for (const type of ['Material', 'Part', 'Account', 'Certificate', 'Exam', 'TQUK']) {
    await insert('inventory_items', {
      id: 'item-' + type,
      name: 'Synthetic ' + type,
      sku: 'QA-' + type,
      category: type,
    });
  }
  await rows(
    "INSERT INTO public.agent_access_keys VALUES($1,$2,$3,$4,NULL,now()+interval '1 day'),($5,$2,$3,$4,NULL,now()+interval '1 day')",
    [KEY, OWNER, JSON.stringify(GRANTS), SCOPES, OTHER_KEY],
  );
  await insert('applications', app('migration-preserved'));
  await db.exec(readFileSync('docs/database/master-agent-review.sql', 'utf8'));
  const oldRpcBefore = await rows(
    "SELECT pg_get_functiondef('public.agent_master_review(uuid,text,text,jsonb,text,text,text,jsonb)'::regprocedure) AS definition",
  );
  const beforeMigration = await businessSnapshot(),
    keysBefore = await rows('SELECT * FROM public.agent_access_keys ORDER BY id');
  await db.exec(readFileSync('docs/database/master-agent-application-actions.sql', 'utf8'));
  await run('additive migration preserves existing business rows and keys', async () => {
    assert.deepEqual(await businessSnapshot(), beforeMigration);
    assert.deepEqual(await rows('SELECT * FROM public.agent_access_keys ORDER BY id'), keysBefore);
    assert.deepEqual(
      await rows(
        "SELECT pg_get_functiondef('public.agent_master_review(uuid,text,text,jsonb,text,text,text,jsonb)'::regprocedure) AS definition",
      ),
      oldRpcBefore,
    );
  });
  await run('non-HQ Master can still read, but cannot perform new HQ actions', async () => {
    await service();
    await rows('UPDATE public.users SET "branchId"=\'branch-a\' WHERE id=$1', [OWNER]);
    await setGrant(SCOPES, { ...GRANTS, branchIds: ['branch-a'] });
    const value = await read('migration-preserved');
    assert.equal(value.isHeadOfficeMaster, false);
    assert.equal(value.reviewerBranchId, 'branch-a');
    const prepared = {
      query: { recordId: 'migration-preserved', branchId: 'branch-a' },
      decision: {
        version: value.rows[0].version,
        action: 'confirm_payment',
        patch: { status: 'Partially Confirmed' },
        hash: hash(['confirm_payment']),
        idempotencyKey: 'qa-non-hq-master-001',
      },
    };
    assert.equal((await apply(prepared)).error, 'forbidden');
    await rows('UPDATE public.users SET "branchId"=\'main\' WHERE id=$1', [OWNER]);
    await setGrant();
    await resetRole();
  });
  await run('RPC and audit table deny anonymous/authenticated access; service RPC is invoker', async () => {
    for (const role of ['anon', 'authenticated']) {
      const [access] = await rows(
        `SELECT has_function_privilege($1,$2,'EXECUTE') AS execute,
        has_table_privilege($1,'public.agent_application_action_events','SELECT,INSERT,UPDATE,DELETE') AS audit`,
        [role, RPC],
      );
      assert.deepEqual(access, { execute: false, audit: false });
      await db.exec('SET ROLE ' + role);
      await assert.rejects(read('migration-preserved'), (error) => error.code === '42501');
      await assert.rejects(events(), (error) => error.code === '42501');
      await resetRole();
    }
    const [functionRow] = await rows('SELECT prosecdef FROM pg_proc WHERE oid=$1::regprocedure', [RPC]);
    assert.equal(functionRow.prosecdef, false);
    const [auditRow] = await rows(
      "SELECT relrowsecurity FROM pg_class WHERE oid='public.agent_application_action_events'::regclass",
    );
    assert.equal(auditRow.relrowsecurity, true);
    const [writeAccess] = await rows(
      "SELECT has_table_privilege('service_role','public.agent_application_action_events','UPDATE,DELETE') AS mutate",
    );
    assert.equal(writeAccess.mutate, false);
  });
  await service();
  await run('read returns fresh HQ metadata and does not mutate business/audit data', async () => {
    const before = await businessSnapshot();
    const value = await read('migration-preserved');
    assert.equal(value.isHeadOfficeMaster, true);
    assert.equal(value.reviewerBranchId, 'main');
    assert.equal(value.rows[0].record.id, 'migration-preserved');
    assert.deepEqual(await businessSnapshot(), before);
    assert.deepEqual(await events(), []);
  });
  await run('fresh role, owner, home branch, scopes, revocation and expiry gate every action', async () => {
    const prepared = await prepare(
      'migration-preserved',
      'confirm_payment',
      { status: 'Partially Confirmed' },
      'qa-auth-payment-001',
    );
    const denied = async () => assert.equal((await apply(prepared)).error, 'forbidden');
    await rows("UPDATE public.users SET role='admin' WHERE id=$1", [OWNER]);
    await denied();
    await rows("UPDATE public.users SET role='master' WHERE id=$1", [OWNER]);
    assert.equal((await call(prepared.query, prepared.decision, KEY, 'other-owner')).error, 'forbidden');
    await rows('UPDATE public.users SET "branchId"=\'branch-a\' WHERE id=$1', [OWNER]);
    await denied();
    await rows('UPDATE public.users SET "branchId"=\'main\' WHERE id=$1', [OWNER]);
    for (const field of ['applications-review:read', 'applications-review:write']) {
      await setGrant(SCOPES.filter((scope) => scope !== field));
      await denied();
      const limited = structuredClone(GRANTS);
      limited.scopeGrants[field].branchIds = ['main'];
      await setGrant(SCOPES, limited);
      await denied();
    }
    await setGrant();
    await rows('UPDATE public.agent_access_keys SET revoked_at=now() WHERE id=$1', [KEY]);
    await denied();
    await rows(
      "UPDATE public.agent_access_keys SET revoked_at=NULL,expires_at=now()-interval '1 second' WHERE id=$1",
      [KEY],
    );
    await denied();
    await rows("UPDATE public.agent_access_keys SET expires_at=now()+interval '1 day' WHERE id=$1", [KEY]);
    assert.equal((await getApp('migration-preserved')).status, 'Pending Payment');
    assert.deepEqual(await events(), []);
  });
  await run('all six payment transitions preserve items and unrelated business tables', async () => {
    for (const type of ['Material', 'Part', 'Account', 'Certificate', 'Exam', 'TQUK']) {
      const id = 'payment-' + type;
      await insert('applications', app(id, type));
      const original = await getApp(id);
      const status = type === 'TQUK' ? 'Confirmed' : 'Partially Confirmed';
      const prepared = await prepare(id, 'confirm_payment', { status }, 'qa-payment-' + type + '-001');
      const value = await apply(prepared);
      assert.equal(value.confirmed, true, JSON.stringify(value));
      assert.equal(value.replayed, false);
      assert.equal(value.status, status);
      assert.deepEqual(await getApp(id), { ...original, status });
    }
    for (const table of ['distribution_records', 'stocks', 'stock_movements'])
      assert.deepEqual(await rows('SELECT * FROM public.' + table), []);
  });
  await run('payment requires exact originating/receiving branch, source state and current version', async () => {
    await insert('applications', app('conflict-payment'));
    const p = await prepare(
      'conflict-payment',
      'confirm_payment',
      { status: 'Partially Confirmed' },
      'qa-conflict-payment',
    );
    const before = await getApp('conflict-payment');
    for (const bad of [
      { ...p, query: { ...p.query, branchId: 'branch-b' } },
      { ...p, decision: { ...p.decision, version: '0'.repeat(64) } },
      { ...p, decision: { ...p.decision, patch: { status: 'Completed' } } },
    ])
      assert.ok((await apply(bad)).error);
    assert.deepEqual(await getApp('conflict-payment'), before);
    await rows('UPDATE public.applications SET "referenceId"=$1 WHERE id=$2', [
      'changed concurrently',
      'conflict-payment',
    ]);
    assert.equal((await apply(p)).error, 'conflict');
    for (const [id, extra] of [
      ['wrong-receiver', { toBranchId: 'branch-b' }],
      ['wrong-state', { status: 'Pending' }],
      ['missing-origin', { fromBranchId: 'missing' }],
    ]) {
      await insert('applications', app(id, 'Account', 'Pending Payment', extra));
      const current = await read(id, extra.fromBranchId ?? 'branch-a');
      if (current.error) continue;
      const bad = {
        query: { recordId: id, branchId: extra.fromBranchId ?? 'branch-a' },
        decision: {
          ...p.decision,
          version: current.rows[0].version,
          idempotencyKey: 'qa-' + id + '-payment',
        },
      };
      assert.ok((await apply(bad)).error);
    }
  });
  await run('credential fill is sparse, preserves existing values, and leaves status unchanged', async () => {
    const original = app('credentials', 'Account', 'Partially Confirmed');
    original.items = [
      { ...original.items[0], accountUser: 'QA-EXISTING-USER', accountPass: '' },
      {
        ...original.items[0],
        studentName: 'Synthetic Student Two',
        accountUser: null,
        accountPass: 'QA-EXISTING-PASS',
      },
      {
        ...original.items[0],
        studentName: 'Synthetic Student Three',
        accountUser: 'QA-UNCHANGED-USER',
        accountPass: 'QA-UNCHANGED-PASS',
      },
    ];
    await insert('applications', original);
    const patch = {
      status: 'Partially Confirmed',
      items: [
        { index: 0, accountPass: 'QA-NEW-PASS' },
        { index: 1, accountUser: 'QA-NEW-USER' },
      ],
    };
    const prepared = await prepare(original.id, 'fill_credentials', patch, 'qa-credentials-fill-001');
    const value = await apply(prepared);
    assert.equal(value.confirmed, true, JSON.stringify(value));
    assert.equal(value.status, original.status);
    const expected = await getApp(original.id);
    assert.equal(expected.items[0].accountUser, 'QA-EXISTING-USER');
    assert.equal(expected.items[0].accountPass, 'QA-NEW-PASS');
    assert.equal(expected.items[1].accountUser, 'QA-NEW-USER');
    assert.equal(expected.items[1].accountPass, 'QA-EXISTING-PASS');
    assert.deepEqual(expected.items[2], original.items[2]);
    assert.deepEqual(expected.items[0].retainedMetadata, { marker: 'preserve' });
    assert.ok(!JSON.stringify(value).includes('QA-NEW-'));
    assert.ok(!JSON.stringify(await events()).includes('QA-NEW-'));
    const firstEvents = await events();
    const replay = await apply(prepared);
    assert.equal(replay.confirmed, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.decidedAt, value.decidedAt);
    assert.deepEqual(await events(), firstEvents);
    const reconciled = await apply({ ...prepared, decision: { ...prepared.decision, patch: null } });
    assert.equal(reconciled.replayed, true);
    assert.deepEqual(await getApp(original.id), expected);
    for (const change of [
      { hash: 'e'.repeat(64) },
      { action: 'confirm_payment' },
      { version: 'a'.repeat(64) },
      { patch: { status: 'Partially Confirmed', items: [{ index: 0, accountPass: 'QA-CHANGED-INTENT' }] } },
      { idempotencyKey: 'qa-different-key-same-version' },
    ])
      assert.equal(
        (await apply({ ...prepared, decision: { ...prepared.decision, ...change } })).error,
        'conflict',
      );
    const sameKeyOtherRecord = await prepare(
      'migration-preserved',
      'confirm_payment',
      { status: 'Partially Confirmed' },
      prepared.decision.idempotencyKey,
    );
    assert.equal((await apply(sameKeyOtherRecord)).error, 'conflict');
    assert.deepEqual(await getApp(original.id), expected);
    await rows('UPDATE public.agent_access_keys SET revoked_at=now() WHERE id=$1', [KEY]);
    assert.equal((await apply(prepared)).error, 'forbidden', 'replay must not bypass current revocation');
    await rows('UPDATE public.agent_access_keys SET revoked_at=NULL WHERE id=$1', [KEY]);
  });
  await run('malformed, overwrite and incomplete credential patches never mutate', async () => {
    const original = app('invalid-credentials', 'Account', 'Partially Confirmed');
    original.items[0].accountUser = 'QA-PRESERVE-USER';
    original.items[0].accountPass = '';
    await insert('applications', original);
    const prepared = await prepare(
      original.id,
      'fill_credentials',
      { status: 'Partially Confirmed', items: [{ index: 0, accountPass: 'QA-VALID' }] },
      'qa-invalid-creds-001',
    );
    const before = await getApp(original.id),
      auditBefore = await events();
    for (const patch of [
      { items: [] },
      { items: [{ index: 0 }] },
      { items: [{ index: 0, accountPass: '' }] },
      { items: [{ index: 0, accountPass: ' space ' }] },
      { items: [{ index: 0, accountPass: 'new\nline' }] },
      { items: [{ index: 0, accountPass: '\vvertical-tab' }] },
      { items: [{ index: 0, accountPass: 'x'.repeat(201) }] },
      { items: [{ index: 0, accountUser: 'OVERWRITE', accountPass: 'QA-VALID' }] },
      { items: [{ index: 0, accountUser: 'QA-PRESERVE-USER', accountPass: 'QA-VALID' }] },
      { items: [{ index: 1, accountPass: 'QA-VALID' }] },
      {
        items: [
          { index: 0, accountPass: 'QA-VALID' },
          { index: 0, accountPass: 'QA-DUPLICATE' },
        ],
      },
      { items: [{ index: 0, accountPass: 'QA-VALID', studentName: 'changed' }] },
    ])
      assert.ok(
        (
          await apply({
            ...prepared,
            decision: {
              ...prepared.decision,
              patch: { status: 'Partially Confirmed', ...patch },
              hash: hash(patch),
            },
          })
        ).error,
        JSON.stringify(patch),
      );
    assert.deepEqual(await getApp(original.id), before);
    assert.deepEqual(await events(), auditBefore);
    const untouched = await apply({ ...prepared, decision: { ...prepared.decision, patch: null } });
    assert.ok(untouched.error, 'receipt-only reconcile must not perform first mutation');
    assert.deepEqual(await getApp(original.id), before);
  });
  await run('literal v remains a valid credential character; whitespace is not normalized', async () => {
    await insert('applications', app('valid-v-credentials', 'Account', 'Partially Confirmed'));
    const patch = {
      status: 'Partially Confirmed',
      items: [{ index: 0, accountUser: 'victor', accountPass: 'vSafev' }],
    };
    const prepared = await prepare('valid-v-credentials', 'fill_credentials', patch, 'qa-valid-v-credentials');
    assert.equal((await apply(prepared)).confirmed, true);
    const stored = await getApp('valid-v-credentials');
    assert.equal(stored.items[0].accountUser, 'victor');
    assert.equal(stored.items[0].accountPass, 'vSafev');
  });
  await run('credential action rejects incomplete pairs and non-Account or unpaid rows', async () => {
    for (const [recordId, type, status] of [
      ['empty-credential-pair', 'Account', 'Partially Confirmed'],
      ['exam-credential-pair', 'Exam', 'Partially Confirmed'],
      ['unpaid-credential-pair', 'Account', 'Pending Payment'],
    ]) {
      await insert('applications', app(recordId, type, status));
      const patch = { status: 'Partially Confirmed', items: [{ index: 0, accountPass: 'QA-NO-USER' }] };
      const prepared = await prepare(recordId, 'fill_credentials', patch, 'qa-invalid-pair-' + recordId);
      const before = await getApp(recordId);
      assert.ok((await apply(prepared)).error);
      assert.deepEqual(await getApp(recordId), before);
    }
  });
  await run('failed audit insert rolls back the business update atomically', async () => {
    await insert('applications', app('atomic-rollback'));
    const prepared = await prepare(
      'atomic-rollback',
      'confirm_payment',
      { status: 'Partially Confirmed' },
      'qa-atomic-rollback-001',
    );
    const before = await getApp('atomic-rollback'),
      auditBefore = await events();
    await resetRole();
    await db.exec(`CREATE FUNCTION public.qa_reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.record_id='atomic-rollback' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER qa_reject_receipt BEFORE INSERT ON public.agent_application_action_events
      FOR EACH ROW EXECUTE FUNCTION public.qa_reject_receipt();`);
    await service();
    await assert.rejects(apply(prepared), /Synthetic audit failure/);
    assert.deepEqual(await getApp('atomic-rollback'), before);
    assert.deepEqual(await events(), auditBefore);
    await resetRole();
    await db.exec(
      'DROP TRIGGER qa_reject_receipt ON public.agent_application_action_events; DROP FUNCTION public.qa_reject_receipt();',
    );
    await service();
  });
  await run(
    'audit contains hashes and fixed metadata only, never credentials or raw idempotency keys',
    async () => {
      const records = await events();
      assert.ok(records.length >= 7);
      const serialized = JSON.stringify(records);
      for (const forbidden of [
        'QA-NEW-',
        'QA-EXISTING-',
        'QA-UNCHANGED-',
        'QA-PRESERVE-',
        'qa-payment-',
        'qa-credentials-fill-001',
        'accountPass',
        'accountUser',
      ])
        assert.equal(serialized.includes(forbidden), false, forbidden);
    },
  );
  await run('actual service list → payment → credentials → lost-reply reconcile → redacted list', async () => {
    await insert('applications', app('service-e2e'));
    const principal = {
      id: KEY,
      ownerId: OWNER,
      ownerRole: 'master',
      scopes: SCOPES,
      branchIds: ['main'],
      userIds: [OWNER],
      scopeGrants: GRANTS.scopeGrants,
    };
    const calls = [];
    let loseNextReceipt = false;
    const adapter = {
      rpc(name, args) {
        assert.ok(['agent_master_review', 'agent_master_application_action'].includes(name));
        const types = {
          p_key: 'uuid',
          p_owner: 'text',
          p_kind: 'text',
          p_query: 'jsonb',
          p_version: 'text',
          p_hash: 'text',
          p_action: 'text',
          p_patch: 'jsonb',
          p_idempotency_key: 'text',
        };
        const entries = Object.entries(args).filter(([, value]) => value !== undefined);
        assert.ok(entries.every(([field]) => Object.hasOwn(types, field)));
        return {
          async abortSignal() {
            calls.push({ name, hasPatch: args.p_patch != null, action: args.p_action });
            const invocation = entries
              .map(([field], index) => `${field} => $${index + 1}::${types[field]}`)
              .join(',');
            try {
              const result = (
                await rows(
                  `SELECT public.${name}(${invocation}) AS result`,
                  entries.map(([field, value]) =>
                    types[field] === 'jsonb' && value != null ? JSON.stringify(value) : value,
                  ),
                )
              )[0].result;
              if (loseNextReceipt && result.confirmed === true && args.p_patch != null) {
                loseNextReceipt = false;
                return { data: null, error: { code: 'SYNTHETIC_LOST_RESPONSE' } };
              }
              return { data: result, error: null };
            } catch (error) {
              return { data: null, error: { code: error.code, message: error.message } };
            }
          },
        };
      },
    };
    const api = createMasterReview(adapter, principal, 'applications');
    const find = async () => (await api.list({ recordId: 'service-e2e', branchId: 'branch-a' })).data[0];
    const initial = await find();
    assert.ok(initial.allowedActions.includes('confirm_payment'));
    const payment = await api.decide(
      {
        recordId: initial.recordId,
        branchId: initial.branchId,
        version: initial.version,
        confirm: true,
        decision: { action: 'confirm_payment' },
      },
      'qa-e2e-payment-001',
    );
    assert.equal(payment.confirmed, true);
    const paid = await find();
    assert.equal(paid.status, 'Partially Confirmed');
    assert.ok(paid.allowedActions.includes('fill_credentials'));
    const fill = {
      recordId: paid.recordId,
      branchId: paid.branchId,
      version: paid.version,
      confirm: true,
      decision: {
        action: 'fill_credentials',
        items: [{ index: 0, username: 'QA-E2E-USER', password: 'QA-E2E-PASS' }],
      },
    };
    loseNextReceipt = true;
    const receipt = await api.decide(fill, 'qa-e2e-credentials-001');
    assert.equal(receipt.confirmed, true);
    assert.equal(receipt.replayed, true);
    assert.equal(calls.filter((value) => value.action === 'fill_credentials' && value.hasPatch).length, 1);
    const replay = await api.decide(fill, 'qa-e2e-credentials-001');
    assert.equal(replay.replayed, true);
    assert.equal(calls.filter((value) => value.action === 'fill_credentials' && value.hasPatch).length, 1);
    const final = await find();
    assert.equal(final.items[0].hasAccountUser, true);
    assert.equal(final.items[0].hasAccountPass, true);
    assert.equal(final.items[0].credentialsComplete, true);
    assert.ok(!JSON.stringify(final).includes('QA-E2E-'));
    assert.ok(!JSON.stringify(receipt).includes('QA-E2E-'));
    assert.ok(!JSON.stringify(await events()).includes('QA-E2E-'));
    assert.equal((await getApp('service-e2e')).items[0].accountPass, 'QA-E2E-PASS');
  });
  console.log(JSON.stringify({ passed: passed.length, checks: passed, realNetworkRequests: 0 }, null, 2));
} finally {
  await db.close();
}
