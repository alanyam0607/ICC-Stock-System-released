import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { portalBusinessColumns } from '../../lib/portalBusinessColumns.ts';

const db = new PGlite();
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
process.on('uncaughtException', (error) => {
  console.error(error.message, error.where, error.position, error.stack?.split('\n').slice(0, 5).join('\n'));
  process.exit(1);
});
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;`);
await db.exec(readFileSync('tests/postgres/portal-schema.sql', 'utf8'));
await db.exec(`GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
 INSERT INTO public.branches(id,name,type) VALUES('a','A','main'),('b','B','branch');
 INSERT INTO public.users (id,username,role,"branchId",password) VALUES
 ('boss','Boss','master','a','fixture-only'),('aa','Admin','admin','a','fixture-only'),
 ('ta','Tutor','tutor','a','fixture-only'),('tb','Tutor B','tutor','b','fixture-only'),('term','Scanner','terminal','a','fixture-only');
 INSERT INTO public.tutor_training_submissions(id,user_id,status) VALUES('a','ta','pending_review'),('b','tb','pending_review');
 INSERT INTO public.teaching_resources(id,allowed_branches,allowed_roles) VALUES('a','a','tutor'),('b','b','admin');
 INSERT INTO public.inventory_items(id,sku,category,name) VALUES('book','SKU','Textbook','Fixture');
 INSERT INTO public.stocks(branch_id,item_id,quantity) VALUES('a','book',10),('b','book',9);`);
const tables = [...portalBusinessColumns.keys()];
for (const table of tables)
  await db.exec(
    'GRANT ALL ON public.' +
      table +
      ' TO anon,authenticated; CREATE POLICY old ON public.' +
      table +
      ' USING (true)',
  );
const sharedOnly = process.argv.includes('--shared');
const parts = sharedOnly ? ['boundary', 'shared'] : ['boundary', 'shared', 'staff', 'operations', 'verify'];
const migration = parts.map((p) => readFileSync('docs/database/portal-' + p + '.sql', 'utf8')).join('\n');
if (!sharedOnly) {
  // Rehearse cancellation of the authorization switch without any business DML.
  await db.exec(migration.trimEnd().replace(/COMMIT;$/, 'ROLLBACK;'));
  assert.equal((await rows("SELECT to_regnamespace('portal_guard') IS NULL AS removed"))[0].removed,true);
  assert.equal((await rows("SELECT count(*)::int AS n FROM pg_policies WHERE policyname='old'"))[0].n,21);
}
await db.exec(migration + (sharedOnly ? '\nCOMMIT;' : ''));
assert.equal((await rows('SELECT count(*)::int AS n FROM portal_guard.previous_access'))[0].n, 21);
for (const role of ['anon', 'authenticated']) {
  const [result] = await rows(
    "SELECT has_function_privilege($1,'public.portal_issue_ticket(text,text,text,text,timestamptz)','EXECUTE') AS mint,has_table_privilege($1,'portal_guard.tickets','SELECT,INSERT,DELETE') AS store",
    [role],
  );
  assert.deepEqual(result, { mint: false, store: false });
}
const hash = createHash('sha256').update('fixture-only').digest('hex');
async function mint(id, role, branch = 'a', password = hash) {
  await db.exec('RESET ROLE; SET ROLE service_role');
  return (
    await rows("SELECT public.portal_issue_ticket($1,$2,$3,$4,now()+interval '5 minutes') AS v", [
      id,
      role,
      branch,
      password,
    ])
  )[0].v;
}
async function use(ticket, method = 'GET') {
  await db.exec('RESET ROLE; SET ROLE anon');
  await rows("SELECT set_config('request.headers',$1,false), set_config('request.method',$2,false)", [
    JSON.stringify({ 'x-icc-ticket': ticket }),
    method,
  ]);
}
const noAccess = async (p) => assert.rejects(p, (e) => e.code === '42501');
await noAccess(mint('ta', 'master'));
await noAccess(mint('aa', 'admin', 'b'));
await noAccess(mint('boss', 'master', 'a', ''));
const admin = await mint('aa', 'admin'),
  master = await mint('boss', 'master'),
  tutor = await mint('ta', 'tutor');
for (const token of [undefined, '0'.repeat(64)]) {
  await use(token);
  await noAccess(rows('SELECT portal_guard.actor()'));
  await noAccess(rows('SELECT * FROM public.teaching_resources'));
}
await use(admin);
const ids = async (t) => (await rows('SELECT id FROM public.' + t + ' ORDER BY id')).map((x) => x.id);
assert.deepEqual(await ids('teaching_resources'), ['a']);
assert.deepEqual(await ids('tutor_training_submissions'), ['a']);
await noAccess(rows("INSERT INTO public.teaching_resources(id) VALUES('new')"));
await use(tutor);
await noAccess(
  rows("INSERT INTO public.tutor_training_submissions(id,user_id,status) VALUES('new','ta','graded')"),
);
await noAccess(
  rows(
    "INSERT INTO public.tutor_training_submissions(id,user_id,status) VALUES('new','tb','pending_review')",
  ),
);
await use(master);
assert.deepEqual(await ids('teaching_resources'), ['a', 'b']);
if (!sharedOnly) {
  const {createPortalBusiness} = await import('../../lib/portalBusiness.ts');
  const gateway = createPortalBusiness({
    url:'https://fixture.invalid',publicKey:'sb_publishable_fixture',
    authenticate:async cookie=>{
      assert.equal(cookie,'fixture-verified-cookie');
      return { user:{id:'aa',role:'admin',branchId:'a',username:'Admin'}, rawUser:{password:'fixture-only'},
          sessionExpiry:Date.now()+3600000,requiresPasswordChange:false};
    },
    db:{rpc: (fn,args)=>({abortSignal:async()=>{
      assert.equal(fn,'portal_issue_ticket');
      await db.exec('RESET ROLE;SET ROLE service_role');
      const [response] = await rows('SELECT public.portal_issue_ticket($1,$2,$3,$4,$5) as ticket',
          [args.p_id,args.p_role,args.p_branch,args.p_password_digest,args.p_expires]);
      return {data:response.ticket};
    }})},
    fetcher:async(url,{headers})=>{
      assert.equal(url.pathname,'/rest/v1/stocks');
      await use(headers.get('x-icc-ticket'));
      return Response.json(await rows('SELECT branch_id,quantity FROM public.stocks'));
    }
  });
  const req={method:'GET',originalUrl:'/api/portal/v1/data/stocks?select=branch_id,quantity',get(){}};
  const res={status(){return this},json(data){this.data=data}};
  await gateway.handle(req,res,'stocks','fixture-verified-cookie');
  assert.deepEqual(res.data,[{branch_id:'a',quantity:10}]);
  for (const [ticket, n] of [
    [admin, 1],
    [tutor, 1],
    [master, 2],
  ]) {
    await use(ticket);
    assert.equal((await rows('SELECT * FROM public.stocks')).length, n);
    for (const table of tables) await rows('SELECT * FROM public.' + table + ' LIMIT 1');
  }
}
await db.exec(
  `RESET ROLE;UPDATE public.users SET "branchId"='b' WHERE id='aa'; UPDATE public.users SET password='changed' WHERE id='boss';UPDATE portal_guard.tickets SET expires=now()-interval '1 second' WHERE owner_id='ta';`,
);
for (const token of [admin, master, tutor]) {
  await use(token);
  await noAccess(rows('SELECT portal_guard.actor()'));
}
console.log(
  'Ticket permissions, unsigned denial, role, expiry, transfer, password, shared access and snapshot checks passed',
);
await db.close();
