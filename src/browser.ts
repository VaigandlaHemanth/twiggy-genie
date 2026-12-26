import {randomBytes,randomUUID} from 'node:crypto';
import express,{type Request,type Response} from 'express';
import {z} from 'zod';
import {digest,type Actor} from './auth.js';
import {browserProfile} from './catalogue.js';
import {changeCart,approveInput,confirmCheckout,showPreview} from './commerce.js';
import type {Db} from './db.js';
import {commerceTools,menuTool} from './tools.js';
import {requestSource,requestOrigin} from './hosting.js';
import {credentials,hashPassword,matchesPassword} from './passwords.js';

import {orderHistory} from './orders.js';
import {groupRoutes} from './groups.js';
import {savedRoutes,addressLine,displayName} from './saved.js';
import {suggestions} from './suggestions.js';
import {shoppingActor} from './conversation.js';

export type Features={groups:boolean;voice:boolean;weather:boolean};
export const featureFlags=():Features=>({
  groups:process.env.TWIGGY_GROUPS==='1',voice:process.env.TWIGGY_VOICE==='1',weather:process.env.TWIGGY_WEATHER==='1'
});
const secret=()=>randomBytes(32).toString('base64url');
const keySchema=z.object({key:z.string().regex(/^[a-zA-Z0-9_-]{43}$/)}).strict();
const signupSchema=credentials.extend({
  address:addressLine,display_name:displayName.optional(),
  profile:browserProfile
});
const lifetime=8*60*60*1000;
const cookieName='twiggy_session';
const readCookie=(req:Request)=>req.headers.cookie?.match(/(?:^|;\s*)twiggy_session=([\w-]{43})(?:;|$)/)?.[1];
export function sessionKey(req:Request){return digest(req.get('authorization')??readCookie(req)!);}
const options={httpOnly:true,sameSite:'strict' as const,path:'/',secure:process.env.NODE_ENV==='production'};

