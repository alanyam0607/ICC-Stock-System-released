// Isolated PostgreSQL authorization checks. The fixture actor substitutes the
// parent migration's verified ticket; no live database, account or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const tables = [
  'inventory_items',
  'stocks',
  'stock_movements',
  'stocktake_records',
  'applications',
  'distribution_records',
  'demo_assets',
  'demo_asset_logs',
  'competition_registrations',
];
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const deny = async (sql, args = []) => assert.rejects(rows(sql, args), (error) => error.code === '42501');
const actors = {
  ...Object.fromEntries(
    ['master', 'admin', 'tutor', 'terminal', 'trainee'].map((role) => [
      role,
      { id: role, role, username: role, branchId: 'home' },
    ]),
  ),
  mainAdmin: { id: 'mainAdmin', role: 'admin', username: 'mainAdmin', branchId: 'main' },
};
const actor = async (role, method = 'GET') => {
  await db.exec('RESET ROLE');
  await rows("SELECT set_config('test.actor',$1,false),set_config('request.method',$2,false)", [
    JSON.stringify(actors[role] ?? null),
    method,
  ]);
  await db.exec('SET ROLE anon');
};
const insert = async (table, row) =>
  rows(`INSERT INTO public.${table} SELECT * FROM jsonb_populate_record(NULL::public.${table},$1) RETURNING *`, [
    JSON.stringify(row),
  ]);
