import {z} from 'zod';
import type {Actor} from './auth.js';
import type {Db} from './db.js';
import {quoteSchema} from './commerce.js';

// Short deterministic stages for a walkthrough; not the search delivery estimate.
const stages=[
  ['PLACED',0],['ACCEPTED',10],['PREPARING',25],['OUT_FOR_DELIVERY',60],['DELIVERED',120],
] as const;
const dispatchSeconds=stages[3][1];
const orderStatus=z.enum(['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED']);
export const orderInput=z.object({order_id:z.uuid()}).strict();
export const orderOutput=z.object({
  status:z.enum(['ok','NOT_FOUND','TOO_LATE_TO_CANCEL']),
  order:z.object({order_id:z.uuid(),state:orderStatus,simulated:z.literal(true),can_cancel:z.boolean(),created_at:z.iso.datetime(),quote:quoteSchema}).optional(),
});
type Row={id:string;created_at:Date|string;cancelled_at:Date|string|null;elapsed:number;quote:z.infer<typeof quoteSchema>};
const columns='id, created_at, cancelled_at, quote, EXTRACT(EPOCH FROM (statement_timestamp()-created_at))::float8 AS elapsed';
function snapshot(r:Row){
  let state:z.infer<typeof orderStatus>='PLACED';
  for(const [name,seconds] of stages) if(r.elapsed>=seconds) state=name;
  if(r.cancelled_at) state='CANCELLED';
  return {order_id:r.id,state,simulated:true as const,can_cancel:!r.cancelled_at&&r.elapsed<dispatchSeconds,
    created_at:new Date(r.created_at).toISOString(),quote:r.quote};
}
export async function orderHistory(db:Db,actor:Actor,cursor?:string){
  if(cursor && !(await ownOrder(db,actor,cursor))) return null;
  const rows=await db.query<Row>(`SELECT ${columns} FROM orders WHERE user_id=$1
    AND ($2::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM orders WHERE id=$2 AND user_id=$1))
    ORDER BY created_at DESC,id DESC LIMIT 11`,[actor.id,cursor??null]);
  return {orders:rows.slice(0,10).map(snapshot),next:rows.length>10?rows[9].id:null};
}
async function ownOrder(db:Db,actor:Actor,id:string){
  return (await db.query<Row>(`SELECT ${columns} FROM orders WHERE id=$1 AND user_id=$2`,[id,actor.id]))[0];
}
export async function trackOrder(db:Db,actor:Actor,raw:unknown):Promise<z.infer<typeof orderOutput>>{
  const {order_id}=orderInput.parse(raw);
  const r=await ownOrder(db,actor,order_id);
  return r?{status:'ok',order:snapshot(r)}:{status:'NOT_FOUND'};
}
export async function cancelOrder(db:Db,actor:Actor,raw:unknown):Promise<z.infer<typeof orderOutput>>{
  const {order_id}=orderInput.parse(raw);
  const [changed]=await db.query<Row>(`UPDATE orders SET cancelled_at=statement_timestamp()
    WHERE id=$1 AND user_id=$2 AND cancelled_at IS NULL
      AND statement_timestamp()<created_at+($3::int*interval '1 second') RETURNING ${columns}`,[order_id,actor.id,dispatchSeconds]);
  const r=changed??await ownOrder(db,actor,order_id);
  if(!r) return {status:'NOT_FOUND'};
  return {status:r.cancelled_at?'ok':'TOO_LATE_TO_CANCEL',order:snapshot(r)};
}
