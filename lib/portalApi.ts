import express from 'express';
import { createPortalCoursePhotos } from './portalCoursePhotos';
import { portalBusinessColumns } from './portalBusinessColumns';
import type { createPortalBusiness } from './portalBusiness';
import type { createPortalPublicCourse } from './portalPublicCourse';
import { randomUUID } from 'node:crypto';
import { AgentApiError } from './agentTypes';
import { createPortalAuth } from './portalAuth';
import { createPortalAccounts } from './portalAccounts';
import { apiRateLimitClientKey, type ApiRateLimitConfig } from './apiRateLimit';

const COOKIE = '__Host-icc_portal';
export function readPortalCookie(req: express.Request, production = true): string {
  const name = production ? COOKIE : 'icc_portal_dev';
  const values = (req.headers.cookie ?? '').split(';').map(v=>v.trim()).filter(v=>v.startsWith(`${name}=`));
  if(values.length!==1)throw new AgentApiError(401,'PORTAL_LOGIN_REQUIRED','請重新登入 Portal。');
  return values[0].slice(name.length+1);
}
export function createPortalRouter(options: {
  auth: ReturnType<typeof createPortalAuth>;
  accounts: ReturnType<typeof createPortalAccounts>;
  business?: ReturnType<typeof createPortalBusiness>;
  publicCourse?: ReturnType<typeof createPortalPublicCourse>;
  coursePhotos?: Omit<Parameters<typeof createPortalCoursePhotos>[0], 'auth'>;
  rateLimitConfig: ApiRateLimitConfig;
  production?: boolean;
  allowedOrigins?: string[];
}) {
  const router=express.Router({caseSensitive:true,strict:true}), production=options.production ?? true;
  const origins=new Set(options.allowedOrigins ?? ['https://portal.icancode.app','https://icc-stock-system-production.up.railway.app']);
  if(!production){origins.add('http://localhost:5173');origins.add('http://127.0.0.1:5173');}
  const attempts=new Map<string,{start:number,count:number}>();let active=0;
  const cookieName=production?COOKIE:'icc_portal_dev';
  const cookieOptions={httpOnly:true,secure:production,sameSite:'strict' as const,path:'/',maxAge:12*60*60*1000};
  router.use((req,res,next)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.locals.requestId=randomUUID();res.setHeader('X-Request-ID',res.locals.requestId);
    if(!['GET','HEAD'].includes(req.method)&&(!req.headers.origin||!origins.has(req.headers.origin)))return next(new AgentApiError(403,'PORTAL_ORIGIN_DENIED','請從 Portal 網站提交操作。'));
    if(req.method==='POST'&&['/auth/login','/auth/verify-password','/register'].includes(req.path)){
      const now=Date.now(),key=apiRateLimitClientKey(req,options.rateLimitConfig.trustRailwayEdge);
      for(const [k,b]of attempts)if(now-b.start>=60_000)attempts.delete(k);
      const b=attempts.get(key)??{start:now,count:0};
      if(b.count>=10||attempts.size>=10000&&!attempts.has(key)){res.setHeader('Retry-After','60');return next(new AgentApiError(429,'PORTAL_LOGIN_RATE_LIMIT','嘗試次數較多，請一分鐘後再試。'));}
      b.count++;attempts.set(key,b);
    } next();
  });
  let activeData=0;
  const dataBody=express.json({limit:'24mb',strict:true});
  router.all('/data/:table',(req,res,next)=>{
    const table=String(req.params.table);
    if(!portalBusinessColumns.has(table))return next('route');
    // Login bootstrap expects a nullable announcement. Staff notices stay private.
    if(table==='announcements' && req.method==='GET' && !req.headers.cookie?.includes(cookieName+'=')){
      res.json([]);return;
    }
    const cookie=readPortalCookie(req,production);
    if(!options.business)throw new AgentApiError(503,'DATA_DISABLED','尚未啟用業務資料存取。');
    // Verify the signed envelope before buffering business payloads. The
    // database still validates the live account revision on every request.
    options.auth.rateIdentity(cookie);
    if(activeData>=36)throw new AgentApiError(429,'PORTAL_BUSY','系統忙碌，請稍後重試。');
    activeData++;
    dataBody(req,res,(error)=>{
      if(error){activeData--;next(error);return;}
      options.business!.handle(req,res,table,cookie).catch(next).finally(()=>{activeData--;});
    });
  });
  const coursePhotos = options.coursePhotos ? createPortalCoursePhotos({...options.coursePhotos,auth:options.auth}) : null;
  router.all('/course-sessions/:id/photo-upload',async(req,res)=>{
    if(req.method!=='POST'){res.setHeader('Allow','POST');throw new AgentApiError(405,'METHOD_NOT_ALLOWED','圖片上傳只接受 POST。');}
    const cookie=readPortalCookie(req,production);
    if(!coursePhotos)throw new AgentApiError(503,'UPLOAD_DISABLED','系統尚未設定圖片上傳服務。');
    await coursePhotos(req,res,cookie);
  });
  router.use(express.json({limit:'32kb',strict:true}));
  const run=async(res:express.Response,action:()=>Promise<unknown>)=>{if(active>=8)throw new AgentApiError(429,'PORTAL_BUSY','系統忙碌，請稍後重試。');active++;try{await action();}finally{active--;}};
  const actor=async(req:express.Request,allowDefault=false)=>{
    const result=await options.auth.authenticate(readPortalCookie(req,production));
    if(result.requiresPasswordChange&&!allowDefault)throw new AgentApiError(403,'PASSWORD_CHANGE_REQUIRED','請先更改預設密碼。');return result;
  };
  const sessionReply=(res:express.Response,result:any)=>{
    res.cookie(cookieName,result.token,cookieOptions);
    res.json({user:result.user,requiresPasswordChange:result.requiresPasswordChange,expiresAt:result.expiresAt});
  };
  router.post('/auth/login',async(req,res)=>run(res,async()=>sessionReply(res,await options.auth.login(req.body))));
  router.get('/auth/session',async(req,res)=>run(res,async()=>{const verified=await actor(req,true);res.json({user:verified.user,requiresPasswordChange:verified.requiresPasswordChange});}));
  router.post('/auth/password',async(req,res)=>run(res,async()=>sessionReply(res,await options.auth.changePassword(readPortalCookie(req,production),req.body))));
  router.post('/auth/verify-password',async(req,res)=>run(res,async()=>res.json(await options.auth.verifyCurrentPassword(readPortalCookie(req,production),req.body))));
  router.post('/auth/logout',(_req,res)=>{res.clearCookie(cookieName,{httpOnly:true,secure:production,sameSite:'strict',path:'/'});res.json({success:true});});
  router.get('/invite',async(req,res)=>run(res,async()=>{if(Object.keys(req.query).some(k=>k!=='token'))throw new AgentApiError(400,'INVALID_INVITE','邀請格式錯誤。');res.json(await options.accounts.invite(req.query.token));}));
  router.post('/register',async(req,res)=>run(res,async()=>res.status(201).json(await options.accounts.register(req.body))));
  router.get('/public-course-scrc',async(req,res)=>run(res,async()=>{
    if(req.method!=='GET'){res.setHeader('Allow','GET');res.status(405).end();return;}
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
    if(!options.publicCourse || Object.keys(req.query).sort().join(',')!=='courseId,ref,sessionId')
      throw new AgentApiError(400,'INVALID_SCRC_REQUEST','請從課表選擇導師。');
    res.json(await options.publicCourse.document(req.query.courseId,req.query.sessionId,req.query.ref));
  }));
  router.get('/public-course',async(req,res)=>run(res,async()=>{
    if(!options.publicCourse||typeof req.query.courseId!=='string'||Object.keys(req.query).length!==1)throw new AgentApiError(400,'INVALID_COURSE','課程格式錯誤。');
    res.json(await options.publicCourse.read(req.query.courseId));
  }));
  router.get('/public-course-users',async(req,res)=>run(res,async()=>{if(Object.keys(req.query).some(k=>k!=='courseId'))throw new AgentApiError(400,'INVALID_COURSE','課程格式錯誤。');if(!options.publicCourse||typeof req.query.courseId!=='string')throw new AgentApiError(400,'INVALID_COURSE','課程格式錯誤。');res.json(await options.publicCourse.users(req.query.courseId));}));
  router.all('/data/:table',async(req,res)=>run(res,async()=>{
    const table=String(req.params.table);
    if(!['users','branches','tutor_invites'].includes(table))throw new AgentApiError(404,'UNKNOWN_ACCOUNT_TABLE','找不到端點。');
    const params=new URL(req.originalUrl,'https://portal.invalid').searchParams;
    let result:any[];
    if(['GET','HEAD'].includes(req.method))result=await options.accounts.list(table as any,table==='branches'?null:await actor(req),params);
    else result=await options.accounts.mutate(table as any,req.method,await actor(req),params,req.body);
    if(req.headers.accept?.includes('application/vnd.pgrst.object+json')){
      if(result.length!==1){res.status(406).json({code:'PGRST116',message:'預期一筆資料，請重新讀取。',details:`The result contains ${result.length} rows`});return;}
      res.json(result[0]);return;
    }
    if(!['GET','HEAD'].includes(req.method)&&!req.headers.prefer?.includes('return=representation')){res.status(204).end();return;}
    res.status(req.method==='POST'?201:200).json(result);
  }));
  router.use((_req,_res,next)=>next(new AgentApiError(404,'PORTAL_ENDPOINT_NOT_FOUND','找不到端點。')));
  router.use((error:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    const known=error instanceof AgentApiError,status=known?error.status:error.type==='entity.too.large'?413:error instanceof SyntaxError?400:503;
    const code=known?error.code:'PORTAL_UNAVAILABLE',message=known?error.message:'未能確認操作結果，請重新讀取後核對。';
    res.status(status).json({code,message,error:{code,message},requestId:res.locals.requestId});
  });
  return router;
}

