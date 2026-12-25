import {randomBytes,randomUUID} from 'node:crypto';
import express,{type Request,type Response} from 'express';
import {z} from 'zod';
import {digest,type Actor} from './auth.js';
import {browserProfile} from './catalogue.js';
import {approveInput,confirmCheckout,showPreview} from './commerce.js';
import type {Db} from './db.js';
import {commerceTools,menuTool} from './tools.js';
import {requestOrigin} from './hosting.js';

const secret=()=>randomBytes(32).toString('base64url');
const keySchema=z.object({key:z.string().regex(/^[a-zA-Z0-9_-]{43}$/)}).strict();
const lifetime=8*60*60*1000;
const cookieName='twiggy_session';
const readCookie=(req:Request)=>req.headers.cookie?.match(/(?:^|;\s*)twiggy_session=([\w-]{43})(?:;|$)/)?.[1];
const options={httpOnly:true,sameSite:'strict' as const,path:'/',secure:process.env.NODE_ENV==='production'};

export async function browserActor(db:Db,req:Request):Promise<Actor|null>{
  const token=readCookie(req);
  if(!token || req.get('authorization')) return null;
  const [row]=await db.query<Actor>(`SELECT u.id,u.profile,u.scope FROM browser_sessions s
    JOIN eval_users u ON u.id=s.user_id WHERE s.digest=$1 AND s.expires_at>now()
    AND u.scope='interactive' AND u.expires_at>now()`,[digest(token)]);
  return row?{...row,profile:browserProfile.parse(row.profile)}:null;
}

async function signIn(db:Db,id:string,res:Response){
  const token=secret();
  await db.query('DELETE FROM browser_sessions WHERE expires_at<=now()');
  await db.query("INSERT INTO browser_sessions VALUES($1,$2,now()+interval '8 hours')",[digest(token),id]);
  res.cookie(cookieName,token,{...options,maxAge:lifetime});
}

export function browserRoutes(db:Db){
  const router=express.Router();
  router.use((req,res,next)=>{
    if(req.method!=='GET' && (req.get('origin')!==requestOrigin(req) || !req.is('application/json'))){
      res.status(403).json({error:'ORIGIN_DENIED'});return;
    }
    next();
  });
  // Local demo limits are separate from the grader's database quota.
  const attempts=new Map<string,number>();
  let windowEnd=0;
  router.post(['/signup','/login'],(req,res,next)=>{
    if(Date.now()>=windowEnd){attempts.clear();windowEnd=Date.now()+60000;}
    const source=req.socket.remoteAddress??'local';
    const count=(attempts.get(source)??0)+1;
    attempts.set(source,count);
    if(count>20){res.status(429).json({error:'TRY_AGAIN_LATER'});return;}
    next();
  });
  router.post('/signup',async(req,res)=>{
    const profile=browserProfile.safeParse(req.body);
    if(!profile.success){res.status(400).json({error:'INVALID_PROFILE'});return;}
    const id=randomUUID(),key=secret();
    // The one-time display key is random. It cannot be chosen by the user or used as an MCP token.
    await db.query(`WITH created AS (
      INSERT INTO eval_users(id,token_digest,profile,expires_at,scope)
      VALUES($1,$2,$3::jsonb,'infinity','interactive') RETURNING id)
      INSERT INTO accounts(user_id,key_digest) SELECT id,$4 FROM created`,
      [id,digest(secret()),JSON.stringify(profile.data),digest(key)]);
    await signIn(db,id,res);
    res.status(201).json({profile:profile.data,key});
  });
  router.post('/login',async(req,res)=>{
    const body=keySchema.safeParse(req.body);
    const [user]=body.success?await db.query<Actor>(`SELECT id,profile FROM accounts a JOIN eval_users u
      ON a.user_id=u.id WHERE a.key_digest=$1 AND u.expires_at>now() AND u.scope='interactive'`,[digest(body.data.key)]):[];
    if(!user){res.status(401).json({error:'INVALID_KEY'});return;}
    await signIn(db,user.id,res);
    res.json({profile:user.profile});
  });
  router.post('/logout',async(req,res)=>{
    const token=readCookie(req);
    if(token) await db.query('DELETE FROM browser_sessions WHERE digest=$1',[digest(token)]);
    res.clearCookie(cookieName,options).json({status:'ok'});
  });
  router.use(async(req,res,next)=>{
    const actor=await browserActor(db,req);
    if(!actor){res.status(401).json({error:'SIGN_IN_REQUIRED'});return;}
    res.locals.actor=actor;
    next();
  });
  router.get('/me',async(_req,res)=>{
    const actor:Actor=res.locals.actor;
    const [last]=await db.query<{id:string}>('SELECT id FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1',[actor.id]);
    res.json({profile:actor.profile,last_order_id:last?.id});
  });
  router.post('/agent',async(req,res)=>{
    const input=z.object({action:z.enum(['issue','revoke'])}).strict().safeParse(req.body);
    if(!input.success){res.status(400).json({error:'INVALID_ACTION'});return;}
    const issue=input.data.action==='issue', token=secret();
    await db.query(`WITH changed AS (
      UPDATE accounts SET agent_until=CASE WHEN $1::boolean THEN now()+interval '2 hours' ELSE NULL END
      WHERE user_id=$2 RETURNING user_id)
      UPDATE eval_users SET token_digest=$3 FROM changed WHERE id=changed.user_id`,
      [issue,res.locals.actor.id,digest(token)]);
    res.json(issue?{token}:{status:'ok'});
  });
  router.post('/tools/:name',async(req,res)=>{
    const actor:Actor=res.locals.actor;
    const tool=commerceTools.find(t=>t.name===req.params.name);
    if(req.params.name===menuTool.name && menuTool.inputSchema.safeParse(req.body).success){
      res.json(await menuTool.invoke(db,actor,req.body));return;
    }
    if(!tool||tool.name==='place_order'||!tool.inputSchema.safeParse(req.body).success){
      res.status(400).json({error:'INVALID_ACTION'});return;
    }
    res.json(tool.outputSchema.parse(await tool.run(db,actor,req.body)));
  });
  router.get('/receipt/:id',async(req,res)=>{
    const id=approveInput.shape.preview_id.safeParse(req.params.id);
    if(!id.success){res.status(400).json({error:'INVALID_PREVIEW'});return;}
    const result=await showPreview(db,res.locals.actor,id.data);
    res.status(result.status==='ok'?200:409).json(result);
  });
  router.post('/confirm',async(req,res)=>{
    const body=approveInput.safeParse(req.body);
    if(!body.success){res.status(400).json({error:'INVALID_APPROVAL'});return;}
    const result=await confirmCheckout(db,res.locals.actor,body.data.preview_id,body.data.confirm_high_value);
    res.status(result.status==='ok'?200:409).json(result);
  });
  return router;
}
