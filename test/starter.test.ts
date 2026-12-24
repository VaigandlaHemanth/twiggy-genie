import {once} from 'node:events';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import type {Server} from 'node:http';
import {Client} from '@modelcontextprotocol/client';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {makeApp} from '../src/app.js';
import {migrate,openDb,type Db} from '../src/db.js';
import {menuOutput,seedCatalogue} from '../src/catalogue.js';
import {identify} from '../src/auth.js';

let db:Db, server:Server, root:string;
const standard={diet:'nonveg',allergens:[],city:'Bengaluru',budget:1000};
before(async()=>{
  db=await openDb();
  await migrate(db);
  const dir=process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1';
  await seedCatalogue(db,dir);
  await seedCatalogue(db,dir);
  server=makeApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string') throw new Error('No test address');
  root='http://127.0.0.1:'+address.port;
});
after(async()=>{
  if(server) await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  if(db) await db.close();
});
const headers=(token?:string)=>({'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})});
async function tokenFor(profile:object){
  const response=await fetch(root+'/api/eval/token',{method:'POST',headers:headers(),body:JSON.stringify(profile)});
  assert.equal(response.status,201);
  const body=await response.json();
  assert.match(body.token,/^[A-Za-z0-9_-]{43}$/);
  return body.token as string;
}
async function menu(token:string,id='R001'){
  const client=new Client({name:'twiggy-integration',version:'1.0.0'});
  const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}});
  try{
    await client.connect(transport);
    const tools=await client.listTools();
    assert(tools.tools.some(t=>t.name==='get_menu' && t.inputSchema && t.outputSchema));
    const result=await client.callTool({name:'get_menu',arguments:{restaurant_id:id}});
    assert.notEqual(result.isError,true);
    return menuOutput.parse(result.structuredContent);
  }finally{await client.close();}
}
test('seed import preserves all ids and is idempotent',async()=>{
  assert.equal((await db.query<{count:string}>('SELECT count(*)::text AS count FROM restaurants'))[0].count,'120');
  assert.equal((await db.query<{count:string}>('SELECT count(*)::text AS count FROM dishes'))[0].count,'3000');
  assert.equal((await db.query<{count:string}>("SELECT count(*)::text AS count FROM dishes WHERE restaurant_id='R001'"))[0].count,'25');
});
test('official MCP SDK lists and calls authenticated get_menu',async()=>{
  const result=await menu(await tokenFor(standard));
  assert.equal(result.restaurant?.id,'R001');
  assert.equal(result.dishes.length,25);
  assert.equal(result.excluded_count,0);
});
test('separate bearer tokens load separate authoritative profiles',async()=>{
  const a=await tokenFor(standard), b=await tokenFor({...standard,diet:'jain',allergens:['dairy','peanut','tree_nut'],budget:300});
  const one=await identify(db,'Bearer '+a), two=await identify(db,'Bearer '+b);
  assert(one&&two);
  assert.notEqual(one.id,two.id);
  assert.notEqual(a,b);
  const out=await menu(b);
  assert(out.excluded_count>0);
  for(const d of out.dishes){
    assert.equal(d.veg_type,'veg');assert.equal(d.jain_friendly,true);
    assert(d.price_paise<=30000);
    assert(!d.allergens.some(x=>['dairy','peanut','tree_nut'].includes(x)));
  }
  assert.equal((await menu(a)).dishes.length,25);
});
test('missing bearer and expired token rejected',async()=>{
  for(const token of [undefined,await tokenFor(standard)]){
    if(token) await db.query("UPDATE eval_users SET expires_at=now()-interval '1 hour' WHERE id=$1",[(await identify(db,'Bearer '+token))!.id]);
    const response=await fetch(root+'/mcp',{method:'POST',headers:headers(token),body:'{}'});
    assert.equal(response.status,401);
  }
});
test('invalid profile refused',async()=>{
  const r=await fetch(root+'/api/eval/token',{method:'POST',headers:headers(),body:JSON.stringify({...standard,budget:-1})});
  assert.equal(r.status,400);
});
test('menu rejects restaurants outside the user city',async()=>{
  const result=await menu(await tokenFor({...standard,city:'Hyderabad'}));
  assert.equal(result.status,'outside_city'); assert.equal(result.dishes.length,0);
});
test('chat actually emits SSE tool events matching the shared MCP output',async()=>{
  const token=await tokenFor(standard);
  const response=await fetch(root+'/api/chat',{method:'POST',headers:headers(token),body:JSON.stringify({message:'Show R001'})});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type')??'',/text\/event-stream/);
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let transcript=''; while(true){const x=await reader.read();if(x.done) break; transcript+=x.value;}
  const events=transcript.split('\n\n').filter(Boolean).map(s=>JSON.parse(s.split('\n').find(l=>l.startsWith('data: '))!.slice(6)));
  assert.deepEqual(events.map(e=>e.type),['turn_start','tool_start','tool_result','text_delta','turn_end']);
  assert.equal(events[0].mode,'fixture');
  assert.deepEqual(events[2].result,await menu(token));
  assert(!transcript.includes(token));
  assert(!Object.hasOwn(events[2].result.restaurant,'description'));
});
