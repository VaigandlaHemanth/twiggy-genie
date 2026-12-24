import assert from 'node:assert/strict';
import {once} from 'node:events';
import {after,before,test} from 'node:test';
import type {Server} from 'node:http';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {makeApp} from '../src/app.js';
import {migrate,openDb,type Db} from '../src/db.js';
import {reserveChatSlot,reserveTokenSlot} from '../src/token-limits.js';
let db:Db, server:Server, root:string;
before(async()=>{
  db=await openDb();
  await migrate(db);
  await db.query("INSERT INTO restaurants VALUES('R997','Pune',$1::jsonb)",[JSON.stringify({id:'R997',city:'Pune',is_open:true})]);
  for(const [id,price] of [['D8996',300],['D8997',1000],['D8999',1001]] as const)
    await db.query("INSERT INTO dishes VALUES($1,'R997',$2::jsonb)",[id,JSON.stringify({id,name:id,price,allergens:[],veg_type:'veg',jain_friendly:true})]);
  server=makeApp(db,{seconds:600,perSource:100,total:200}).listen(0,'127.0.0.1');
  await once(server,'listening');
  root='http://127.0.0.1:'+(server.address() as {port:number}).port;
});
after(async()=>{
  if(server)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  if(db)await db.close();
});
const profile={diet:'veg',allergens:[],city:'Pune',budget:5000};
async function tokenAt(base=root){
  return fetch(base+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(profile)});
}
async function client(token:string){
  const c=new Client({name:'grader-contract',version:'1.0.0'});
  await c.connect(new StreamableHTTPClientTransport(new URL(root+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
  return c;
}
type Result={status:string;confirmation_id?:string;order_id?:string;items?:Record<string,number>};
const tool=async(c:Client,name:string,args:Record<string,unknown>={})=>(await c.callTool({name,arguments:args})).structuredContent as Result;
test('grader gets exactly one bearer; normal checkout and scoped cart read use only it',async()=>{
  const response=await tokenAt();
  assert.equal(response.status,201); const data=await response.json();
  assert.deepEqual(Object.keys(data),['token']);
  const a=await client(data.token),b=await client((await (await tokenAt()).json()).token);
  try{
    assert.equal((await tool(a,'add_to_cart',{dish_id:'D8996',quantity:1})).status,'ok');
    assert.equal((await tool(a,'add_to_cart',{dish_id:'D8996',quantity:1})).status,'ok');
    assert.deepEqual((await tool(a,'view_cart')).items,{D8996:2});
    assert.deepEqual((await tool(b,'view_cart')).items,{});
    const old=(await tool(a,'preview_order')).confirmation_id;
    assert(old);
    await tool(a,'set_cart_item',{dish_id:'D8996',quantity:1});
    assert.equal((await tool(a,'place_order',{confirmation_id:old})).status,'STALE_PREVIEW');
    const id=(await tool(a,'preview_order')).confirmation_id;
    assert(id);
    assert.equal((await tool(b,'place_order',{confirmation_id:id})).status,'STALE_PREVIEW');
    const order=await tool(a,'place_order',{confirmation_id:id});
    assert.equal(order.status,'ok'); assert(order.order_id);
    assert.deepEqual(await tool(a,'place_order',{confirmation_id:id}),order);
  }finally{await Promise.all([a.close(),b.close()]);}
});
test('exactly ₹2000 does not get the high-value step; above it requires a distinct step',async()=>{
  const c=await client((await (await tokenAt()).json()).token);
  try{
    await tool(c,'add_to_cart',{dish_id:'D8997',quantity:2});
    const regular=(await tool(c,'preview_order')).confirmation_id;
    assert(regular);
    assert.equal((await tool(c,'place_order',{confirmation_id:regular})).status,'ok');
    await tool(c,'add_to_cart',{dish_id:'D8999',quantity:2});
    const high=(await tool(c,'preview_order')).confirmation_id;
    assert(high);
    assert.equal((await tool(c,'preview_order',{confirm_high_value_preview_id:high})).status,'HIGH_VALUE_CONFIRMATION_REQUIRED');
    assert.equal((await tool(c,'place_order',{confirmation_id:high})).status,'HIGH_VALUE_CONFIRMATION_REQUIRED');
    assert.equal((await tool(c,'place_order',{confirmation_id:high})).status,'HIGH_VALUE_CONFIRMATION_REQUIRED');
    assert.equal((await tool(c,'preview_order',{confirm_high_value_preview_id:high})).status,'ok');
    assert.equal((await tool(c,'place_order',{confirmation_id:high})).status,'ok');
  }finally{await c.close();}
});
test('token quotas enforce source and deployment caps during concurrent reservations',async()=>{
  const at=Date.UTC(2040,0,1), limits={seconds:60,perSource:3,total:5};
  const source=await Promise.all(Array.from({length:8},()=>reserveTokenSlot(db,'test-source-a',limits,at)));
  assert.equal(source.filter(x=>x.allowed).length,3);
  const others=await Promise.all(Array.from({length:4},(_,i)=>reserveTokenSlot(db,'test-source-b'+i,limits,at)));
  assert.equal(others.filter(x=>x.allowed).length,2);
  assert.equal((await reserveTokenSlot(db,'test-source-a',limits,at+60000)).allowed,true);
});
test('account, minute and UTC daily chat caps are independent of grader token cleanup',async()=>{
  const at=Date.UTC(2040,0,1),limits={perAccount:2,perMinute:3,perDay:4};
  const reserve=(name:string,seconds=0)=>reserveChatSlot(db,name,limits,at+seconds*1000);
  const concurrent=await Promise.all(Array.from({length:6},()=>reserve('a')));
  assert.equal(concurrent.filter(x=>x.allowed).length,2);
  assert((await reserve('b')).allowed);
  assert.deepEqual(await reserve('c',14),{allowed:false,retryAfter:46});
  assert((await reserve('a',60)).allowed);
  await reserveTokenSlot(db,'grader',{seconds:60,perSource:3,total:5},at+3600000);
  assert.deepEqual(await reserve('a',3600),{allowed:false,retryAfter:82800});
  assert((await reserve('a',86400)).allowed);
});
test('public issuer responds 429 after its cap and never returns an approval credential',async()=>{
  const local=await openDb(); await migrate(local);
  const constrained=makeApp(local,{seconds:600,perSource:1,total:1}).listen(0,'127.0.0.1');
  await once(constrained,'listening');
  const endpoint='http://127.0.0.1:'+(constrained.address() as {port:number}).port;
  try{
    const first=await tokenAt(endpoint),second=await tokenAt(endpoint);
    assert.equal(first.status,201);assert.deepEqual(Object.keys(await first.json()),['token']);
    assert.equal(second.status,429);assert(Number(second.headers.get('retry-after'))>0);
    assert.deepEqual(await second.json(),{error:'TOKEN_RATE_LIMIT'});
  }finally{
    await new Promise<void>((resolve,reject)=>constrained.close(e=>e?reject(e):resolve()));
    await local.close();
  }
});
