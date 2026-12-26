import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Actor} from './auth.js';
import {suitsDiet,travelMinutes,tighten,type Profile,type Dish,type Restaurant} from './catalogue.js';
import type {Db} from './db.js';

export const HIGH_VALUE_PAISE=200_000;
export const cartInput=z.object({dish_id:z.string().regex(/^D\d{4}$/),quantity:z.number().int().min(0).max(10)}).strict();
export const addInput=z.object({dish_id:z.string().regex(/^D\d{4}$/),quantity:z.number().int().min(1).max(10).default(1)}).strict();
export const viewCartInput=z.object({}).strict();
export const previewInput=z.object({confirm_high_value_preview_id:z.uuid().optional()}).strict();
export const placeInput=z.object({confirmation_id:z.uuid().optional(),preview_id:z.uuid().optional()}).strict()
  .refine(o=>!!(o.confirmation_id??o.preview_id)&&(!o.confirmation_id||!o.preview_id||o.confirmation_id===o.preview_id),'Supply one valid confirmation ID');
export const approveInput=z.object({preview_id:z.uuid(),confirm_high_value:z.boolean().default(false)}).strict();
export const quoteSchema=z.object({
  restaurant_id:z.string(),restaurant_name:z.string().optional(),total_paise:z.number().int(),
  lines:z.array(z.object({
    dish_id:z.string(),name:z.string(),quantity:z.number().int(),unit_price_paise:z.number().int(),
    veg_type:z.string().optional(),jain_friendly:z.boolean().optional(),allergens:z.array(z.string()).optional()
  })),
  // Older persisted orders lack receipt fields. Never reconstruct them at today's prices.
  receipt:z.object({
    diet:z.string(),excluded_allergens:z.array(z.string()),budget_paise:z.number().int(),
    fees_paise:z.number().int(),prep_minutes:z.number().int().nullable(),
    travel_minutes:z.number().int().nullable(),eta_minutes:z.number().int().nullable(),
    max_eta_minutes:z.number().int().nullable(),high_value:z.boolean()
  }).optional()
});
export const commerceOutput=z.object({status:z.string(),cart_version:z.number().int().optional(),items:z.record(z.string(),z.number()).optional(),preview_id:z.string().optional(),confirmation_id:z.string().optional(),order_id:z.string().optional(),quote:quoteSchema.optional(),approval_url:z.string().optional()});
type Cart={version:number;restaurant_id:string|null;items:Record<string,number>;restrictions?:Profile|null};

export async function loadCart(db:Db,userId:string):Promise<Cart>{
  const [cart]=await db.query<Cart>('SELECT version,restaurant_id,items,restrictions FROM carts WHERE user_id=$1',[userId]);
  return cart??{version:0,restaurant_id:null,items:{}};
}
// The one rule check for cart edits, preview, approval and placement.
export async function price(db:Db,actor:Actor,restaurantId:string,items:Record<string,number>){
  const [r]=await db.query<{body:Restaurant}>('SELECT body FROM restaurants WHERE id=$1',[restaurantId]);
  if(!r||r.body.city!==actor.profile.city||!r.body.is_open) return 'RESTAURANT_UNAVAILABLE';
  const rows=await db.query<{body:Dish}>('SELECT body FROM dishes WHERE restaurant_id=$1',[restaurantId]);
  const lines:z.infer<typeof quoteSchema>['lines']=[];
  let prep:number|null=0;
  for(const [id,quantity] of Object.entries(items).sort()){
    const d=rows.find(x=>x.body.id===id)?.body;
    if(!d||!suitsDiet(d,actor.profile)) return 'DISH_NOT_ALLOWED';
    prep=prep!==null&&Number.isInteger(d.prep_minutes)?Math.max(prep,d.prep_minutes):null;
    lines.push({dish_id:id,name:d.name,quantity,unit_price_paise:d.price*100,
      veg_type:d.veg_type,jain_friendly:d.jain_friendly,allergens:d.allergens});
  }
  const total_paise=lines.reduce((sum,l)=>sum+l.quantity*l.unit_price_paise,0);
  if(total_paise>Math.round(actor.profile.budget*100)) return 'OVER_BUDGET';
  const travel=Number.isFinite(r.body.lat)&&Number.isFinite(r.body.lng)?travelMinutes(r.body):null;
  const eta=prep===null||travel===null?null:prep+travel;
  const cap=actor.profile.max_eta_minutes??null;
  if(cap!==null && (eta===null||eta>cap)) return 'ETA_EXCEEDED';
  return {restaurant_id:restaurantId,restaurant_name:r.body.name??restaurantId,lines,total_paise,
    receipt:{diet:actor.profile.diet,excluded_allergens:actor.profile.allergens,
      budget_paise:Math.round(actor.profile.budget*100),fees_paise:0,prep_minutes:prep,
      travel_minutes:travel,eta_minutes:eta,max_eta_minutes:cap,
      high_value:total_paise>HIGH_VALUE_PAISE}};
}