/** Protect the legacy administrative email/settings endpoints with the same fresh identity. */
export function portalMasterMiddleware(auth:ReturnType<typeof createPortalAuth>,production=true,allowedOrigins:string[]=[]):express.RequestHandler {
  return administrativeMiddleware(auth, production, allowedOrigins, false);
}

export function portalScheduleMiddleware(auth:ReturnType<typeof createPortalAuth>,production=true,allowedOrigins:string[]=[]):express.RequestHandler {
  return administrativeMiddleware(auth, production, allowedOrigins, true);
}

function administrativeMiddleware(auth:ReturnType<typeof createPortalAuth>,production:boolean,allowedOrigins:string[],manualSchedule:boolean):express.RequestHandler {
  const origins=new Set(['https://portal.icancode.app','https://icc-stock-system-production.up.railway.app',...allowedOrigins]);
  if(!production){origins.add('http://localhost:5173');origins.add('http://127.0.0.1:5173');}
  return async(req,res,next)=>{
    try {
      if(!['GET','HEAD'].includes(req.method)&&(!req.headers.origin||!origins.has(req.headers.origin)))throw new AgentApiError(403,'PORTAL_ORIGIN_DENIED','請從 Portal 提交。');
      const actor=await auth.authenticate(readPortalCookie(req,production));
      if (manualSchedule) {
        res.setHeader('Cache-Control','no-store');
        if (actor.requiresPasswordChange) throw new AgentApiError(403,'PASSWORD_CHANGE_REQUIRED','請先更改預設密碼。');
        if (actor.user.role !== 'master' && !(actor.user.role === 'admin' && actor.user.branchId?.trim())) {
          throw new AgentApiError(403,'SCHEDULE_ACCESS_DENIED','只限校長或所屬分校管理員發送班表。');
        }
        res.locals.scheduleUser = actor.user;
      } else if(actor.user.role!=='master'||actor.requiresPasswordChange) {
        throw new AgentApiError(403,'MASTER_REQUIRED','需要已驗證的校長帳戶。');
      }
      next();
    }catch(error){const known=error instanceof AgentApiError;res.status(known?error.status:503).json({error:known?error.message:'未能驗證身份。'});}
  };
}
