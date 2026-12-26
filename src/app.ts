import express,{type ErrorRequestHandler,type Request,type Response} from 'express';
import {z} from 'zod';
import {identify,issueGraderToken,type Actor} from './auth.js';
import {approveInput,approvePreview,showPreview} from './commerce.js';
import {profileSchema} from './catalogue.js';
import type {Db} from './db.js';
import {prepareChat,remember} from './conversation.js';
import {recover} from './recovery.js';
import type {Usage} from './usage.js';
import {allowTraffic} from './token-limits.js';
import {genieTurn} from './genie.js';
import {fixture,type Planner} from './planner.js';
import {defaultChatLimits,defaultTokenLimits,reserveChatSlot,reserveTokenSlot,type ChatLimits,type TokenLimits} from './token-limits.js';
import {serveMcp} from './mcp.js';
import {browserActor,browserRoutes,sessionKey,featureFlags} from './browser.js';
import {httpPolicy,requestOrigin,requestSource} from './hosting.js';
const chatInput=z.object({message:z.string().trim().min(1).max(500)}).strict();

export function makeApp(db:Db,limits:TokenLimits=defaultTokenLimits,planner:Planner=fixture,
  chatLimits:ChatLimits|undefined=process.env.NODE_ENV==='production'?defaultChatLimits:undefined,
  publicOrigin?:string,features=featureFlags(),policy=httpPolicy()) {
  for(const n of [limits.seconds,limits.perSource,limits.total,...(chatLimits?[chatLimits.perAccount,chatLimits.perMinute,chatLimits.perDay]:[])]){
    if(!Number.isSafeInteger(n)||n<1) throw new Error('Invalid request limit');
  }
  const app=express();
  app.locals.publicOrigin=publicOrigin;
  if(publicOrigin&&policy.trusted.length) app.set('trust proxy',policy.trusted);
  const publicHost=publicOrigin?new URL(publicOrigin).host:null;
  app.disable('x-powered-by');
  const json=express.json({limit:'16kb'});
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
    if(publicHost ? req.get('host')?.toLowerCase()!==publicHost : !['127.0.0.1','localhost','[::1]'].includes(req.hostname)){
      res.status(403).json({error:'HOST_DENIED'});
      return;
    }
    next();
  });
  app.use('/api/browser',json,browserRoutes(db,features));
  app.use(express.static('public',{index:'index.html'}));
  let cooldown=0;
  const runs=new Map<string,number>();
  async function actorFor(req:Request,res:Response):Promise<Actor|null>{
    const actor=await identify(db,req.get('authorization'));
    if(!actor){res.setHeader('WWW-Authenticate','Bearer');res.status(401).json({error:'UNAUTHORIZED'});}
    return actor;
  }
  app.get('/healthz',async(_req,res)=>{await db.query('SELECT 1');res.json({status:'ok',mode:planner.mode});});
  if(policy.grading) app.post('/api/eval/token',json,async(req,res)=>{
    const p=profileSchema.safeParse(req.body);
    if(!p.success){res.status(400).json({error:'INVALID_PROFILE',fields:p.error.issues.map(i=>i.path.join('.'))});return;}
    const slot=await reserveTokenSlot(db,requestSource(req),limits);
    if(!slot.allowed){
      res.setHeader('Retry-After',String(slot.retryAfter));
      res.status(429).json({error:'TOKEN_RATE_LIMIT'});
      return;
    }
    res.status(201).json(await issueGraderToken(db,p.data));
  });
  // This starter defaults to loopback. A browser Origin must be explicitly allowlisted.
  app.all('/mcp',json,async(req,res)=>{
    const origin=req.get('origin');
    const allowed=(process.env.MCP_ALLOWED_ORIGINS??'').split(',').map(x=>x.trim()).filter(Boolean);
    if(origin&&!allowed.includes(origin)){res.status(403).json({error:'ORIGIN_DENIED'});return;}
    const actor=await actorFor(req,res);
    if(actor) await serveMcp(db,actor,req,res);
  });
  app.get('/api/previews/:id',async(req,res)=>{
    const actor=await identify(db,req.get('authorization'),'approval');
    if(!actor){res.status(401).json({error:'UNAUTHORIZED'});return;}
    const id=approveInput.shape.preview_id.safeParse(req.params.id);
    if(!id.success){res.status(400).json({error:'INVALID_PREVIEW'});return;}
    const result=await showPreview(db,actor,id.data);
    res.status(result.status==='ok'?200:409).json(result);
  });
  // Human-only step: the agent token used by MCP and chat is rejected here.
  app.post('/api/approve',json,async(req,res)=>{
    const actor=await identify(db,req.get('authorization'),'approval');
    if(!actor){res.status(401).json({error:'UNAUTHORIZED'});return;}
    const body=approveInput.safeParse(req.body);
    if(!body.success){res.status(400).json({error:'INVALID_APPROVAL'});return;}
    const result=await approvePreview(db,actor,body.data.preview_id,body.data.confirm_high_value);
    res.status(result.status==='ok'?200:409).json(result);
  });
  app.post('/api/chat',json,async(req,res)=>{
    const browser=!req.get('authorization') && req.get('origin')===requestOrigin(req);
    const actor=browser?await browserActor(db,req):await actorFor(req,res);
    if(!actor&&browser) res.status(401).json({error:'SIGN_IN_REQUIRED'});
    if(!actor) return;
    const request=chatInput.safeParse(req.body);
    if(!request.success){res.status(400).json({error:'INVALID_MESSAGE'});return;}
    if(runs.has(actor.id)){res.status(409).json({error:'TURN_IN_PROGRESS'});return;}
    runs.set(actor.id,1);
    const stop=new AbortController();
    res.once('close',()=>stop.abort());
    const started=Date.now(),attempts:(Usage|null)[]=[];
    let outcome='interrupted';
    try{
      const ctx=await prepareChat(db,actor,sessionKey(req),request.data.message);
      const base=actor.scope==='grader'?fixture:planner;
      const remote=base.mode==='gemini'&&!ctx.local&&!ctx.sensitive&&!ctx.problem;
      const reserve=async()=>{
        if(cooldown>Date.now()) return {allowed:false,retryAfter:Math.ceil((cooldown-Date.now())/1000)};
        return chatLimits?reserveChatSlot(db,actor.id,chatLimits):{allowed:true,retryAfter:0};
      };
      const allowed=!chatLimits||await allowTraffic(db,actor.id);
      const slot=allowed&&remote?await reserve():{allowed,retryAfter:60};
      if(!slot.allowed){
        res.setHeader('Retry-After',String(slot.retryAfter));
        res.status(429).json({error:'CHAT_RATE_LIMIT'});return;
      }
      const measured:Planner={...base,plan(message,signal,_observe,context){
        if(!remote) return base.plan(message,signal);
        const i=attempts.push(null)-1;
        return base.plan(message,signal,u=>{attempts[i]=u;},context);
      }};
      const provider=recover(measured,async()=>(await reserve()).allowed,
        seconds=>{cooldown=Math.max(cooldown,Date.now()+1000*seconds);});
      if(res.destroyed) return;
      res.status(200).set({'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
      res.flushHeaders();
      for await (const event of genieTurn(db,actor,ctx,provider,stop.signal)){
        if(res.destroyed) break;
        if(event.type==='turn_end'&&'outcome' in event&&event.outcome){
          outcome=event.outcome;
          ctx.state.pending=outcome==='clarify';
          await remember(db,actor,ctx);
        }
        res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
      }
    } catch (error) {
      if(!res.headersSent) throw error;
      if(!res.destroyed) res.write('event: turn_error\ndata: '+JSON.stringify({
        type:'turn_error',error:'TURN_FAILED',retry_after:Math.max(0,Math.ceil((cooldown-Date.now())/1000))
      })+'\n\n');
    } finally {
      if(process.env.NODE_ENV==='production'&&attempts.length) console.info(JSON.stringify({
        event:'chat',model:planner.model,outcome,latency_ms:Date.now()-started,attempts
      }));
      runs.delete(actor.id);
      if(!res.destroyed) res.end();
    }
  });
  const onError:ErrorRequestHandler=(error,_req,res,next)=>{
    if(res.headersSent){next(error);return;}
    const status=error?.status===400||error?.status===413 ? error.status : 500;
    if(status===500) console.error('Request failed:', error instanceof Error?error.name:'unknown');
    res.status(status).json({error:status===500?'INTERNAL_ERROR':'INVALID_BODY'});
  };
  app.use(onError);
  return app;
}

