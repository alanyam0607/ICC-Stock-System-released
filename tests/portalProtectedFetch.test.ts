import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createPortalProtectedFetch } from '../lib/portalProtectedFetch';
import { PORTAL_PROTECTED_TABLES, disablePortalRealtime } from '../lib/portalBusinessTables';

const SUPABASE = 'https://fixture-project.supabase.co';
const PORTAL = 'https://portal.example.test';
type Call = { url: URL; init: RequestInit; headers: Headers; body: string | null };
function harness(reply: (call: Call) => Response | Promise<Response> = () => json([])) {
  const calls: Call[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), PORTAL);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const body = init?.body !== undefined ? String(init.body) : input instanceof Request && !['GET','HEAD'].includes(input.method) ? await input.text() : null;
    const call = { url, init: init ?? {}, headers, body }; calls.push(call);
    return reply(call);
  };
  const wrapped = createPortalProtectedFetch(SUPABASE, fetcher);
  const client = createClient(SUPABASE, 'fixture-anon-key', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: wrapped },
  });
  return { calls, wrapped, client };
}
function json(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }); }
function assertProtected(call: Call, table: string) {
  assert.equal(call.url.origin, PORTAL);
  assert.equal(call.url.pathname, `/api/portal/v1/data/${table}`);
  assert.equal(call.init.credentials, 'same-origin');
  assert.equal(call.init.cache, 'no-store');
  assert.equal(call.init.redirect, 'error');
  for (const name of ['authorization','apikey','cookie','x-client-info','x-forged-owner']) assert.equal(call.headers.has(name), false, name);
}

test('real SDK routes all protected tables through same-origin cookies and retains GET filters/ranges', async () => {
  for (const table of PORTAL_PROTECTED_TABLES) {
    const h = harness(() => json([{ id: 'fixture-1' }]));
    const result = await h.client.from(table).select('id').eq('id','fixture-1').order('id').range(50,99);
    assert.equal(result.error, null); assert.deepEqual(result.data, [{ id: 'fixture-1' }]);
    assert.equal(h.calls.length, 1); const call = h.calls[0]; assertProtected(call,table);
    assert.equal(call.init.method,'GET'); assert.equal(call.url.searchParams.get('select'),'id');
    assert.equal(call.url.searchParams.get('id'),'eq.fixture-1'); assert.equal(call.url.searchParams.get('order'),'id.asc');
    assert.equal(call.url.searchParams.get('offset'),'50'); assert.equal(call.url.searchParams.get('limit'),'50');
  }
});

test('real SDK insert select single preserves exact payload, PostgREST accept and representation', async () => {
  const row = { id: 'fixture-user', username: 'fixture', password: 'only-to-server', branchId: 'branch-1', role: 'tutor' };
  const h = harness(() => json({ id: row.id, username: row.username },201));
  const result = await h.client.from('users').insert([row]).select('id,username').single();
  assert.equal(result.error,null); assert.deepEqual(result.data,{id:row.id,username:row.username});
  const call = h.calls[0]; assertProtected(call,'users'); assert.equal(call.init.method,'POST');
  assert.deepEqual(JSON.parse(call.body!),[row]); assert.equal(call.url.searchParams.get('select'),'id,username');
  assert.equal(call.headers.get('accept'),'application/vnd.pgrst.object+json');
  assert.match(call.headers.get('prefer') ?? '',/return=representation/);
  assert.equal(call.headers.get('content-type'),'application/json');
});

test('real SDK update and retire DELETE retain exact identifier predicates and confirmed rows', async () => {
  const h = harness(() => json([{ id: 'fixture-user', role: 'resigned' }]));
  const update = await h.client.from('users').update({ full_name:'New name' }).eq('id','fixture-user').select('id');
  const removed = await h.client.from('users').delete().eq('id','fixture-user').select('id,role');
  assert.equal(update.error,null); assert.equal(removed.error,null); assert.equal(h.calls.length,2);
  h.calls.forEach(call => { assertProtected(call,'users'); assert.equal(call.url.searchParams.get('id'),'eq.fixture-user'); });
  assert.equal(h.calls[0].init.method,'PATCH'); assert.deepEqual(JSON.parse(h.calls[0].body!),{full_name:'New name'});
  assert.equal(h.calls[1].init.method,'DELETE'); assert.deepEqual(removed.data,[{id:'fixture-user',role:'resigned'}]);
});

test('real SDK maybeSingle empty and single rejection retain normal error semantics', async () => {
  const empty = harness(() => json([]));
  const noRow = await empty.client.from('users').select('id').eq('id','missing').maybeSingle();
  assert.equal(noRow.error,null); assert.equal(noRow.data,null);
  const missing = harness(() => json({code:'PGRST116',message:'Expected exactly one row',details:'The result contains 0 rows'},406));
  const rejected = await missing.client.from('users').select('id').single();
  assert.equal(rejected.data,null); assert.equal(rejected.error?.code,'PGRST116'); assert.equal(missing.calls.length,1);
  assertProtected(missing.calls[0],'users');
});

