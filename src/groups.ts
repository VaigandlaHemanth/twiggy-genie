import {randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import express from 'express';
import {z} from 'zod';
import {digest,type Actor} from './auth.js';
import type {Db} from './db.js';
import {getMenu,menuInput,tighten,type Profile} from './catalogue.js';
import {cartInput,approveInput,price} from './commerce.js';

type Draft={id:string;host:string;restaurant_id:string;version:number;closed:boolean;active:boolean};
type Member={user_id:string;profile:Profile;profile_version:number;items:Record<string,number>};
const version=z.object({version:z.number().int().positive()}).strict();
const edit=version.extend(cartInput.shape);
const join=z.object({invite:z.string().regex(/^[\w-]{43}$/)}).strict();
const failure=(error='GROUP_UNAVAILABLE')=>({error});

// Serialize joins, edits and approvals on the draft. Profile rows stay stable until commit.
async function members(tx:Db,group:Draft){
  const rows=await tx.query<Member & {active:boolean}>(`SELECT m.user_id,m.items,u.profile,u.profile_version,
      u.expires_at>clock_timestamp() AS active
    FROM group_members m JOIN eval_users u ON u.id=m.user_id
    WHERE group_id=$1 ORDER BY m.joined_at,m.user_id FOR SHARE OF u`,[group.id]);
  const active=rows.filter(m=>m.active);
  if(!active.some(m=>m.user_id===group.host)){
    await tx.query('UPDATE group_drafts SET closed=true,invite_hash=NULL,version=version+1 WHERE id=$1',[group.id]);
    return [];
  }
  // The caller holds the draft lock. Drop expired guests and their items
  // together, invalidating any receipt or participant index from before expiry.
  if(active.length!==rows.length){
    await tx.query('DELETE FROM group_members WHERE group_id=$1 AND user_id=ANY($2::uuid[])',
      [group.id,rows.filter(m=>!m.active).map(m=>m.user_id)]);
    await bump(tx,group);
  }
  return active;
}
function restrictions(group:Draft,people:Member[]){
  const host=people.find(m=>m.user_id===group.host)!;
  return people.reduce((p,m)=>tighten(p,{...m.profile,budget:host.profile.budget}),host.profile);
}
function combined(people:Member[]){
  const items:Record<string,number>={};
  for(const member of people) for(const [id,n] of Object.entries(member.items)) items[id]=(items[id]??0)+n;
  return items;
}
async function quoteFor(tx:Db,group:Draft,people:Member[]){
  const items=combined(people);
  if(!Object.keys(items).length) return 'EMPTY_CART';
  if(Object.values(items).some(n=>n>10)) return 'QUANTITY_LIMIT';
  const profile=restrictions(group,people);
  if(people.some(m=>m.profile.city!==profile.city)) return 'GROUP_CONFLICT';
  const quote=await price(tx,{id:group.host,scope:'interactive',profile},group.restaurant_id,items);
  if(typeof quote==='string') return 'GROUP_CONFLICT';
  for(const m of people){
    const amount=quote.lines.reduce((n,l)=>n+l.unit_price_paise*(m.items[l.dish_id]??0),0);
    if(amount>Math.round(m.profile.budget*100)) return 'GROUP_CONFLICT';
  }
  // Avoid exposing another member's diet, budget or allergen list in a shared response.
  const host=people.find(m=>m.user_id===group.host)!.profile;
  quote.receipt.diet=host.diet;
  quote.receipt.excluded_allergens=host.allergens;
  quote.receipt.max_eta_minutes=host.max_eta_minutes??null;
  return quote;
}
async function snapshot(tx:Db,group:Draft,people:Member[],user:string){
  const profile=restrictions(group,people);
  // A new member's preferences must not silently change a viewer's menu.
  // The joint constraints are still checked for every edit and checkout.
  const viewer=people.find(m=>m.user_id===user)!;
  const menu=await getMenu(tx,viewer.profile,{restaurant_id:group.restaurant_id});
  const quote=await quoteFor(tx,group,people);
  const mine=people.find(m=>m.user_id===user)!.items;
  const all=combined(people);
  const rows=await tx.query<{id:string;name:string;unit:number}>(`SELECT id,body->>'name' AS name,
    (body->>'price')::integer*100 AS unit FROM dishes WHERE id=ANY($1::text[]) ORDER BY id`,[Object.keys(all)]);
  const myBudget=Math.round(people.find(m=>m.user_id===user)!.profile.budget*100);
  const mySubtotal=rows.reduce((sum,r)=>sum+r.unit*(mine[r.id]??0),0);
  const room=Math.min(myBudget-mySubtotal,Math.round(profile.budget*100)-(typeof quote==='string'?0:quote.total_paise));
  const available=menu.restaurant?.is_open?menu.dishes.filter(d=>d.price_paise<=room&&(all[d.id]??0)<10):[];
  // Identify participants locally within the draft. Never return profile names or user IDs.
  const participants=people.map(m=>({
    host:m.user_id===group.host,me:m.user_id===user,
    quantity:Object.values(m.items).reduce((sum,n)=>sum+n,0),
    subtotal_paise:rows.reduce((sum,r)=>sum+r.unit*(m.items[r.id]??0),0)
  }));
  return {id:group.id,participants,can_leave:group.host!==user,version:group.version,host:group.host===user,count:people.length,
    restaurant:menu.restaurant?.name,restaurant_id:group.restaurant_id,cuisine:menu.restaurant?.cuisine,
    menu:available,
    lines:rows.map(r=>({...r,quantity:all[r.id],mine:mine[r.id]??0})),
    conflict:typeof quote==='string'&&quote!=='EMPTY_CART',
    total_paise:typeof quote==='string'?0:quote.total_paise};
}
async function bump(tx:Db,group:Draft){
  await tx.query('UPDATE group_drafts SET version=version+1 WHERE id=$1',[group.id]);
  group.version++;
}
async function checkout(tx:Db,group:Draft,people:Member[],body:unknown,review:boolean){
  const quote=await quoteFor(tx,group,people);
  if(typeof quote==='string') return failure(quote);
  const participants=people.map(m=>[m.user_id,m.profile_version]);
  if(review){
    const id=randomUUID();
    await tx.query(`INSERT INTO group_receipts(id,group_id,version,quote,participants,expires_at)
      VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`,
      [id,group.id,group.version,JSON.stringify(quote),JSON.stringify(participants)]);
    return {status:'ok',preview_id:id,quote};
  }
  const input=approveInput.safeParse(body);
  if(!input.success) return failure('INVALID_APPROVAL');
  const id=input.data.preview_id;
  const [receipt]=await tx.query<{quote:unknown;challenged:boolean;participants:unknown}>(`
    SELECT quote,challenged,participants FROM group_receipts
    WHERE id=$1 AND group_id=$2 AND version=$3 AND expires_at>clock_timestamp()`,[id,group.id,group.version]);
  if(!receipt||!isDeepStrictEqual(receipt.quote,quote)||!isDeepStrictEqual(participants,receipt.participants)){
    return {status:'STALE_PREVIEW'};
  }
  if(quote.receipt.high_value&&(!receipt.challenged||!input.data.confirm_high_value)){
    if(!input.data.confirm_high_value) await tx.query('UPDATE group_receipts SET challenged=true WHERE id=$1',[id]);
    return {status:'HIGH_VALUE_CONFIRMATION_REQUIRED',quote,preview_id:id};
  }
  // The shared order ledger references previews. Archive the approved group quote
  // as an already expired, non-cart preview in the same statement as its order.
  const [order]=await tx.query<{id:string}>(`WITH archived AS (
    INSERT INTO previews(id,user_id,cart_version,fingerprint,quote,expires_at,approved_at)
    SELECT r.id,$2,-1,'group',r.quote,now(),now()
    FROM group_receipts r JOIN group_drafts g ON g.id=r.group_id
    WHERE r.id=$3 AND r.expires_at>clock_timestamp() AND g.expires_at>clock_timestamp()
    RETURNING id,user_id,quote)
    INSERT INTO orders(id,user_id,preview_id,quote,group_id)
    SELECT $1,user_id,id,quote,$4 FROM archived RETURNING id`,
    [randomUUID(),group.host,id,group.id]);
  if(!order) return {status:'STALE_PREVIEW'};
  await tx.query('UPDATE group_drafts SET closed=true,invite_hash=NULL WHERE id=$1',[group.id]);
  await tx.query('DELETE FROM chat_memory WHERE user_id=$1',[group.host]);
  return {status:'ok',order_id:order.id};
}

export function groupRoutes(db:Db){
  const router=express.Router();
  router.get('/',async(_req,res)=>{
    const rows=await db.query(`SELECT g.id,g.host=$1 AS host,r.body->>'name' AS restaurant,g.restaurant_id,
      r.body->>'cuisine' AS cuisine,g.expires_at,
      (SELECT count(*)::int FROM group_members p JOIN eval_users u ON u.id=p.user_id
        WHERE p.group_id=g.id AND u.expires_at>now()) AS members
      FROM group_members m JOIN group_drafts g ON g.id=m.group_id JOIN restaurants r ON r.id=g.restaurant_id
      JOIN eval_users h ON h.id=g.host AND h.expires_at>now()
      WHERE m.user_id=$1 AND NOT g.closed AND g.expires_at>now() ORDER BY g.expires_at DESC LIMIT 20`,[res.locals.actor.id]);
    res.json({groups:rows});
  });
  router.post('/',async(req,res)=>{
    const actor:Actor=res.locals.actor;
    const input=menuInput.safeParse(req.body);
    if(!input.success){res.status(400).json(failure());return;}
    const menu=await getMenu(db,actor.profile,input.data);
    if(!menu.restaurant?.is_open||!menu.dishes.length){res.status(409).json(failure());return;}
    const invite=randomBytes(32).toString('base64url'),id=randomUUID();
    await db.transaction!(async tx=>{
      await tx.query(`INSERT INTO group_drafts(id,host,restaurant_id,invite_hash,expires_at)
        VALUES($1,$2,$3,$4,now()+interval '2 hours')`,[id,actor.id,input.data.restaurant_id,digest(invite)]);
      await tx.query('INSERT INTO group_members(group_id,user_id) VALUES($1,$2)',[id,actor.id]);
    });
    res.status(201).json({id,invite});
  });
  router.post('/join',async(req,res)=>{
    const input=join.safeParse(req.body);
    if(!input.success){res.status(400).json(failure());return;}
    const actor:Actor=res.locals.actor;
    const result=await db.transaction!(async tx=>{
      const [g]=await tx.query<Draft>(`SELECT * FROM group_drafts WHERE invite_hash=$1 AND
        NOT closed AND expires_at>now() FOR UPDATE`,[digest(input.data.invite)]);
      if(!g) return failure();
      const people=await members(tx,g);
      if(!people.length) return failure();
      if(people.some(m=>m.user_id===actor.id)) return {id:g.id};
      if(people.length>=10 || actor.profile.city!==restrictions(g,people).city) return failure('GROUP_CONFLICT');
      const joined=[...people,{user_id:actor.id,profile:actor.profile,profile_version:actor.profile_version!,items:{}}];
      const shared=restrictions(g,joined);
      const sharedMenu=await getMenu(tx,shared,{restaurant_id:g.restaurant_id});
      const quote=await quoteFor(tx,g,joined);
      if(typeof quote==='string'&&quote!=='EMPTY_CART') return failure('GROUP_CONFLICT');
      const remaining=Math.round(shared.budget*100)-(typeof quote==='string'?0:quote.total_paise);
      const cap=Math.min(remaining,Math.round(actor.profile.budget*100));
      const items=combined(people);
      if(!sharedMenu.restaurant?.is_open||!sharedMenu.dishes.some(d=>d.price_paise<=cap&&(items[d.id]??0)<10)){
        return failure('NO_GROUP_MENU');
      }
      await tx.query('INSERT INTO group_members(group_id,user_id) VALUES($1,$2)',[g.id,actor.id]);
      await bump(tx,g);
      return {id:g.id};
    });
    res.status('error' in result?409:200).json(result);
  });
  router.all('/:id/:action',async(req,res)=>{
    const actor:Actor=res.locals.actor;
    const {id,action}=req.params;
    if(!z.uuid().safeParse(id).success||req.method!==(action==='view'?'GET':'POST')){
      res.status(400).json(failure());return;
    }
    const result=await db.transaction!(async tx=>{
      const [g]=await tx.query<Draft>(`SELECT *,expires_at>now() AS active FROM group_drafts
        WHERE id=$1 AND EXISTS(SELECT 1 FROM group_members WHERE group_id=$1 AND user_id=$2)
        FOR UPDATE`,[id,actor.id]);
      if(!g) return failure();
      const host=g.host===actor.id;
      if(g.closed&&action==='confirm'&&host){
        const parsed=approveInput.safeParse(req.body);
        if(parsed.success){
          const [prior]=await tx.query<{id:string}>('SELECT id FROM orders WHERE group_id=$1 AND preview_id=$2 AND user_id=$3',
            [id,parsed.data.preview_id,actor.id]);
          if(prior) return {status:'ok',order_id:prior.id};
        }
      }
      if(!g.active||g.closed) return failure();
      const people=await members(tx,g);
      if(!people.some(m=>m.user_id===actor.id)) return failure();
      if(action==='remove'&&host){
        // A participant index is meaningful only at this locked revision.
        const parsed=version.extend({participant:z.number().int().nonnegative()}).safeParse(req.body);
        if(!parsed.success||parsed.data.version!==g.version) return failure('CART_CONFLICT');
        const guest=people[parsed.data.participant];
        if(!guest||guest.user_id===actor.id) return failure();
        await tx.query('DELETE FROM group_members WHERE group_id=$1 AND user_id=$2',[g.id,guest.user_id]);
        await tx.query('UPDATE group_drafts SET invite_hash=NULL WHERE id=$1',[g.id]);
        await bump(tx,g);
        return snapshot(tx,g,people.filter(m=>m!==guest),actor.id);
      }
      if(action==='view') return snapshot(tx,g,people,actor.id);
      if(action==='edit'){
        const input=edit.safeParse(req.body);
        if(!input.success||input.data.version!==g.version) return failure('CART_CONFLICT');
        const m=people.find(p=>p.user_id===actor.id)!;
        const {dish_id,quantity}=input.data;
        if(quantity){
          m.items[dish_id]=quantity;
          const valid=await quoteFor(tx,g,people);
          if(typeof valid==='string') return failure(valid);
        }else delete m.items[dish_id];
        await tx.query('UPDATE group_members SET items=$1 WHERE group_id=$2 AND user_id=$3',
          [JSON.stringify(m.items),id,actor.id]);
        await bump(tx,g);
        return snapshot(tx,g,people,actor.id);
      }
      if(!host&&action==='leave'){
        const requested=version.safeParse(req.body);
        if(!requested.success||requested.data.version!==g.version) return failure('CART_CONFLICT');
        await tx.query('DELETE FROM group_members WHERE group_id=$1 AND user_id=$2',[g.id,actor.id]);
        await bump(tx,g);
        return {status:'ok'};
      }
      if(!host) return failure();
      if(action==='confirm') return checkout(tx,g,people,req.body,false);
      const v=version.safeParse(req.body);
      if(!v.success||v.data.version!==g.version) return failure('CART_CONFLICT');
      if(action==='review') return checkout(tx,g,people,req.body,true);
      if(action==='revoke'){
        await tx.query('UPDATE group_drafts SET invite_hash=NULL,closed=true,version=version+1 WHERE id=$1',[id]);
        return {status:'ok'};
      }
      if(action==='invite'){
        const invite=randomBytes(32).toString('base64url');
        await tx.query('UPDATE group_drafts SET invite_hash=$1 WHERE id=$2',[digest(invite),id]);
        await bump(tx,g);
        return {invite};
      }
      return failure();
    });
    res.status('error' in result?409:200).json(result);
  });
  return router;
}
