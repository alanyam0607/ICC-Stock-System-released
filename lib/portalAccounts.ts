import bcrypt from 'bcryptjs';
import { createHmac } from 'node:crypto';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import { createPortalAuth, PORTAL_SAFE_USER_COLUMNS, toSafePortalUser, type PortalAuthentication } from './portalAuth';

type Db = AgentDatabase & { rpc(name: string, args?: any): any };
const fail = (status: number, code: string, message: string): never => { throw new AgentApiError(status, code, message); };
const bad = () => fail(400, 'INVALID_ACCOUNT_REQUEST', '帳戶資料或查詢格式不正確。');
const denied = () => fail(403, 'ACCOUNT_ACCESS_DENIED', '未獲授權執行這項帳戶操作。');
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v);
const obj = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
const SHARED_ATTENDANCE_BRANCHES = ['main', 'fortress-hill'];
const isSharedAttendanceBranch = (branchId?: string) => Boolean(branchId && SHARED_ATTENDANCE_BRANCHES.includes(branchId));
const columns = {
  users: PORTAL_SAFE_USER_COLUMNS,
  branches: 'id,name,type',
  tutor_invites: 'id,token,branch_id,role,expires_at,status,created_at,created_by,used_by,used_at,note',
};
type Table = keyof typeof columns;
async function read(query: any) {
  let r: any;
  try { r = await query.abortSignal(AbortSignal.timeout(10_000)); } catch { return fail(503, 'ACCOUNT_UNAVAILABLE', '未能確認資料，請稍後重新讀取。'); }
  if (r.error || !Array.isArray(r.data)) return fail(r.error?.code === '23505' ? 409 : 503, r.error?.code === '23505' ? 'ACCOUNT_ALREADY_EXISTS' : 'ACCOUNT_UNAVAILABLE', r.error?.code === '23505' ? '帳戶或紀錄已存在，請重新核對。' : '未能確認資料，請稍後重新讀取。');
  return r.data;
}
function exactId(params: URLSearchParams) {
  const value = params.get('id');
  if (!value?.startsWith('eq.') || !id(value.slice(3)) || params.getAll('id').length !== 1) return bad();
  for (const name of params.keys()) if (!['id', 'select'].includes(name)) return bad();
  return value.slice(3);
}
function publicRow(row: any, actor: PortalAuthentication) {
  const safe: any = toSafePortalUser(row);
  if (actor.user.role === 'master' || row.id === actor.user.id || actor.user.role === 'admin' && row.branchId === actor.user.branchId && row.role !== 'master') return safe;
  for (const field of ['email', 'scrc_url', 'teaching_rate', 'admin_rate']) delete safe[field];
  return safe;
}
function administrator(actor: PortalAuthentication) { if (!['master','admin'].includes(actor.user.role)) denied(); }
function permittedTarget(actor: PortalAuthentication, row: any) {
  administrator(actor);
  if (actor.user.role !== 'master' && (row.role === 'master' || row.branchId !== actor.user.branchId)) denied();
}
function bodyRow(body: unknown) {
  if (Array.isArray(body)) { if (body.length !== 1) return bad(); body = body[0]; }
  if (!obj(body)) return bad(); return { ...body as object } as Record<string, any>;
}
function cleanUser(input: Record<string, any>, creating: boolean) {
  const permitted = ['id','username','password','role','branchId','tutor_id','full_name','email','scrc_url','teaching_rate','admin_rate'];
  if (Object.keys(input).some(k => !permitted.includes(k)) || !creating && 'id' in input) return bad();
  if (creating && (!id(input.id) || !id(input.username) || !id(input.branchId) || typeof input.password !== 'string' || !input.role)) return bad();
  for (const k of ['id','username','branchId']) if (k in input && !id(input[k])) return bad();
  if ('role' in input && !['master','admin','tutor','trainee','terminal','resigned'].includes(input.role)) return bad();
  for (const k of ['tutor_id','full_name','email','scrc_url']) {
    if (!(k in input)) continue;
    if (input[k] !== null && (typeof input[k] !== 'string' || input[k].length > (k === 'scrc_url' ? 2048 : 200))) return bad();
    if (k === 'scrc_url' && input[k] && !/^https:\/\//.test(input[k])) return bad();
  }
  for (const k of ['teaching_rate','admin_rate']) if (k in input && (typeof input[k] !== 'number' || !Number.isFinite(input[k]) || input[k] < 0 || input[k] > 100000)) return bad();
  if ('password' in input && (typeof input.password !== 'string' || input.password.trim().length < 4 || Buffer.byteLength(input.password.trim()) > 72)) return bad();
  return input;
}
export function createPortalAccounts(options: { database: Db; auth: ReturnType<typeof createPortalAuth>; signingSecret: string }) {
  const { database: db, auth } = options;
  async function one(table: Table, recordId: string) {
    const rows = await read(db.from(table).select(columns[table]).eq('id', recordId).limit(2));
    if (rows.length > 1 || rows.some(r => r.id !== recordId)) return fail(503,'ACCOUNT_UNAVAILABLE','資料回應不一致。');
    return rows[0] ?? null;
  }
  async function branch(branchId: string) { if (!await one('branches', branchId)) return bad(); }
  function checkSelect(table: Table, params: URLSearchParams) {
    const select = params.get('select');
    if (select && select !== '*' && select.split(',').some(c => !columns[table].split(',').includes(c))) return bad();
  }
  async function list(table: Table, actor: PortalAuthentication | null, params: URLSearchParams) {
    if (!(table in columns)) return bad();
    if (!actor && table !== 'branches') denied();
    if (table === 'tutor_invites') administrator(actor!);
    checkSelect(table, params);
    let q = db.from(table).select(columns[table]);
    if (table === 'users' && actor!.user.role !== 'master') {
      if (['admin', 'terminal'].includes(actor!.user.role) && isSharedAttendanceBranch(actor!.user.branchId)) {
        q = q.in('branchId', SHARED_ATTENDANCE_BRANCHES);
      } else {
        q = q.eq('branchId', actor!.user.branchId);
      }
    }
    if (table === 'tutor_invites' && actor!.user.role !== 'master') q = q.eq('branch_id', actor!.user.branchId);
    const allowedFilters = table === 'users' ? ['id','username','branchId','role','tutor_id'] : table === 'branches' ? ['id','type'] : ['id','status','branch_id'];
    let ordered = false;
    for (const [name, value] of params) {
      if (params.getAll(name).length !== 1) return bad();
      if (['select','limit','offset'].includes(name)) continue;
      if (name === 'order') {
        for (const entry of value.split(',')) {
          const [col,direction,...rest] = entry.split('.');
          if (!['id','username','full_name','branchId','created_at'].includes(col) || !columns[table].split(',').includes(col) || !['asc','desc',undefined].includes(direction) || rest.length) return bad();
          q = q.order(col,{ascending:direction !== 'desc'}); ordered = true;
        } continue;
      }
      if (!allowedFilters.includes(name)) return bad();
      if (value.startsWith('eq.')) q = q.eq(name,value.slice(3));
      else if (value.startsWith('in.(') && value.endsWith(')')) {
        const values = value.slice(4,-1).split(',').map(v => v.replace(/^"(.*)"$/, '$1'));
        if (values.length > 100 || values.some(v => !id(v))) return bad(); q = q.in(name, values);
      } else return bad();
    }
    const offset = Number(params.get('offset') ?? 0), limit = Number(params.get('limit') ?? 1000);
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000 || !Number.isInteger(limit) || limit < 1 || limit > 1000) return bad();
    if (!ordered) q=q.order('id',{ascending:true});
    const rows = await read(q.range(offset,offset+limit-1));
    return table === 'users' ? rows.map(row=>publicRow(row,actor!)) : rows;
  }
  async function mutate(table: Table, method: string, actor: PortalAuthentication, params: URLSearchParams, body: unknown) {
    if (!(table in columns) || !['POST','PATCH','DELETE'].includes(method)) return bad();
    checkSelect(table,params);
    if (method === 'POST' && [...params.keys()].some(k=>!['select','columns'].includes(k))) return bad();
    if (method === 'POST' && params.has('columns') && params.get('columns')!.split(',').some(k=>!columns[table].split(',').concat('password').includes(k.replaceAll('"','')))) return bad();
    const recordId = method === 'POST' ? null : exactId(params);
    if (table === 'users') {
      const existing = recordId ? await auth.getUser(recordId) : null;
      if (recordId && !existing) return fail(404,'ACCOUNT_NOT_FOUND','找不到帳戶。');
      let data = method === 'DELETE' ? {role:'resigned'} : cleanUser(bodyRow(body),method === 'POST');
      const ownProfile = method === 'PATCH' && recordId === actor.user.id && Object.keys(data).every(k=>['email','scrc_url'].includes(k));
      if (!ownProfile) {
        administrator(actor); if (existing) permittedTarget(actor,existing);
        if (actor.user.role !== 'master' && (data.role === 'master' || data.branchId && data.branchId !== actor.user.branchId)) denied();
        if (recordId === actor.user.id && ('password' in data || data.role && data.role !== actor.user.role || data.branchId && data.branchId !== actor.user.branchId)) return fail(409,'USE_PERSONAL_SETTINGS','請使用個人設定修改密碼；不能在此停用或轉移自己。');
        if (existing?.role === 'master' && data.role && data.role !== 'master') return fail(409,'MASTER_ACCOUNT_PROTECTED','校長帳戶角色需要獨立核對，未有更改。');
      }
      if (data.branchId) await branch(data.branchId);
      if ('password' in data) data.password = await bcrypt.hash(data.password.trim(),10);
      let q = method === 'POST' ? db.from('users').insert(data) : db.from('users').update(data).eq('id',recordId).eq('role',existing.role).eq('password',existing.password).eq('branchId',existing.branchId);
      const rows=await read(q.select(PORTAL_SAFE_USER_COLUMNS));
      if (rows.length !== 1 || rows[0].id !== (recordId ?? data.id) || Object.entries(data).some(([key,value]) => key !== 'password' && (value === null ? rows[0][key] !== null : String(rows[0][key]) !== String(value)))) return fail(409,'ACCOUNT_CHANGED','帳戶已被其他操作更新，請重新讀取後核對。');
      if ('password' in data) { const confirmed = await auth.getUser(recordId ?? data.id); if (confirmed?.password !== data.password) return fail(503,'PASSWORD_WRITE_UNCONFIRMED','密碼更新未能確認，請重新登入核對。'); }
      return rows.map(row=>publicRow(row,actor));
    }
    if (table === 'branches') {
      if (actor.user.role !== 'master') denied();
      if (method === 'DELETE') {
        const before=await one('branches',recordId!);
        if(!before)return fail(404,'BRANCH_NOT_FOUND','找不到分校。');
        let result:any;try{result=await db.rpc('portal_delete_unused_branch',{p_id:recordId}).abortSignal(AbortSignal.timeout(10_000));}catch{}
        if(!result?.error && Array.isArray(result?.data) && result.data.length===1 && result.data[0].id===recordId)return result.data;
        const after=await one('branches',recordId!);
        if(!after)return [before];
        if(result?.error?.code==='P0001')return fail(409,'BRANCH_IN_USE','分校仍有相關紀錄或受保護，請保留分校。');
        return fail(503,'BRANCH_DELETE_UNCONFIRMED','分校刪除未能確認，請重新讀取後核對。');
      }
      const data=bodyRow(body);
      if(Object.keys(data).some(k=>!['id','name','type'].includes(k)) || !id(data.name) || !['main','branch','warehouse'].includes(data.type) || method==='POST' && !id(data.id) || method==='PATCH' && 'id' in data) return bad();
      const q=method==='POST'?db.from('branches').insert(data):db.from('branches').update(data).eq('id',recordId);
      const rows=await read(q.select(columns.branches));
      if(rows.length!==1 || rows[0].id!==(recordId??data.id) || Object.entries(data).some(([key,value])=>rows[0][key]!==value)) return fail(409,'BRANCH_CHANGED','分校更新未能確認。'); return rows;
    }
    administrator(actor);
    if(method!=='POST') return fail(405,'INVITE_MUTATION_UNSUPPORTED','邀請只可由註冊流程核銷。');
    const data=bodyRow(body);
    if(Object.keys(data).some(k=>!['id','token','branch_id','role','expires_at','created_at','created_by','status','note'].includes(k)) || !id(data.id) || typeof data.token!=='string' || !/^inv_[A-Za-z0-9_-]{40,100}$/.test(data.token) || !id(data.branch_id) || !['tutor','trainee'].includes(data.role)) return bad();
    if(actor.user.role!=='master' && data.branch_id!==actor.user.branchId) denied(); await branch(data.branch_id);
    const expires = data.expires_at == null ? null : new Date(data.expires_at).getTime();
    if(expires!==null && (!Number.isFinite(expires) || expires<=Date.now() || expires>Date.now()+91*86400000)) return bad();
    const row={id:data.id,token:data.token,branch_id:data.branch_id,role:data.role,expires_at:expires===null?null:new Date(expires).toISOString(),status:'active',created_at:new Date().toISOString(),created_by:actor.user.id,note:typeof data.note==='string'?data.note.slice(0,1000):null};
    const rows=await read(db.from('tutor_invites').insert(row).select(columns.tutor_invites));
    if(rows.length!==1 || rows[0].id!==row.id || rows[0].token!==row.token) return fail(503,'INVITE_UNCONFIRMED','邀請未確認建立，請重新讀取。'); return rows;
  }
  async function invite(token: unknown, allowUsed = false) {
    if(typeof token!=='string' || !/^inv_[A-Za-z0-9_-]{40,100}$/.test(token)) return fail(404,'INVITE_NOT_FOUND','邀請無效，請向管理員索取新連結。');
    const rows=await read(db.from('tutor_invites').select(columns.tutor_invites).eq('token',token).limit(2));
    const row=rows[0];
    if(rows.length!==1 || row.token!==token || !['tutor','trainee'].includes(row.role) || (row.expires_at !== null && (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at)<=Date.now())) || !(row.status==='active' || allowUsed && row.status==='used') ) return fail(410,'INVITE_UNAVAILABLE','邀請已使用、撤銷或過期。');
    const b=await one('branches',row.branch_id); if(!b) return bad();
    return {invite:{branch_id:row.branch_id,role:row.role,expires_at:row.expires_at},branch:b};
  }
  async function register(body: any) {
    if(!obj(body)||Object.keys(body).some(k=>!['inviteToken','user'].includes(k))||!obj(body.user)) return bad();
    const metadata=await invite(body.inviteToken,true);
    const input=body.user;
    if(Object.keys(input).some(k=>!['id','username','password','full_name','tutor_id','email','scrc_url'].includes(k))) return bad();
    const data=cleanUser({...input,branchId:metadata.invite.branch_id,role:metadata.invite.role},true);
    if(data.password.trim()==='icancode') return bad();
    const fingerprint=createHmac('sha256',options.signingSecret).update(JSON.stringify(Object.entries(data).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
    const hashed={...data,password:await bcrypt.hash(data.password.trim(),10)};
    const r=await db.rpc('portal_register_from_invite',{p_token:body.inviteToken,p_user:hashed,p_fingerprint:fingerprint}).abortSignal(AbortSignal.timeout(10_000));
    if(r.error?.code==='23505')return fail(409,'ACCOUNT_ALREADY_EXISTS','帳戶名稱已存在，請修改後重試。');
    if(r.error || !Array.isArray(r.data) || r.data.length!==1 || r.data[0].id!==data.id) return fail(409,'REGISTRATION_UNCONFIRMED','未能確認註冊；請保留表格並重試或聯絡管理員。');
    return {user:toSafePortalUser(r.data[0])};
  }
  async function publicCourseUsers(courseId: unknown) {
    if(!id(courseId)) return bad();
    const courseRows=await read(db.from('school_courses').select('id,main_tutor_id,assistant_tutor_id,assistant_tutors').eq('id',courseId).limit(2));
    if(courseRows.length!==1 || courseRows[0].id!==courseId) return fail(404,'COURSE_NOT_FOUND','找不到課程。');
    const ids=new Set<string>();
    const add=(row:any)=>{for(const value of [row.main_tutor_id,row.assistant_tutor_id,row.check_in_tutor_id]) if(id(value)) ids.add(value); let assistants=row.assistant_tutors; if(typeof assistants==='string'){try{assistants=JSON.parse(assistants)}catch{assistants=[]}} if(Array.isArray(assistants))for(const a of assistants)if(id(a?.tutor_id))ids.add(a.tutor_id);};
    add(courseRows[0]);
    const signal=AbortSignal.timeout(10_000);let offset=0;
    for(;;){const r=await db.from('school_course_sessions').select('id,main_tutor_id,assistant_tutor_id,assistant_tutors,check_in_tutor_id').eq('course_id',courseId).order('id').range(offset,offset+99).abortSignal(signal);if(r.error||!Array.isArray(r.data))return fail(503,'COURSE_UNAVAILABLE','課程名單未能讀取。');if(!r.data.length)break; r.data.forEach(add);offset+=r.data.length;if(offset>2000)return fail(503,'COURSE_TOO_LARGE','課程名單超出安全讀取範圍。');}
    if(!ids.size)return {users:[]};
    const found=await read(db.from('users').select('id,username,full_name').in('id',[...ids]).order('id').limit(1000));
    return {users:found.map(({id,username,full_name})=>({id,username,full_name}))};
  }
  return {list,mutate,invite,register,publicCourseUsers};
}