// A repeated click (including one whose HTTP response was lost) resolves to the same order.
export async function confirmCheckout(db:Db,actor:Actor,id:string,high:boolean){
  if(actor.scope!=='interactive') return {status:'APPROVAL_REQUIRED'};
  const approved=await approvePreview(db,actor,id,high);
  if(approved.status==='STALE_PREVIEW'){
    const [prior]=await db.query<{id:string}>('SELECT id FROM orders WHERE preview_id=$1 AND user_id=$2 AND group_id IS NULL',[id,actor.id]);
    if(prior) return {status:'ok',order_id:prior.id};
  }
  if(approved.status!=='ok') return approved;
  return placeOrder(db,actor,{preview_id:id});
}
export async function setCartItem(db:Db,actor:Actor,input:unknown){
  const {dish_id,quantity}=cartInput.parse(input);
  return applyLines(db,actor,[{dish_id,quantity}],undefined,true);
}
export async function addToCart(db:Db,actor:Actor,input:unknown){
  const {dish_id,quantity}=addInput.parse(input);
  return applyLines(db,actor,[{dish_id,quantity}]);
}
type EditResult={status:string;cart_version?:number;items?:Cart['items']};
async function saveCart(db:Db,actor:Actor,cart:Cart,restaurantId:string|null,items:Cart['items']):Promise<EditResult>{
  const [saved]=await db.query<{version:number}>(`INSERT INTO carts(user_id,version,restaurant_id,items,restrictions)
    SELECT $1,1,$2,$3::jsonb,$5::jsonb FROM eval_users WHERE id=$1 AND profile_version=$6
    ON CONFLICT(user_id) DO UPDATE SET version=carts.version+1,restaurant_id=excluded.restaurant_id,items=excluded.items,restrictions=excluded.restrictions
    WHERE carts.version=$4 RETURNING version`,[actor.id,restaurantId,JSON.stringify(items),cart.version,restaurantId?JSON.stringify(actor.profile):null,actor.profile_version??0]);
  return saved?{status:'ok',cart_version:saved.version,items}:{status:'CART_CONFLICT'};
}
// Validate every line before the single conditional write. A reference must still
// refer to the cart that was visible when the user started this turn.
export async function applyLines(db:Db,actor:Actor,lines:z.infer<typeof addInput>[],expected?:number,replace=false):Promise<EditResult>{
  const cart=await loadCart(db,actor.id);
  if(expected!==undefined&&cart.version!==expected) return {status:'CART_CONFLICT'};
  if(!lines.length||lines.length>6||(replace&&lines.length!==1)) return {status:'CART_CONFLICT'};
  actor={...actor,profile:tighten(actor.profile,cart.restrictions)};
  const items={...cart.items};
  let restaurant=cart.restaurant_id;
  for(const raw of lines){
    const {dish_id,quantity}=(replace?cartInput:addInput).parse(raw);
    if(replace&&expected!==undefined&&!items[dish_id]) return {status:'CART_CONFLICT'};
    const [d]=await db.query<{restaurant_id:string}>('SELECT restaurant_id FROM dishes WHERE id=$1',[dish_id]);
    if(!d) return {status:'DISH_NOT_ALLOWED'};
    if(restaurant&&restaurant!==d.restaurant_id) return {status:'DIFFERENT_RESTAURANT'};
    restaurant=d.restaurant_id;
    items[dish_id]=quantity+(replace?0:items[dish_id]??0);
    if(items[dish_id]>10) return {status:'QUANTITY_LIMIT'};
    if(!items[dish_id]) delete items[dish_id];
  }
  if(!Object.keys(items).length) restaurant=null;
  if(restaurant&&(!replace||lines[0].quantity)){
    const checked=await price(db,actor,restaurant,items);
    if(typeof checked==='string') return {status:checked};
  }
  // An MCP retry of an absolute quantity must not expire an open receipt.
  // Chat edits carry a revision and may also commit new restrictions.
  if(replace&&expected===undefined&&(cart.items[lines[0].dish_id]??0)===lines[0].quantity){
    return {status:'ok',cart_version:cart.version,items:cart.items};
  }
  return saveCart(db,actor,cart,restaurant,items);
}
// Browser-only convenience actions use the same quote and conditional write as the tools.
const editVersion=z.number().int().nonnegative();
const browserEdit=z.discriminatedUnion('action',[
  cartInput.extend({action:z.literal('set'),version:editVersion}),
  z.object({action:z.literal('undo'),version:editVersion}).strict(),
  z.object({action:z.literal('repeat'),order_id:z.uuid(),version:editVersion}).strict()
]);
export async function changeCart(db:Db,actor:Actor,input:unknown,ownerProfile=actor.profile){
  const parsed=browserEdit.safeParse(input);
  if(!parsed.success||actor.scope!=='interactive') return {status:'INVALID_ACTION'};
  const data=parsed.data;
  return db.transaction!(async tx=>{
    const cart=await loadCart(tx,actor.id);
    if(cart.version!==data.version) return {status:'CART_CONFLICT'};
    let result:EditResult;
    if(data.action==='set'){
      const count=cart.items[data.dish_id]??0;
      if(count===data.quantity) return {status:'CART_CONFLICT'};
      const line={dish_id:data.dish_id,quantity:data.quantity};
      // A smaller amount of an existing line should not commit a subsequent browse filter.
      const editor=data.quantity<count?{...actor,profile:ownerProfile}:actor;
      result=await applyLines(tx,editor,[line],cart.version,count>0);
    }else{
      let restore:Cart;
      if(data.action==='undo'){
        const [row]=await tx.query<{previous:Cart}>(`SELECT previous FROM last_cart_edit
          WHERE user_id=$1 AND version=$2 AND expires_at>now()`,[actor.id,cart.version]);
        if(!row) return {status:'CART_CONFLICT'};
        restore=row.previous;
      }else{
        if(cart.restaurant_id) return {status:'CART_NOT_EMPTY'};
        const [row]=await tx.query<{quote:z.infer<typeof quoteSchema>}>(
          'SELECT quote FROM orders WHERE user_id=$1 AND id=$2',[actor.id,data.order_id]);
        if(!row) return {status:'NOT_FOUND'};
        restore={version:0,restaurant_id:row.quote.restaurant_id,
          items:Object.fromEntries(row.quote.lines.map(l=>[l.dish_id,l.quantity]))};
      }
      const owner={...actor,profile:tighten(actor.profile,restore.restrictions)};
      if(restore.restaurant_id){
        const check=await price(tx,owner,restore.restaurant_id,restore.items);
        if(typeof check==='string') return {status:check};
      }
      result=await saveCart(tx,owner,cart,restore.restaurant_id,restore.items);
    }
    if(result.status==='ok'){
      if(data.action==='undo') await tx.query('DELETE FROM last_cart_edit WHERE user_id=$1',[actor.id]);
      else await tx.query(`INSERT INTO last_cart_edit(user_id,version,previous,expires_at)
        VALUES($1,$2,$3::jsonb,now()+interval '30 seconds')
        ON CONFLICT(user_id) DO UPDATE SET version=excluded.version,previous=excluded.previous,expires_at=excluded.expires_at`,
        [actor.id,result.cart_version,JSON.stringify(cart)]);
    }
    return result;
  });
}
const fingerprint=(actor:Actor,quote:unknown)=>createHash('sha256').update(JSON.stringify([actor.profile,quote])).digest('hex');
export async function viewCart(db:Db,actor:Actor){
  const cart=await loadCart(db,actor.id);
  const snapshot={cart_version:cart.version,items:cart.items};
  if(!cart.restaurant_id) return {status:'EMPTY_CART',...snapshot};
  const quote=await price(db,{...actor,profile:tighten(actor.profile,cart.restrictions)},cart.restaurant_id,cart.items);
  return typeof quote==='string'?{status:quote,...snapshot}:{status:'ok',...snapshot,quote};
}
// A new restriction at checkout must also invalidate an already open receipt.
export async function tightenCart(db:Db,actor:Actor,requested:Profile){
  const cart=await loadCart(db,actor.id);
  if(!cart.restaurant_id) return 'EMPTY_CART';
  const before=tighten(actor.profile,cart.restrictions);
  const after=tighten(before,requested);
  if(JSON.stringify(before)===JSON.stringify(after)) return 'ok';
  const [saved]=await db.query(`UPDATE carts SET restrictions=$1::jsonb,version=version+1
    WHERE user_id=$2 AND version=$3 AND EXISTS(SELECT 1 FROM eval_users WHERE id=$2 AND profile_version=$4)
    RETURNING version`,[JSON.stringify(after),actor.id,cart.version,actor.profile_version??0]);
  if(!saved) return 'CART_CONFLICT';
  const checked=await price(db,{...actor,profile:after},cart.restaurant_id,cart.items);
  return typeof checked==='string'?checked:'ok';
}
export async function previewOrder(db:Db,actor:Actor,input:unknown={}){
  const args=previewInput.parse(input);
  if(args.confirm_high_value_preview_id){
    if(actor.scope!=='grader') return {status:'APPROVAL_REQUIRED'};
    return approvePreview(db,actor,args.confirm_high_value_preview_id,true);
  }
  const cart=await loadCart(db,actor.id);
  if(!cart.restaurant_id) return {status:'EMPTY_CART'};
  const quote=await price(db,{...actor,profile:tighten(actor.profile,cart.restrictions)},cart.restaurant_id,cart.items);
  if(typeof quote==='string') return {status:quote};
  const id=randomUUID();
  await db.query("INSERT INTO previews(id,user_id,cart_version,fingerprint,quote,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,now()+interval '10 minutes')",[id,actor.id,cart.version,fingerprint(actor,quote),JSON.stringify(quote)]);
  return {status:'ok',preview_id:id,confirmation_id:id,cart_version:cart.version,quote};
}
// Returns the preview only if it is unexpired and still matches the cart, prices and rules.
async function current(db:Db,actor:Actor,previewId:string){
  const [p]=await db.query<{cart_version:number;fingerprint:string;approved:boolean;challenged:boolean}>('SELECT cart_version,fingerprint,approved_at IS NOT NULL AS approved,high_value_challenged_at IS NOT NULL AS challenged FROM previews WHERE id=$1 AND user_id=$2 AND expires_at>now()',[previewId,actor.id]);
  if(!p) return null;
  const cart=await loadCart(db,actor.id);
  if(cart.version!==p.cart_version||!cart.restaurant_id) return null;
  const quote=await price(db,{...actor,profile:tighten(actor.profile,cart.restrictions)},cart.restaurant_id,cart.items);
  if(typeof quote==='string'||fingerprint(actor,quote)!==p.fingerprint) return null;
  return {approved:p.approved,challenged:p.challenged,quote,fingerprint:p.fingerprint};
}
// The approver reads the server's quote, never the agent's description of it.
export async function showPreview(db:Db,actor:Actor,previewId:string){
  const p=await current(db,actor,previewId);
  return p?{status:'ok',preview_id:previewId,quote:p.quote}:{status:'STALE_PREVIEW'};
}
export async function approvePreview(db:Db,actor:Actor,previewId:string,highValue:boolean){
  const p=await current(db,actor,previewId);
  if(!p) return {status:'STALE_PREVIEW'};
  const high=p.quote.total_paise>HIGH_VALUE_PAISE;
  if(high&&!highValue){
    await db.query('UPDATE previews SET high_value_challenged_at=COALESCE(high_value_challenged_at,now()) WHERE id=$1 AND user_id=$2 AND expires_at>now()',[previewId,actor.id]);
    return {status:'HIGH_VALUE_CONFIRMATION_REQUIRED',preview_id:previewId,confirmation_id:previewId,quote:p.quote};
  }
  if(high&&!p.challenged) return {status:'HIGH_VALUE_CONFIRMATION_REQUIRED',preview_id:previewId,confirmation_id:previewId,quote:p.quote};
  const [saved]=await db.query<{id:string}>(`UPDATE previews SET approved_at=COALESCE(approved_at,now()) WHERE id=$1 AND user_id=$2
    AND expires_at>now() AND fingerprint=$3 AND (NOT $4::boolean OR high_value_challenged_at IS NOT NULL)
    AND EXISTS(SELECT 1 FROM carts WHERE carts.user_id=previews.user_id AND carts.version=previews.cart_version) RETURNING id`,
  [previewId,actor.id,p.fingerprint,high]);
  return saved?{status:'ok',preview_id:previewId,confirmation_id:previewId,quote:p.quote}:{status:'STALE_PREVIEW'};
}
export async function placeOrder(db:Db,actor:Actor,input:unknown):Promise<z.infer<typeof commerceOutput>>{
  const args=placeInput.parse(input);
  const preview_id=(args.confirmation_id??args.preview_id)!;
  const existing=async()=>(await db.query<{id:string}>('SELECT id FROM orders WHERE preview_id=$1 AND user_id=$2 AND group_id IS NULL',[preview_id,actor.id]))[0];
  let order:{id:string}|undefined=await existing();
  if(order) return {status:'ok',order_id:order.id};
  const p=await current(db,actor,preview_id);
  const graderLowValue=actor.scope==='grader'&&!!p&&p.quote.total_paise<=HIGH_VALUE_PAISE;
  if(p&&!p.approved&&!graderLowValue){
    if(actor.scope==='grader') return approvePreview(db,actor,preview_id,false);
    return {status:'APPROVAL_REQUIRED'};
  }
  if(p){
    // One statement: consume this cart version and insert the order, or do neither.
    [order]=await db.query<{id:string}>(`WITH used AS (
      UPDATE carts SET version=carts.version+1,restaurant_id=NULL,items='{}'::jsonb,restrictions=NULL FROM previews p
      WHERE p.id=$1 AND p.user_id=$2 AND (p.approved_at IS NOT NULL OR $4::boolean) AND p.expires_at>now() AND p.fingerprint=$5
        AND carts.user_id=p.user_id AND carts.version=p.cart_version
      RETURNING p.id,p.user_id,p.quote)
      INSERT INTO orders(id,user_id,preview_id,quote) SELECT $3::uuid,user_id,id,quote FROM used RETURNING id`,[preview_id,actor.id,randomUUID(),graderLowValue,p.fingerprint]);
  }
  if(order) await db.query('DELETE FROM chat_memory WHERE user_id=$1',[actor.id]);
  order??=await existing(); // a concurrent call may have won
  return order?{status:'ok',order_id:order.id}:{status:'STALE_PREVIEW'};
}