const item = { id: 'book', name: 'Book', sku: 'BOOK', category: 'Textbook' };
const application = (id, status = 'Pending', extra = {}) => ({
  id,
  fromBranchId: 'home',
  toBranchId: 'other',
  type: 'Material',
  status,
  items: [{ itemId: 'book', requestedQty: 2, confirmedQty: status === 'Pending' ? 0 : 2 }],
  createdAt: '2026-12-01T00:00:00Z',
  ...extra,
});
const assetId = '11111111-1111-4111-8111-111111111111';
const otherAssetId = '22222222-2222-4222-8222-222222222222';
await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA portal_guard; GRANT USAGE ON SCHEMA public,portal_guard TO anon,service_role;
  CREATE FUNCTION portal_guard.actor() RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('test.actor',true),'')::jsonb $$;
  REVOKE ALL ON FUNCTION portal_guard.actor() FROM PUBLIC; GRANT EXECUTE ON FUNCTION portal_guard.actor() TO anon;`);
await db.exec(readFileSync('tests/postgres/portal-schema.sql', 'utf8'));
// Use the actual shared name helper, not a permissive test substitute.
const staffSql = readFileSync('docs/database/portal-staff.sql', 'utf8');
for (const name of ['staff_active', 'staff_actor_name']) {
  const start = staffSql.indexOf(`CREATE FUNCTION portal_guard.${name}(`);
  assert.ok(start >= 0);
  await db.exec(staffSql.slice(start, staffSql.indexOf('$$;', start) + 3));
  await db.exec(`REVOKE ALL ON FUNCTION portal_guard.${name}(${name === 'staff_active' ? 'jsonb' : 'jsonb,text'}) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION portal_guard.${name}(${name === 'staff_active' ? 'jsonb' : 'jsonb,text'}) TO anon;`);
}
for (const value of Object.values(actors))
  await insert('users', {
    id: value.id,
    username: value.username,
    full_name: 'Name ' + value.id,
    role: value.role,
    branchId: value.branchId,
  });
await insert('inventory_items', item);
for (const branch of ['home', 'other']) {
  await insert('stocks', {
    branch_id: branch,
    item_id: 'book',
    quantity: 10,
    min_threshold: 10,
    is_threshold_enabled: true,
  });
  await insert('stock_movements', {
    id: 'mov-' + branch,
    branch_id: branch,
    item_id: 'book',
    operator: 'tutor',
    type: 'Distribution',
    change: 0,
    result_qty: 10,
  });
  await insert('stocktake_records', {
    id: 'st-' + branch,
    branchId: branch,
    itemId: 'book',
    sessionId: 's',
    actualQty: 10,
    recordedQty: 10,
    recoveryAmount: 0,
    cumulativeVariance: 0,
  });
  await insert('applications', application('app-' + branch, 'Pending', { fromBranchId: branch }));
  await insert('distribution_records', {
    id: 'dist-' + branch,
    branch_id: branch,
    item_id: 'book',
    qty: 1,
    status: 'Pending',
  });
  await insert('demo_assets', {
    id: branch === 'home' ? assetId : otherAssetId,
    branch_id: branch,
    code: branch,
    updated_by: 'admin',
  });
  await insert('demo_asset_logs', {
    id: branch === 'home' ? assetId : otherAssetId,
    asset_id: branch === 'home' ? assetId : otherAssetId,
    operator: 'admin',
  });
  await insert('competition_registrations', {
    id: 'reg-' + branch,
    branch_id: branch,
    competition_id: 'comp',
    status: 'Pending',
    student_name: 'Fixture',
  });
}
for (const table of tables)
  await db.exec(
    `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY; GRANT SELECT,INSERT,UPDATE,DELETE ON public.${table} TO anon,service_role;`,
  );
await db.exec(readFileSync('docs/database/portal-operations.sql', 'utf8'));

for (const role of [null, 'terminal', 'trainee']) {
  await actor(role);
  for (const table of tables)
    assert.equal((await rows(`SELECT * FROM public.${table}`)).length, 0, `${role} cannot read ${table}`);
  await deny("INSERT INTO public.stocks VALUES('home','forged',5,10,true)");
}
await actor('admin');
for (const table of tables)
  assert.equal((await rows(`SELECT * FROM public.${table}`)).length, 1, `admin home only: ${table}`);
await deny("UPDATE public.stocks SET branch_id='other' WHERE branch_id='home'");
assert.equal((await rows("UPDATE public.stocks SET quantity=7 WHERE branch_id='other' RETURNING *")).length, 0);
await deny("INSERT INTO public.stocks VALUES('other','new',2,10,true)");
await deny("INSERT INTO public.inventory_items(id) VALUES('forged')");
assert.equal((await rows("DELETE FROM public.stock_movements WHERE id='mov-home' RETURNING id")).length, 0);
assert.equal(
  (await rows("UPDATE public.stock_movements SET change=999 WHERE id='mov-home' RETURNING id")).length,
  0,
);

await actor('tutor');
assert.equal((await rows('SELECT * FROM public.stock_movements')).length, 0);
assert.equal((await rows('SELECT * FROM public.applications')).length, 1);
assert.equal((await rows('SELECT * FROM public.stocks')).length, 1);
assert.equal((await rows("UPDATE public.stocks SET quantity=9 WHERE branch_id='home' RETURNING *")).length, 1);
await deny("UPDATE public.stocks SET min_threshold=0 WHERE branch_id='home'");
await deny(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('bad-return','home','book','Distribution','tutor',0) RETURNING *",
);
await actor('tutor', 'POST');
await rows(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('own-return','home','book','Distribution','tutor',0) RETURNING id",
);
await deny(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('foreign','other','book','Distribution','tutor',0) RETURNING id",
);
await deny(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('spoof','home','book','Distribution','admin',0) RETURNING id",
);
await deny(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('restock','home','book','Restock','tutor',1) RETURNING id",
);
await deny(
  "INSERT INTO public.stock_movements(id,branch_id,item_id,type,operator,change) VALUES('own-return','home','book','Distribution','tutor',8) ON CONFLICT(id) DO UPDATE SET change=8 RETURNING id",
);

await actor('admin', 'POST');
await insert('applications', application('new-pending'));
await insert(
  'applications',
  application('exam-pending-zero', 'Pending', {
    type: 'Exam',
    items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 0, accountUser: 'ca_student_01', studentName: 'CHAN TAI MAN', metaDate: '2026-12-20' }],
  }),
);
await insert(
  'applications',
  application('exam-pending-legacy-one', 'Pending', {
    type: 'Exam',
    items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 1, accountUser: 'ca_student_02', studentName: 'LEE SIU MING', metaDate: '2026-12-20' }],
  }),
);
await deny('INSERT INTO public.applications SELECT * FROM jsonb_populate_record(NULL::public.applications,$1)', [
  JSON.stringify(
    application('exam-bad-pass', 'Pending', {
      type: 'Exam',
      items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 0, accountUser: 'ca_student', accountPass: 'secret' }],
    }),
  ),
]);
await deny('INSERT INTO public.applications SELECT * FROM jsonb_populate_record(NULL::public.applications,$1)', [
  JSON.stringify(
    application('exam-bad-qty', 'Pending', {
      type: 'Exam',
      items: [{ itemId: 'book', requestedQty: 2, confirmedQty: 2, accountUser: 'ca_student' }],
    }),
  ),
]);
await deny('INSERT INTO public.applications SELECT * FROM jsonb_populate_record(NULL::public.applications,$1)', [
  JSON.stringify(
    application('account-bad-user', 'Pending', {
      type: 'Account',
      items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 0, accountUser: 'prefilled_user' }],
    }),
  ),
]);
await deny('INSERT INTO public.applications SELECT * FROM jsonb_populate_record(NULL::public.applications,$1)', [
  JSON.stringify(application('bad-approved', 'Pending Payment')),
]);
await deny('INSERT INTO public.applications SELECT * FROM jsonb_populate_record(NULL::public.applications,$1)', [
  JSON.stringify(
    application('bad-quantity', 'Pending', { items: [{ itemId: 'book', requestedQty: 2, confirmedQty: 2 }] }),
  ),
]);
await rows("UPDATE public.applications SET delivery_contact='Fixture recipient' WHERE id='new-pending'");
await deny("UPDATE public.applications SET status='Pending Payment' WHERE id='new-pending'");
await deny("UPDATE public.applications SET \"referenceId\"='invoice' WHERE id='new-pending'");
await deny("UPDATE public.applications SET \"fromBranchId\"='other' WHERE id='new-pending'");

// Head-office Admin (branchId='main') can submit, approve, confirm payment & ship main's own requests,
// while still remaining strictly blocked from touching non-main branches.
await actor('mainAdmin', 'POST');
await insert(
  'applications',
  application('hq-ca-account', 'Pending', {
    fromBranchId: 'main',
    toBranchId: 'main',
    type: 'Account',
    items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 0, studentName: 'HQ Student' }],
  }),
);
await actor('mainAdmin', 'PATCH');
await rows(
  `UPDATE public.applications SET status='Pending Payment',"referenceId"='INV-HQ-1',reference_id='INV-HQ-1',items=jsonb_set(items,'{0,confirmedQty}','1'::jsonb) WHERE id='hq-ca-account' RETURNING id`,
);
await rows("UPDATE public.applications SET status='Partially Confirmed' WHERE id='hq-ca-account' RETURNING id");
await rows(
  `UPDATE public.applications SET status='Shipped',"shippedAt"='2026-12-08T07:00:00Z',items=jsonb_set(jsonb_set(items,'{0,accountUser}','"ca_hq_user"'),'{0,accountPass}','"Robo1234!"') WHERE id='hq-ca-account' RETURNING id`,
);
// HQ Admin can also manage main's own TQUK and Part lifecycle
await actor('mainAdmin', 'POST');
await insert(
  'applications',
  application('hq-tquk', 'Pending', {
    fromBranchId: 'main',
    toBranchId: 'main',
    type: 'TQUK',
    items: [{ itemId: 'TQUK-REG', requestedQty: 1, confirmedQty: 0, studentName: 'HQ TQUK Student' }],
  }),
);
await insert(
  'applications',
  application('hq-part', 'Pending', {
    fromBranchId: 'main',
    toBranchId: 'main',
    type: 'Part',
    items: [{ itemId: 'part-1', requestedQty: 2, confirmedQty: 0 }],
  }),
);
await actor('mainAdmin', 'PATCH');
await rows(
  `UPDATE public.applications SET status='Completed',items=jsonb_set(jsonb_set(items,'{0,expectedCompletionDate}','"2026-12-20"'),'{0,courseNumber}','"TQUK-01"') WHERE id='hq-tquk' RETURNING id`,
);
await rows(
  `UPDATE public.applications SET status='Partially Confirmed',items=jsonb_set(jsonb_set(items,'{0,examDate}','"2026-12-25"'),'{0,examTime}','"14:00"') WHERE id='hq-tquk' RETURNING id`,
);
await rows(
  `UPDATE public.applications SET status='Pending Payment',"referenceId"='TQUK-INV-1',reference_id='TQUK-INV-1' WHERE id='hq-tquk' RETURNING id`,
);
await rows(`UPDATE public.applications SET status='Confirmed' WHERE id='hq-tquk' RETURNING id`);
await rows(`UPDATE public.applications SET status='Shipped',"shippedAt"='2026-12-25T16:00:00Z' WHERE id='hq-tquk' RETURNING id`);
await rows(
  `UPDATE public.applications SET status='Pending Payment',"referenceId"='PART-INV-1',reference_id='PART-INV-1',items=jsonb_set(items,'{0,confirmedQty}','2'::jsonb) WHERE id='hq-part' RETURNING id`,
);
await rows(`UPDATE public.applications SET status='Partially Confirmed' WHERE id='hq-part' RETURNING id`);
await rows(`UPDATE public.applications SET status='Shipped',"shippedAt"='2026-12-08T08:00:00Z' WHERE id='hq-part' RETURNING id`);
assert.equal(
  (await rows("UPDATE public.applications SET status='Pending Payment' WHERE id='new-pending' RETURNING id")).length,
  0,
  'mainAdmin must not update another branch application',
);
await actor('master', 'POST');
await rows("UPDATE public.applications SET status='Pending Payment' WHERE id='new-pending'");
await insert('applications', application('account', 'Partially Confirmed', { type: 'Account' }));
await insert(
  'applications',
  application('tquk', 'Completed', {
    type: 'TQUK',
    items: [{ itemId: 'book', requestedQty: 1, confirmedQty: 1, studentName: 'Fixture', courseNumber: 'COURSE' }],
  }),
);
await actor('admin', 'PATCH');
await deny("UPDATE public.applications SET status='Pending' WHERE id='new-pending'");
await rows(`UPDATE public.applications SET status='Shipped',"shippedAt"='2026-12-02T00:00:00Z',
 items=jsonb_set(items,'{0,accountUser}','"fixture-account"') WHERE id='account' RETURNING id`);
await rows(
  `UPDATE public.applications SET status='Partially Confirmed',items=jsonb_set(items,'{0,examDate}','"2026-12-10"') WHERE id='tquk' RETURNING id`,
);
await actor('master', 'POST');
await insert(
  'applications',
  application('split-protected', 'Completed', {
    type: 'TQUK',
    items: [
      { itemId: 'a', confirmedQty: 1 },
      { itemId: 'b', confirmedQty: 1 },
    ],
  }),
);
await actor('admin', 'PATCH');
await deny("UPDATE public.applications SET items=items-'1'::integer WHERE id='split-protected'");
await deny("UPDATE public.applications SET status='Partially Confirmed',items='[]' WHERE id='split-protected'");

await actor('master', 'POST');
await insert('applications', application('dispatch', 'Shipped', { type: 'Certificate' }));
await insert('distribution_records', {
  id: 'dispatch-one',
  application_id: 'dispatch',
  branch_id: 'home',
  item_id: 'book',
  qty: 1,
  status: 'Pending',
});
await insert('distribution_records', {
  id: 'DIST-REC-protected',
  branch_id: 'home',
  item_id: 'book',
  qty: 1,
  status: 'Distributed',
  operator: 'master',
});
await actor('tutor', 'PATCH');
await deny("UPDATE public.applications SET status='Completed' WHERE id='dispatch'");
await rows(
  "UPDATE public.distribution_records SET status='Distributed',operator='tutor',distributed_at='2026-12-02' WHERE id='dispatch-one' RETURNING id",
);
await rows("UPDATE public.applications SET status='Completed' WHERE id='dispatch' RETURNING id,status");
await deny("UPDATE public.distribution_records SET branch_id='other' WHERE id='dispatch-one'");
await deny("UPDATE public.distribution_records SET qty=50 WHERE id='dispatch-one'");
await deny("DELETE FROM public.distribution_records WHERE id='DIST-REC-protected'");
await rows(
  "UPDATE public.distribution_records SET status='Pending',operator=NULL,distributed_at=NULL WHERE id='dispatch-one'",
);
await rows("UPDATE public.applications SET status='Shipped' WHERE id='dispatch' RETURNING id");

await actor('tutor', 'PATCH');
await rows('UPDATE public.demo_assets SET notes=$1,updated_by=$2 WHERE id=$3 RETURNING id', [
  'Fixture note',
  'tutor',
  assetId,
]);
await rows('UPDATE public.demo_assets SET notes=$1,updated_by=$2 WHERE id=$3 RETURNING id', [
  'Name fixture',
  'Name tutor',
  assetId,
]);
await deny('UPDATE public.demo_assets SET branch_id=$1 WHERE id=$2', ['other', assetId]);
await deny('UPDATE public.demo_assets SET updated_by=$1 WHERE id=$2', ['master', assetId]);
await actor('tutor', 'POST');
await insert('demo_asset_logs', {
  id: '33333333-3333-4333-8333-333333333333',
  asset_id: assetId,
  operator: 'tutor',
});
await insert('demo_asset_logs', {
  id: '55555555-5555-4555-8555-555555555555',
  asset_id: assetId,
  operator: 'Name tutor',
});
await deny('INSERT INTO public.demo_asset_logs(id,asset_id,operator) VALUES($1,$2,$3)', [
  '44444444-4444-4444-8444-444444444444',
  otherAssetId,
  'tutor',
]);
assert.equal((await rows('DELETE FROM public.demo_assets WHERE id=$1 RETURNING id', [assetId])).length, 0);
await actor('admin', 'PATCH');
await rows('UPDATE public.stocktake_records SET "recoveryAmount"=1,"cumulativeVariance"=1 WHERE id=\'st-home\'');
await deny('UPDATE public.stocktake_records SET "actualQty"=999 WHERE id=\'st-home\'');
await rows("UPDATE public.competition_registrations SET student_name='Corrected fixture' WHERE id='reg-home'");
await deny("UPDATE public.competition_registrations SET status='Registered' WHERE id='reg-home'");
await deny("UPDATE public.competition_registrations SET branch_id='other' WHERE id='reg-home'");
await actor('master', 'PATCH');
await rows("UPDATE public.competition_registrations SET status='Registered' WHERE id='reg-home'");
assert.equal((await rows('SELECT * FROM public.stocks')).length, 2);

// Private Agent RPC/maintenance semantics are unaffected by browser triggers.
await db.exec('RESET ROLE');
await rows("SELECT set_config('test.actor','null',false)");
await db.exec('SET ROLE service_role');
await rows("UPDATE public.applications SET status='Completed' WHERE id='new-pending'");
await rows("UPDATE public.stocks SET quantity=20 WHERE branch_id='other'");
console.log(
  'Portal operations: nine-table role/branch boundaries, protected approvals, tutor RETURNING, immutable ownership, dispatch, TQUK, UUID assets and service-role compatibility passed.',
);
await db.close();