export async function browserActor(db:Db,req:Request):Promise<Actor|null>{
  const token=readCookie(req);
  if(!token || req.get('authorization')) return null;
  const [row]=await db.query<Actor>(`SELECT u.id,u.profile,u.scope,u.profile_version FROM browser_sessions s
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

async function loginAccount(db:Db,body:unknown){
  const legacy=keySchema.safeParse(body);
  if(legacy.success){
    const [user]=await db.query<Actor>(`SELECT id,profile FROM accounts a JOIN eval_users u
      ON a.user_id=u.id WHERE a.key_digest=$1 AND a.email_digest IS NULL
      AND u.expires_at>now() AND u.scope='interactive'`,[digest(legacy.data.key)]);
    return user;
  }
  const input=credentials.safeParse(body);
  if(!input.success) return;
  const [user]=await db.query<Actor & {password_hash:string}>(`SELECT id,profile,password_hash
    FROM accounts a JOIN eval_users u ON a.user_id=u.id WHERE a.email_digest=$1
    AND u.expires_at>now() AND u.scope='interactive'`,[digest(input.data.email)]);
  if(await matchesPassword(input.data.password,user?.password_hash)) return user;
}

export function browserRoutes(db:Db,features=featureFlags()){
  const router=express.Router();
  router.use((req,res,next)=>{
    if(req.method!=='GET' && (req.get('origin')!==requestOrigin(req) || !req.is('application/json'))){
      res.status(403).json({error:'ORIGIN_DENIED'});return;
    }
    next();
  });
  // Local demo limits are separate from the grader's database quota.
  const attempts=new Map<string,number>();
  let windowEnd=0,activePasswords=0;
  // Count the actual work until it settles, even if the client disconnects.
  async function passwordWork<T>(res:Response,work:()=>Promise<T>){
    if(activePasswords>=2){
      res.set('Retry-After','2').status(429).json({error:'LOGIN_BUSY'});return;
    }
    activePasswords++;
    try{return await work();}finally{activePasswords--;}
  }
  router.post(['/signup','/login','/demo'],(req,res,next)=>{
    if(Date.now()>=windowEnd){attempts.clear();windowEnd=Date.now()+60000;}
    const source=requestSource(req);
    const count=(attempts.get(source)??0)+1;
    attempts.set(source,count);
    if(count>20){res.status(429).json({error:'TRY_AGAIN_LATER'});return;}
    next();
  });
  // Each reviewer receives a separate, time-limited browser identity. There is
  // no reusable credential, shared order history or privileged grader scope.
  router.post('/demo',async(req,res)=>{
    if(!z.object({}).strict().safeParse(req.body).success){
      res.status(400).json({error:'INVALID_ACTION'});return;
    }
    if(await browserActor(db,req)){
      res.status(409).json({error:'ALREADY_SIGNED_IN'});return;
    }
    const id=randomUUID(),address='12 Garden Road',display_name='Guest';
    const profile=browserProfile.parse({city:'Hyderabad',diet:'veg',budget:3000,allergens:['peanut']});
    await db.transaction!(async tx=>{
      await tx.query(`INSERT INTO eval_users(id,token_digest,profile,expires_at,scope)
        VALUES($1,$2,$3::jsonb,now()+interval '8 hours','interactive')`,
        [id,digest(secret()),JSON.stringify(profile)]);
      await tx.query('INSERT INTO accounts(user_id,delivery_address,display_name) VALUES($1,$2,$3)',
        [id,address,display_name]);
      await signIn(tx,id,res);
    });
    res.status(201).json({profile,address,display_name});
  });
  router.post('/signup',async(req,res)=>{
    const input=signupSchema.safeParse(req.body);
    if(!input.success){res.status(400).json({error:'INVALID_PROFILE'});return;}
    const {profile,address,email,password}=input.data;
    const id=randomUUID(),passwordHash=await passwordWork(res,()=>hashPassword(password));
    if(!passwordHash) return;
    // One statement so a concurrent duplicate email cannot leave an orphan profile.
    try{
      await db.query(`WITH created AS (
        INSERT INTO eval_users(id,token_digest,profile,expires_at,scope)
        VALUES($1,$2,$3::jsonb,'infinity','interactive') RETURNING id)
        INSERT INTO accounts(user_id,email_digest,password_hash,delivery_address,display_name)
        SELECT id,$4,$5,$6,$7 FROM created`,
        [id,digest(secret()),JSON.stringify(profile),digest(email),passwordHash,address,input.data.display_name??null]);
    }catch(err){
      if((err as {code?:string})?.code==='23505'){
        res.status(409).json({error:'ACCOUNT_UNAVAILABLE'});return;
      }
      throw err;
    }
    await signIn(db,id,res);
    res.status(201).json({profile,address,display_name:input.data.display_name});
  });
  router.post('/login',async(req,res)=>{
    const user=await passwordWork(res,()=>loginAccount(db,req.body));
    if(res.headersSent) return;
    if(!user){res.status(401).json({error:'INVALID_LOGIN'});return;}
    await signIn(db,user.id,res);
    res.json({profile:user.profile});
  });
  router.post('/logout',async(req,res)=>{
    const token=readCookie(req);
    // Demo accounts have no way to sign back in. End any linked MCP access
    // with their session, while regular accounts manage MCP access separately.
    if(token) await db.query(`WITH ended AS (
        DELETE FROM browser_sessions WHERE digest=$1 RETURNING digest,user_id
      ), cleared AS (
        DELETE FROM chat_memory WHERE session_key IN (SELECT digest FROM ended)
      )
      UPDATE eval_users u SET expires_at=least(u.expires_at,now())
      FROM ended e JOIN accounts a ON e.user_id=a.user_id
      WHERE u.id=e.user_id AND a.email_digest IS NULL AND a.key_digest IS NULL`,[digest(token)]);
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
    const [account]=await db.query<{address:string|null;display_name:string|null;last_order_id:string|null}>(`
      SELECT delivery_address AS address,display_name,
        (SELECT id FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1) AS last_order_id
      FROM accounts WHERE user_id=$1`,[actor.id]);
    res.json({profile:actor.profile,display_name:account?.display_name??undefined,address:account?.address??undefined,last_order_id:account?.last_order_id??undefined});
  });
  router.use('/saved',savedRoutes(db));
  router.post('/cart/change',async(req,res)=>{
    const actor=await shoppingActor(db,res.locals.actor,sessionKey(req));
    const result=await changeCart(db,actor,req.body,res.locals.actor.profile);
    res.status(result.status==='ok'?200:409).json(result);
  });
  router.get('/features',(_req,res)=>{res.json(features);});
  if(features.groups) router.use('/groups',groupRoutes(db));
  router.get('/suggestions',async(req,res)=>{
    const actor=await shoppingActor(db,res.locals.actor,sessionKey(req));
    res.json(await suggestions(db,actor,features.weather));
  });
  router.post('/forget',async(req,res)=>{
    await db.query('DELETE FROM chat_memory WHERE session_key=$1 AND user_id=$2',[sessionKey(req),res.locals.actor.id]);
    res.json({status:'ok'});
  });
  router.patch('/profile',async(req,res)=>{
    const p=signupSchema.pick({profile:true,address:true,display_name:true}).strict().safeParse(req.body);
    if(!p.success){res.status(400).json({error:'INVALID_PROFILE'});return;}
    const actor:Actor=res.locals.actor;
    const updated=await db.transaction!(async tx=>{
      const [changed]=await tx.query(`UPDATE eval_users SET profile=$2::jsonb,profile_version=profile_version+1
        WHERE id=$1 AND profile_version=$3 RETURNING id`,[actor.id,JSON.stringify(p.data.profile),actor.profile_version]);
      if(!changed) return false;
      await tx.query('UPDATE accounts SET delivery_address=$2,display_name=coalesce($3,display_name) WHERE user_id=$1',[actor.id,p.data.address,p.data.display_name??null]);
      await tx.query('UPDATE carts SET version=version+1 WHERE user_id=$1',[actor.id]);
      await tx.query('DELETE FROM chat_memory WHERE user_id=$1',[actor.id]);
      return true;
    });
    if(!updated){res.status(409).json({error:'CART_CONFLICT'});return;}
    res.json(p.data);
  });
  router.get('/orders',async(req,res)=>{
    const cursor=z.uuid().optional().safeParse(req.query.cursor);
    const result=cursor.success?await orderHistory(db,res.locals.actor,cursor.data):null;
    if(!result){res.status(400).json({error:'INVALID_CURSOR'});return;}
    res.json(result);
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
    // Checkout fingerprints stay bound to the stored profile. The cart keeps
    // its own tighter restrictions once the first item is added.
    const scoped=['get_menu','search_restaurants','add_to_cart','set_cart_item','view_cart'].includes(req.params.name);
    const actor:Actor=scoped?await shoppingActor(db,res.locals.actor,sessionKey(req)):res.locals.actor;
    const tool=commerceTools.find(t=>t.name===req.params.name);
    if(req.params.name===menuTool.name && menuTool.inputSchema.safeParse(req.body).success){
      res.json(await menuTool.invoke(db,actor,req.body));return;
    }
    if(!tool||tool.name==='place_order'||!tool.inputSchema.safeParse(req.body).success){
      res.status(400).json({error:'INVALID_ACTION'});return;
    }
    const result=tool.outputSchema.parse(await tool.run(db,tool.name==='view_cart'?res.locals.actor:actor,req.body));
    // A cart that no longer qualifies has no quote. Keep its removal buttons readable.
    if(tool.name==='view_cart'&&'items' in result&&result.items&&!result.quote){
      const ids=Object.keys(result.items);
      if(ids.length){
        const names=await db.query<{id:string;name:string}>(
          "SELECT id, body->>'name' AS name FROM dishes WHERE id=ANY($1::text[])",[ids]);
        res.json({...result,shopping_profile:actor.profile,item_names:Object.fromEntries(names.map(d=>[d.id,d.name]))});return;
      }
    }
    res.json(tool.name==='view_cart'?{...result,shopping_profile:actor.profile}:result);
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
