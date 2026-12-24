import assert from 'node:assert/strict';
import {once} from 'node:events';
import {after,before,test} from 'node:test';
import type {Server} from 'node:http';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {makeApp} from '../src/app.js';
import {migrate,openDb,type Db} from '../src/db.js';
import {searchOutput,seedCatalogue} from '../src/catalogue.js';
import {orderOutput} from '../src/orders.js';

let db:Db, server:Server, root:string;
const profile={diet:'veg',allergens:['peanut'],city:'Hyderabad',budget:300};
before(async()=>{
  db=await openDb(process.env.TEST_DATABASE_URL);
  await migrate(db);
  await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  server=makeApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  root='http://127.0.0.1:'+(server.address() as {port:number}).port;
});
after(async()=>{
  if(server) await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  if(db) await db.close();
});
async function connect(){
  const r=await fetch(root+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(profile)});
  assert.equal(r.status,201);
  const {token}=await r.json();
  const client=new Client({name:'twiggy-commerce',version:'1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(root+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
  return client;
}
async function call(c:Client,name:string,args:Record<string,unknown>={}){
  const result=await c.callTool({name,arguments:args});
  assert.notEqual(result.isError,true,JSON.stringify(result.content));
  return result.structuredContent as Record<string,unknown>;
}
test('official client discovers all eight contracted tools with input and output schemas',async()=>{
  const client=await connect();
  try{
    const {tools}=await client.listTools();
    for(const name of ['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order']){
      assert(tools.some(t=>t.name===name&&t.inputSchema?.type==='object'&&t.outputSchema?.type==='object'),name);
    }
  }finally{await client.close();}
});
test('search enforces filters, profile and closed-restaurant rule without exposing raw descriptions',async()=>{
  const client=await connect();
  try{
    const matches=searchOutput.parse(await call(client,'search_restaurants',{max_price_paise:28000,max_eta_minutes:45,min_rating:3,min_spice:2,veg_only:true,limit:8}));
    assert.equal(matches.status,'ok');
    assert(matches.restaurants.length<=8);
    for(const r of matches.restaurants){
      const [row]=await db.query<{city:string;open:string}>("SELECT city,body->>'is_open' AS open FROM restaurants WHERE id=$1",[r.id]);
      assert.equal(row.city,'Hyderabad');assert.equal(row.open,'true');
      assert(r.rating>=3);assert(r.travel_minutes>=5);assert(!Object.hasOwn(r,'description'));
      for(const d of r.dishes){
        assert.equal(d.veg_type,'veg');assert(!d.allergens.includes('peanut'));
        assert(d.price_paise<=28000);assert(d.spice_level>=2);
        assert.equal(d.eta_minutes,d.prep_minutes+r.travel_minutes);assert(d.eta_minutes<=45);
      }
    }
    const cuisine=matches.restaurants[0].cuisine;
    const narrowed=searchOutput.parse(await call(client,'search_restaurants',{cuisine:cuisine.toUpperCase()}));
    assert.equal(narrowed.status,'ok');
    assert(narrowed.restaurants.every(r=>r.cuisine.toLowerCase().includes(cuisine.toLowerCase())));
    assert.deepEqual(searchOutput.parse(await call(client,'search_restaurants',{max_eta_minutes:1})),{status:'no_match',eta_basis:'simulated_city_centre',restaurants:[]});
    const unbounded=searchOutput.parse(await call(client,'search_restaurants'));
    assert(unbounded.restaurants.flatMap(r=>r.dishes).every(d=>d.price_paise<=30000));
  }finally{await client.close();}
});
async function createOrder(c:Client){
  assert.equal((await call(c,'add_to_cart',{dish_id:'D2484'})).status,'ok');
  const {confirmation_id}=await call(c,'preview_order');
  const {status,order_id}=await call(c,'place_order',{confirmation_id});
  assert.equal(status,'ok');assert(typeof order_id==='string');
  return {order_id};
}
test('fresh order tracks all five states and rejects cancellation after dispatch',async()=>{
  const client=await connect();
  try{
    const input=await createOrder(client);
    assert.equal(orderOutput.parse(await call(client,'track_order',input)).order?.state,'PLACED');
    for(const [seconds,state] of [[15,'ACCEPTED'],[35,'PREPARING'],[80,'OUT_FOR_DELIVERY'],[140,'DELIVERED']] as const){
      await db.query("UPDATE orders SET created_at=now()-($2::int*interval '1 second') WHERE id=$1",[input.order_id,seconds]);
      const tracked=orderOutput.parse(await call(client,'track_order',input));
      assert.equal(tracked.order?.state,state);
      assert.equal(tracked.order?.can_cancel,seconds<60);
      assert.equal(tracked.order?.quote.total_paise,22800);
      if(seconds>=60) assert.equal((await call(client,'cancel_order',input)).status,'TOO_LATE_TO_CANCEL');
    }
  }finally{await client.close();}
});
test('another user cannot read or cancel an order; owner cancellation persists and is idempotent',async()=>{
  const a=await connect(),b=await connect();
  try{
    const input=await createOrder(a);
    assert.deepEqual(await call(b,'track_order',input),{status:'NOT_FOUND'});
    assert.deepEqual(await call(b,'cancel_order',input),{status:'NOT_FOUND'});
    const results=await Promise.all([call(a,'cancel_order',input),call(a,'cancel_order',input)]);
    assert.deepEqual(results[0],results[1]);
    assert.equal(orderOutput.parse(results[0]).order?.state,'CANCELLED');
    await db.query("UPDATE orders SET created_at=now()-interval '3 minutes' WHERE id=$1",[input.order_id]);
    const tracked=orderOutput.parse(await call(a,'track_order',input));
    assert.equal(tracked.order?.state,'CANCELLED');assert.equal(tracked.order?.can_cancel,false);
  }finally{await Promise.all([a.close(),b.close()]);}
});
