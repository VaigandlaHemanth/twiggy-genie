import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {makeApp} from '../dist/src/app.js';
import {openDb,migrate} from '../dist/src/db.js';
import {seedCatalogue} from '../dist/src/catalogue.js';
import {fixture} from '../dist/src/planner.js';

const prompts=['Show veg biryani under ₹300','No peanuts','Add the second one','Make it two','Show my cart'];
const outcomes=['results','results','proposal','refusal','cart'];
const rounds=20;
function stats(samples){
  const sorted=[...samples].sort((a,b)=>a-b);
  const percentile=p=>Number(sorted[Math.ceil(p*sorted.length)-1].toFixed(1));
  return {p50:percentile(.5),p95:percentile(.95)};
}

async function benchmark(){
  // No database URL, external provider or existing account is ever used.
  const db=await openDb();
  let app,plannerCalls=0;
  try{
    await migrate(db);
    await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
    const counted={...fixture,plan(...args){plannerCalls++;return fixture.plan(...args);}};
    app=makeApp(db,undefined,counted).listen(0,'127.0.0.1');
    await once(app,'listening');
    const root='http://127.0.0.1:'+app.address().port;
    let cookie='';
    async function post(path,data){
      const response=await fetch(root+'/api/'+path,{method:'POST',signal:AbortSignal.timeout(15000),
        headers:{origin:root,cookie,'content-type':'application/json'},body:JSON.stringify(data)});
      const body=await response.text();
      if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
      return {status:response.status,body};
    }
    async function api(path,data={},expected=200){
      const {status,body}=await post('browser/'+path,data);
      assert.equal(status,expected,path+' returned HTTP '+status);
      return JSON.parse(body);
    }
    await api('signup',{email:randomUUID()+'@example.test',password:randomUUID(),address:'Demo Street',
      profile:{city:'Hyderabad',diet:'veg',budget:1000,allergens:[]}},201);
    const timings=prompts.map(()=>[]);
    const orderCount=async()=>Number((await db.query('SELECT count(*) AS n FROM orders'))[0].n);
    let preview,quote,options;
    for(let round=0;round<=rounds;round++){
      if(round===1) plannerCalls=0; // Exclude the complete warm-up conversation.
      for(const [i,message] of prompts.entries()){
        const start=performance.now();
        const {body,status}=await post('chat',{message});
        const ms=performance.now()-start;
        assert.equal(status,200,'Chat returned HTTP '+status);
        const events=body.split('\n\n').filter(Boolean).map(line=>JSON.parse(line.split('\ndata: ')[1]));
        assert.equal(events.at(-1).outcome,outcomes[i],message+' returned '+events.at(-1).outcome);
        if(round) timings[i].push(ms);
        const result=tool=>events.find(e=>e.type==='tool_result'&&e.tool===tool)?.result;
        if(i===1) options=result('search_restaurants').restaurants.flatMap(r=>r.dishes);
        if(i===2){
          ({preview_id:preview,quote}=result('preview_order'));
          assert.ok(preview);
          assert.equal(quote.lines[0].dish_id,options[1].id);
          assert.equal(quote.receipt.budget_paise,30000);
          assert.deepEqual(quote.receipt.excluded_allergens,['peanut']);
          assert.ok(quote.total_paise<=30000 && quote.total_paise*2>30000);
        }
      }
      const cart=await api('tools/view_cart');
      assert.deepEqual(cart.items,{[options[1].id]:1});
      assert.equal(cart.quote.total_paise,quote.total_paise);
      if(round<rounds){
        await api('tools/set_cart_item',{dish_id:options[1].id,quantity:0});
        if(round===0) assert.equal((await api('confirm',{preview_id:preview},409)).status,'STALE_PREVIEW');
        await api('forget');
      }
    }
    assert.equal(await orderCount(),0);
    const replies=await Promise.all(Array.from({length:10},()=>api('confirm',{preview_id:preview})));
    const ids=new Set(replies.map(r=>r.order_id));
    assert.ok(replies.every(r=>r.status==='ok'&&r.order_id));
    assert.equal(ids.size,1);
    const orders=await orderCount();
    assert.equal(orders,1);
    const samples=timings.flat();
    return {finished:new Date().toISOString(),rounds,turns:samples.length,...stats(samples),plannerCalls,
      steps:prompts.map((message,i)=>({message,outcome:outcomes[i],...stats(timings[i])})),
      price:quote.total_paise/100,quantity:quote.lines[0].quantity,staleRejected:true,attempts:replies.length,orders};
  }finally{
    app?.close();app?.closeAllConnections();await db.close();
  }
}

function print(report){
  console.log('Twiggy  /  local HTTP + PGlite  /  offline, no Gemini');
  console.table(report.steps);
  console.log(JSON.stringify(report));
}

let report=await benchmark();
print(report);
if(process.argv.includes('--serve')){
  let host;
  const html=await readFile(new URL('./benchmark.html',import.meta.url));
  let busy=false;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    if(req.headers.host!==host) return res.writeHead(403).end();
    if(req.method==='GET'&&req.url==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
    res.setHeader('Content-Type','application/json');
    if(req.method==='POST'&&req.url==='/run'){
      if(req.headers.origin!=='http://'+host) return res.writeHead(403).end();
      if(busy) return res.writeHead(409).end();
      busy=true;
      try{report=await benchmark();print(report);}
      catch(error){console.error(error);return res.writeHead(500).end();}
      finally{busy=false;}
    }else if(req.method!=='GET'||req.url!=='/report') return res.writeHead(404).end();
    res.end(JSON.stringify(report));
  });
  server.listen(Number(process.env.BENCHMARK_PORT??3190),'127.0.0.1',()=>{
    const {port}=server.address();
    host='127.0.0.1:'+port;
    if(process.send) process.send({port});
    else console.log('Open http://'+host+'/');
  });
}
