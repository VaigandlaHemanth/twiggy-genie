import {once} from 'node:events';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import type {Server} from 'node:http';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {makeApp} from '../src/app.js';
import {identify,issueEvalToken} from '../src/auth.js';
import {approvePreview,placeOrder,previewOrder,setCartItem} from '../src/commerce.js';
import {migrate,openDb,type Db} from '../src/db.js';

// Synthetic rows, so these run without the organizer data.
let db:Db,server:Server,root:string;
before(async()=>{
  db=await openDb(process.env.TEST_DATABASE_URL);
  await migrate(db);
  await db.query("INSERT INTO restaurants VALUES('R999','Pune',$1::jsonb) ON CONFLICT DO NOTHING",[JSON.stringify({id:'R999',city:'Pune',is_open:true})]);
  for(const [id,price,allergens] of [['D9001',300,[]],['D9002',900,[]],['D9003',100,['peanut']]] as const)
    await db.query("INSERT INTO dishes VALUES($1,'R999',$2::jsonb) ON CONFLICT DO NOTHING",[id,JSON.stringify({id,name:id,price,allergens,veg_type:'veg',jain_friendly:true})]);
  server=makeApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  root='http://127.0.0.1:'+(server.address() as {port:number}).port;
});
after(async()=>{server.close();server.closeAllConnections();await db.close();});
async function user(){
  const tokens=await issueEvalToken(db,{city:'Pune',diet:'veg',allergens:['peanut'],budget:5000});
  return {...tokens,actor:(await identify(db,'Bearer '+tokens.token))!};
}
type User=Awaited<ReturnType<typeof user>>;
const set=(u:User,quantity:number,dish_id='D9001')=>setCartItem(db,u.actor,{dish_id,quantity});
async function preview(u:User){return (await previewOrder(db,u.actor)).preview_id!;}
const approve=(u:User,id:string,high=false)=>approvePreview(db,u.actor,id,high);
const place=(u:User,id:string)=>placeOrder(db,u.actor,{preview_id:id});
const orders=async(u:User)=>(await db.query('SELECT id FROM orders WHERE user_id=$1',[u.actor.id])).length;

test('an approval dies on any cart edit, even one later reverted',async()=>{
  const u=await user();await set(u,1);
  const old=await preview(u);
  assert.equal((await approve(u,old)).status,'ok');
  await set(u,2);
  assert.equal((await place(u,old)).status,'STALE_PREVIEW');
  await set(u,1);
  assert.equal((await place(u,old)).status,'STALE_PREVIEW');
  assert.equal((await approve(u,old)).status,'STALE_PREVIEW');
  assert.equal(await orders(u),0);
});
test('only the approval token approves; repeats and sibling previews make one order',async()=>{
  const u=await user();
  const client=new Client({name:'checkout-test',version:'1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(root+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+u.token}}}));
  const call=async(name:string,args:Record<string,unknown>)=>(await client.callTool({name,arguments:args})).structuredContent as {status:string;preview_id?:string};
  assert.equal((await call('set_cart_item',{dish_id:'D9001',quantity:1})).status,'ok');
  const id=(await call('preview_order',{})).preview_id!,sibling=await preview(u);
  assert.equal((await call('place_order',{preview_id:id})).status,'APPROVAL_REQUIRED');
  await client.close();
  const show=(token:string)=>fetch(root+'/api/previews/'+id,{headers:{Authorization:'Bearer '+token}});
  assert.equal((await show(u.token)).status,401);
  assert.equal((await (await show(u.approval_token)).json() as {quote:{total_paise:number}}).quote.total_paise,30000);
  const post=(token:string)=>fetch(root+'/api/approve',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({preview_id:id})});
  assert.equal((await post(u.token)).status,401);
  assert.equal((await post(u.approval_token)).status,200);
  await approve(u,sibling);
  const [a,b]=await Promise.all([place(u,id),place(u,id)]);
  assert.equal(a.status,'ok');assert.deepEqual(a,b);
  assert.equal((await place(u,sibling)).status,'STALE_PREVIEW');
  assert.equal(await orders(u),1);
});
test('allergen, high value, expiry and cross-user guards',async()=>{
  const u=await user(),other=await user();
  assert.equal((await set(u,1,'D9003')).status,'DISH_NOT_ALLOWED');
  await set(u,3,'D9002');
  const id=await preview(u);
  assert.equal((await approve(u,id)).status,'HIGH_VALUE_CONFIRMATION_REQUIRED');
  assert.equal((await approve(other,id,true)).status,'STALE_PREVIEW');
  assert.equal((await approve(u,id,true)).status,'ok');
  assert.equal((await place(other,id)).status,'STALE_PREVIEW');
  await db.query("UPDATE previews SET expires_at=now()-interval '1 second' WHERE id=$1",[id]);
  assert.equal((await place(u,id)).status,'STALE_PREVIEW');
  assert.equal(await orders(u),0);
});
