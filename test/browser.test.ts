import {once} from 'node:events';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import type {Server} from 'node:http';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {makeApp} from '../src/app.js';
import {migrate,openDb,type Db} from '../src/db.js';
import {digest} from '../src/auth.js';

let db:Db,server:Server,root:string;
const profile={city:'Hyderabad',diet:'veg',allergens:['peanut'],budget:5000,max_eta_minutes:20};
before(async()=>{
  db=await openDb();
  await migrate(db);
  const r={id:'R999',city:'Hyderabad',name:'Test Kitchen',cuisine:'Test',rating:4,is_open:true,lat:17.385,lng:78.4867};
  await db.query("INSERT INTO restaurants VALUES('R999','Hyderabad',$1::jsonb)",[JSON.stringify(r)]);
  for(const [id,price,allergens,prep_minutes] of [
    ['D9900',500,['soy'],15],['D9901',501,[],10],['D9902',100,['peanut'],5],['D9903',100,[],16]
  ] as const){
    const item={id,name:id,restaurant_id:r.id,price,allergens,prep_minutes,veg_type:'veg',jain_friendly:true,spice_level:2,rating:4};
    await db.query("INSERT INTO dishes VALUES($1,'R999',$2::jsonb)",[id,JSON.stringify(item)]);
  }
  server=makeApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  root='http://127.0.0.1:'+(server.address() as {port:number}).port;
});
after(async()=>{server?.close();server?.closeAllConnections();await db?.close();});
async function request(path:string,cookie='',body?:object,overrides:Record<string,string>={}){
  const response=await fetch(root+'/api/browser/'+path,{
    method:body?'POST':'GET',headers:{origin:root,cookie,'content-type':'application/json',...overrides},
    body:body?JSON.stringify(body):undefined});
  return {code:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')??''};
}
async function signup(){
  const r=await request('signup','',profile);
  assert.equal(r.code,201);assert.match(r.cookie,/HttpOnly/i);assert.match(r.cookie,/SameSite=Strict/i);
  assert.deepEqual(Object.keys(r.data).sort(),['key','profile']);
  return {cookie:r.cookie.split(';')[0],key:r.data.key as string};
}
const tool=async(cookie:string,name:string,args:object={})=>(await request('tools/'+name,cookie,args)).data;
const set=(cookie:string,quantity:number,dish_id='D9900')=>tool(cookie,'set_cart_item',{dish_id,quantity});
const confirm=(cookie:string,preview_id:string,confirm_high_value=false)=>request('confirm',cookie,{preview_id,confirm_high_value});
const orders=async(id:string)=>db.query<{quote:unknown}>('SELECT quote FROM orders WHERE preview_id=$1',[id]);

test('signup stores only key/session digests, logout revokes the session and login restores the cart',async()=>{
  const {cookie,key}=await signup();
  assert.equal((await set(cookie,1)).status,'ok');
  const [row]=await db.query('SELECT a.key_digest,s.digest FROM accounts a JOIN browser_sessions s USING(user_id) WHERE a.key_digest=$1',[digest(key)]);
  assert.deepEqual(row,{key_digest:digest(key),digest:digest(cookie.split('=')[1])});
  assert.equal((await request('logout',cookie,{})).code,200);
  assert.equal((await request('me',cookie)).code,401);
  assert.equal((await request('login','',{key:'x'.repeat(43)})).code,401);
  const restored=await request('login','',{key});
  assert.equal(restored.code,200);
  assert.deepEqual((await tool(restored.cookie.split(';')[0],'view_cart')).items,{D9900:1});
});
test('cross-origin, untrusted user IDs and expired sessions are refused',async()=>{
  const {cookie}=await signup();
  assert.equal((await request('agent',cookie,{action:'issue'},{origin:'https://other.invalid'})).code,403);
  assert.equal((await request('tools/view_cart',cookie,{user_id:'other'})).code,400);
  assert.equal((await request('tools/place_order',cookie,{})).code,400);
  await db.query("UPDATE browser_sessions SET expires_at=now()-interval '1 second' WHERE digest=$1",[digest(cookie.split('=')[1])]);
  assert.equal((await request('me',cookie)).code,401);
});
test('receipt includes the saved exclusions, ETA and budget and matches the one persisted order at exactly ₹2000',async()=>{
  const {cookie}=await signup();
  assert.equal((await set(cookie,1,'D9902')).status,'DISH_NOT_ALLOWED');
  assert.equal((await set(cookie,1,'D9903')).status,'ETA_EXCEEDED');
  assert.deepEqual((await tool(cookie,'view_cart')).items,{});
  await set(cookie,4);
  const {preview_id,quote}=await tool(cookie,'preview_order');
  assert.deepEqual(quote.receipt,{diet:'veg',excluded_allergens:['peanut'],budget_paise:500000,
    fees_paise:0,prep_minutes:15,travel_minutes:5,eta_minutes:20,max_eta_minutes:20,high_value:false});
  assert.equal(quote.total_paise,200000);
  assert.deepEqual(quote.lines[0].allergens,['soy']);
  assert.deepEqual((await request('receipt/'+preview_id,cookie)).data.quote,quote);
  const [a,b]=await Promise.all([confirm(cookie,preview_id),confirm(cookie,preview_id)]);
  assert.equal(a.code,200);assert.ok(a.data.order_id);assert.deepEqual(a.data,b.data);
  assert.deepEqual(await orders(preview_id),[{quote}]);
  assert.equal((await tool(cookie,'view_cart')).status,'EMPTY_CART');
});
test('high totals require a second action on the exact receipt and never advance on a retry',async()=>{
  const {cookie}=await signup();
  await set(cookie,4,'D9901');
  const {preview_id}=await tool(cookie,'preview_order');
  for(const flag of [true,false,false]){
    assert.equal((await confirm(cookie,preview_id,flag)).data.status,'HIGH_VALUE_CONFIRMATION_REQUIRED');
    assert.equal((await orders(preview_id)).length,0);
  }
  assert.equal((await confirm(cookie,preview_id,true)).code,200);
  assert.equal((await orders(preview_id)).length,1);
});
test('another account, a revised cart, and a changed price cannot consume a receipt',async()=>{
  const {cookie}=await signup(),other=await signup();
  await set(cookie,1);
  const {preview_id}=await tool(cookie,'preview_order');
  assert.equal((await request('receipt/'+preview_id,other.cookie)).code,409);
  assert.equal((await confirm(other.cookie,preview_id)).code,409);
  await set(cookie,2);await set(cookie,1);
  assert.equal((await confirm(cookie,preview_id)).code,409);
  const fresh=await tool(cookie,'preview_order');
  await db.query("UPDATE dishes SET body=jsonb_set(body,'{price}','510') WHERE id='D9900'");
  try{
    assert.equal((await confirm(cookie,fresh.preview_id)).code,409);
    assert.equal((await orders(fresh.preview_id)).length,0);
  }finally{await db.query("UPDATE dishes SET body=jsonb_set(body,'{price}','500') WHERE id='D9900'");}
});
test('official MCP client can build the browser cart and receive a receipt link but cannot approve it',async()=>{
  const {cookie,key}=await signup();
  const issue=async()=>(await request('agent',cookie,{action:'issue'})).data.token;
  const invalid=async(token:string)=>assert.equal((await fetch(root+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token}})).status,401);
  const old=await issue(),token=await issue();
  await invalid(old);await invalid(key);await invalid(cookie.split('=')[1]);
  const client=new Client({name:'account-test',version:'1.0.0'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(root+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
    const call=async(name:string,args:Record<string,unknown>={})=>{
      const r=await client.callTool({name,arguments:args});
      assert.notEqual(r.isError,true,JSON.stringify(r.content));
      return r.structuredContent as Record<string,string>;
    };
    assert.equal((await call('add_to_cart',{dish_id:'D9900'})).status,'ok');
    const {preview_id,approval_url}=await call('preview_order');
    assert.equal(approval_url,root+'/#review/'+preview_id);
    assert.equal((await call('place_order',{confirmation_id:preview_id})).status,'APPROVAL_REQUIRED');
    assert.equal((await request('confirm','',{preview_id},{authorization:'Bearer '+token})).code,401);
    assert.equal((await orders(preview_id)).length,0);
    const placed=await confirm(cookie,preview_id);
    assert.equal(placed.code,200);
    assert.equal((await call('place_order',{confirmation_id:preview_id})).order_id,placed.data.order_id);
  }finally{await client.close();}
  await request('agent',cookie,{action:'revoke'});await invalid(token);
});