test('routing matches the exact Supabase origin/table and preserves other requests', async () => {
  const h = harness();
  const init: RequestInit = { method:'GET',headers:{authorization:'fixture-only',apikey:'fixture-only'},credentials:'omit' };
  for (const url of [
    `${SUPABASE}/rest/v1/rpc/users`,
    `${SUPABASE}/storage/v1/object/users`,
    'https://other-project.supabase.co/rest/v1/users?select=*',
    'https://fixture-project.supabase.co.example.test/rest/v1/users',
    'http://fixture-project.supabase.co/rest/v1/users',
  ]) {
    await h.wrapped(url,init); const call = h.calls.at(-1)!;
    assert.equal(call.url.href,url); assert.equal(call.init,init); assert.equal(call.headers.get('authorization'),'fixture-only');
  }
});

test('business Request-body routes through the same authenticated gateway and stays readable', async () => {
  const h = harness();
  await h.wrapped(new Request(`${SUPABASE}/rest/v1/stock_movements`,{method:'POST',body:'{"id":"movement-1"}',headers:{'content-type':'application/json'}}));
  assert.equal(h.calls.length,1); assertProtected(h.calls[0], 'stock_movements'); assert.equal(h.calls[0].body,'{"id":"movement-1"}');
});

test('protected Request preserves range headers and body but never forwards caller identity headers', async () => {
  const h = harness();
  const controller = new AbortController();
  const original = new Request(`${SUPABASE}/rest/v1/tutor_invites?select=id`,{
    method:'POST',body:'{"id":"invite-1"}',signal:controller.signal,
    headers:{authorization:'Bearer fixture',apikey:'fixture',cookie:'forged=1','x-forged-owner':'admin',
      accept:'application/json','content-type':'application/json',prefer:'return=representation',range:'0-49','range-unit':'items'},
  });
  await h.wrapped(original);
  const call=h.calls[0]; assertProtected(call,'tutor_invites'); assert.equal(call.body,'{"id":"invite-1"}');
  assert.equal(call.headers.get('range'),'0-49'); assert.equal(call.headers.get('range-unit'),'items');
  assert.equal(call.init.signal?.aborted,false); controller.abort(); assert.equal(call.init.signal?.aborted,true);
});

test('gateway denial and unavailable response never fall back to direct protected-table access', async () => {
  for (const status of [401,403,503]) {
    const h=harness(() => json({code:'PORTAL_DENIED',message:'Fixture denial'},status));
    const result=await h.client.from('users').select('id');
    assert.equal(result.status,status); assert.equal(result.data,null); assert.equal(result.error?.code,'PORTAL_DENIED');
    assert.equal(h.calls.length,1); assertProtected(h.calls[0],'users');
  }
  const h=harness(() => {throw new TypeError('Fixture network failure');});
  await assert.rejects(h.wrapped(`${SUPABASE}/rest/v1/branches?select=id`),/Fixture network failure/);
  assert.equal(h.calls.length,1); assertProtected(h.calls[0],'branches');
});

test('SDK mutation without representation accepts 204 without fabricating returned user data', async () => {
  const h=harness(() => new Response(null,{status:204}));
  const result=await h.client.from('users').update({full_name:'New name'}).eq('id','fixture-user');
  assert.equal(result.error,null); assert.equal(result.data,null); assert.equal(result.status,204);
  assert.equal(h.calls.length,1); assertProtected(h.calls[0],'users');
});


test('new unknown REST table fails closed instead of escaping through the anonymous client', async () => {
  const h = harness();
  const response = await h.wrapped(`${SUPABASE}/rest/v1/users_archive?select=*`);
  assert.equal(response.status, 404); assert.equal(h.calls.length, 0);
});

test('stock upsert, repeated time filters and JSON compare-and-swap predicates are preserved byte for byte', async () => {
  const h = harness(() => json([{ branch_id: 'home', item_id: 'item', quantity: 8 }]));
  await h.client.from('stocks').upsert([{branch_id:'home',item_id:'item',quantity:8}],{onConflict:'branch_id,item_id'}).select();
  assertProtected(h.calls[0],'stocks'); assert.equal(h.calls[0].url.searchParams.get('on_conflict'),'branch_id,item_id');
  assert.match(h.calls[0].headers.get('prefer')!,/resolution=merge-duplicates/);
  const query='?timestamp=gte.2026-01-01&timestamp=lte.2026-12-31&or=(user_id.eq.u1,user_id.eq.u2)&select=*';
  await h.wrapped(`${SUPABASE}/rest/v1/attendance_logs${query}`);
  assert.equal(h.calls[1].url.search,query);
  await h.client.from('applications').update({status:'Pending'}).eq('id','app').eq('items',JSON.stringify([{itemId:'one',requestedQty:1}])).select();
  assertProtected(h.calls[2],'applications'); assert.equal(h.calls[2].url.searchParams.get('items'),'eq.[{"itemId":"one","requestedQty":1}]');
});

test('disabled Realtime opens no channel and never claims subscription or broadcast success', async () => {
  const h=harness(); const client=disablePortalRealtime(h.client); let acknowledged=false;
  const channel=client.channel('fixture').on('postgres_changes',{event:'*',schema:'public',table:'stocks'},()=>{}).subscribe(()=>acknowledged=true);
  assert.deepEqual(client.getChannels(),[]); assert.equal(acknowledged,false);
  assert.equal(await channel.send({type:'broadcast',event:'changed'}),'error');
  assert.equal(await client.removeChannel(channel),'ok'); assert.deepEqual(await client.removeAllChannels(),[]);
  assert.equal(h.calls.length,0);
});
