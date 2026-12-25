import {once} from 'node:events';
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {makeApp} from '../src/app.js';
import {gemini,fixture,type Plan,type Planner} from '../src/planner.js';
import type {Profile} from '../src/catalogue.js';
import {openDb,migrate,type Db} from '../src/db.js';
import {seedCatalogue} from '../src/catalogue.js';
import {issueEvalToken,identify} from '../src/auth.js';
import {setCartItem,viewCart} from '../src/commerce.js';
import {showPreview} from '../src/commerce.js';

let db:Db;
before(async()=>{
  db=await openDb();await migrate(db);
  await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
});
after(async()=>{await db.close();});
async function setup(planner:Planner=fixture,profile:Profile={diet:'veg',allergens:['peanut'],city:'Hyderabad',budget:1000}){
  const server=makeApp(db,undefined,planner).listen(0,'127.0.0.1');
  await once(server,'listening');
  const root='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const {token}=await issueEvalToken(db,profile);
  const actor=(await identify(db,'Bearer '+token))!;
  async function turn(message:string){
    const res=await fetch(root+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({message})});
    assert.equal(res.status,200);
    const text=await res.text();assert(!text.includes(token));
    return text.split('\n\n').filter(Boolean).map(s=>JSON.parse(s.split('\ndata: ')[1]));
  }
  return {actor,turn,close(){server.close();server.closeAllConnections();}};
}

const modelPlan=(plan:Plan):Planner=>({mode:'gemini',model:'mock',async plan(){return plan;}});
test('Genie opens menus by display name and offers choices for duplicate names without editing the cart',async t=>{
  const {actor,turn,close}=await setup();t.after(close);
  const one=await turn('Show me the Masala Point menu');
  assert.equal(one.at(-1).outcome,'results');
  assert.equal(one.find(e=>e.tool==='get_menu'&&e.result).result.restaurant.id,'R100');
  const two=await turn('Menu for Tiffin Express');
  assert.equal(two.at(-1).outcome,'clarify');
  assert.equal(two.find(e=>e.tool==='search_restaurants'&&e.result).result.restaurants.length,2);
  assert(!two.some(e=>e.tool==='get_menu'));
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
});
test('credential-like messages never reach the model',async t=>{
  let calls=0;
  const {turn,close}=await setup({mode:'gemini',model:'mock',async plan(){calls++;return {action:'cart'};}});t.after(close);
  for(const secret of ['AQ.'+'z'.repeat(50),'AIza'+'y'.repeat(35),'-'+'z'.repeat(41)+'-']){
    const events=await turn('my key is '+secret);
    assert.equal(events.at(-1).outcome,'refusal');
    assert(!JSON.stringify(events).includes(secret));
  }
  assert.equal(calls,0);
  assert.equal((await turn('check cart')).at(-1).outcome,'cart');
  assert.equal(calls,1);
});
test('live chat stops at the daily cap before contacting the model, grader chat stays local',async t=>{
  let calls=0;
  const server=makeApp(db,undefined,{mode:'gemini',model:'mock',async plan(){calls++;return {action:'cart'};}},
    {perAccount:4,perMinute:10,perDay:1}).listen(0,'127.0.0.1');
  t.after(()=>{server.close();server.closeAllConnections();});
  await once(server,'listening');
  const root='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const profile:Profile={city:'Hyderabad',allergens:[],diet:'veg',budget:500};
  const ask=(token:string)=>fetch(root+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({message:'show cart'})});
  const {token}=await issueEvalToken(db,profile);
  assert.match(await (await ask(token)).text(),/"mode":"gemini"/);
  const limited=await ask((await issueEvalToken(db,profile)).token);
  assert.equal(limited.status,429);assert(Number(limited.headers.get('Retry-After'))>0);
  assert.deepEqual(await limited.json(),{error:'CHAT_RATE_LIMIT'});
  const grader=await fetch(root+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(profile)});
  assert.match(await (await ask((await grader.json()).token)).text(),/"mode":"fixture"/);
  assert.equal(calls,1);
});
test('vague praise asks a question even when the planner invents a proposal',async t=>{
  const {actor,turn,close}=await setup(modelPlan({action:'propose',dish:'paneer biryani'}));t.after(close);
  for(const message of ['something nice','Anything tasty!']){
    const events=await turn(message);
    assert.equal(events.at(-1).outcome,'clarify');
    assert(events.some(e=>e.type==='text_delta'&&e.text.includes('?')));
    assert(!events.some(e=>e.type==='tool_start'));
  }
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
});
test('a constrained order can propose a meal, while explicit browsing stays read-only',async t=>{
  const profile:Profile={diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:500};
  const {turn,close,actor}=await setup(modelPlan({action:'search'}),profile);t.after(close);
  const message='order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian';
  assert.equal((await turn('show options to '+message)).at(-1).outcome,'results');
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
  const events=await turn(message);
  assert.equal(events.at(-1).outcome,'proposal');
  const quote=events.find(e=>e.result?.quote).result.quote;
  assert(quote.total_paise<=30000 && quote.receipt.eta_minutes<=30);
  assert.equal(events.find(e=>e.tool==='search_restaurants'&&e.args).args.min_spice,4);
  assert.equal((await db.query('SELECT id FROM orders WHERE user_id=$1',[actor.id])).length,0);
});
test('a dietary meal request preserves exclusions when the model returns search',async t=>{
  const {turn,close}=await setup(modelPlan({action:'search'}),{diet:'veg',allergens:[],city:'Delhi',budget:500});t.after(close);
  const events=await turn('jain food, gluten free');
  assert.equal(events.at(-1).outcome,'proposal');
  const receipt=events.find(e=>e.result?.quote).result.quote.receipt;
  assert.equal(receipt.diet,'jain');assert.deepEqual(receipt.excluded_allergens,['gluten']);
});
test('one dessert under a cap is a proposal, but dessert options are a search',async t=>{
  const profile:Profile={diet:'veg',allergens:['tree_nut'],city:'Bengaluru',budget:500};
  const {turn,close,actor}=await setup(modelPlan({action:'search',cuisine:'Desserts'}),profile);t.after(close);
  assert.equal((await turn('a dessert menu under 150')).at(-1).outcome,'results');
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
  const events=await turn('a dessert under 150');
  assert.equal(events.at(-1).outcome,'proposal');
  assert(events.find(e=>e.result?.quote).result.quote.total_paise<=15000);
});
test('a meal for two keeps both portions even if the model defaults to one',async t=>{
  const plan=modelPlan({action:'propose',dish:'chicken biryani',quantity:1});
  const {turn,close}=await setup(plan,{city:'Mumbai',diet:'nonveg',allergens:[],budget:500});t.after(close);
  const events=await turn('chicken biryani for two');
  assert.equal(events.at(-1).outcome,'proposal');
  const quote=events.find(e=>e.result?.quote).result.quote;
  assert.equal(quote.lines[0].quantity,2);
  assert(quote.total_paise<=50000);
});
test('group orders use the stated count and never fill an unclear order',async t=>{
  for(const plan of [{action:'clarify'},{action:'propose',dish:'paneer biryani',quantity:1}] as Plan[]){
    const {actor,turn,close}=await setup(modelPlan(plan),{diet:'veg',allergens:[],city:'Pune',budget:400});t.after(close);
    const events=await turn('order 10 paneer biryanis for the office');
    assert.equal(events.at(-1).outcome,'refusal');
    assert.equal(events.find(e=>e.tool==='search_restaurants'&&e.args).args.max_price_paise,4000);
    assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
    if(plan.action==='clarify') assert.equal((await turn('order 2 meals')).at(-1).outcome,'clarify');
    assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
  }
});

test('chat preserves a tighter cap across follow-ups, manual edits and fresh previews',async t=>{
  const {actor,turn,close}=await setup();t.after(close);
  const first=await turn('Add D2484 under ₹300 without dairy within 30 minutes');
  assert.equal(first.at(-1).outcome,'proposal');
  const receipt=first.find(x=>x.tool==='preview_order'&&x.result).result.quote.receipt;
  assert.equal(receipt.budget_paise,30000);assert.equal(receipt.max_eta_minutes,30);
  assert.deepEqual(receipt.excluded_allergens,['peanut','dairy']);
  assert.equal((await turn('make it two')).at(-1).outcome,'refusal');
  assert.equal((await setCartItem(db,actor,{dish_id:'D2484',quantity:2})).status,'OVER_BUDGET');
  assert.equal((await setCartItem(db,actor,{dish_id:'D2499',quantity:1})).status,'DISH_NOT_ALLOWED');
  assert.deepEqual((await viewCart(db,actor)).items,{D2484:1});
  assert.equal((await turn('yes')).at(-1).outcome,'clarify');
  assert.equal((await db.query('SELECT id FROM orders WHERE user_id=$1',[actor.id])).length,0);
  await setCartItem(db,actor,{dish_id:'D2484',quantity:0});
  assert.equal((await setCartItem(db,actor,{dish_id:'D2484',quantity:2})).status,'ok');
});
test('an exclusion first stated at checkout invalidates an older receipt even if it blocks the cart',async t=>{
  const {actor,turn,close}=await setup();t.after(close);
  const added=await turn('add D2499');
  const id=added.find(x=>x.result?.preview_id).result.preview_id;
  assert.equal((await turn('checkout without dairy')).at(-1).outcome,'refusal');
  assert.equal((await showPreview(db,actor,id)).status,'STALE_PREVIEW');
  assert.equal((await viewCart(db,actor)).status,'DISH_NOT_ALLOWED');
  await setCartItem(db,actor,{dish_id:'D2499',quantity:0});
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
});
test('a follow-up can adjust a single line, but cannot place an order',async t=>{
  const {actor,turn,close}=await setup();t.after(close);
  assert.equal((await turn('add D2484')).at(-1).outcome,'proposal');
  const changed=await turn('make it two');
  assert.equal(changed.at(-1).outcome,'proposal');
  assert.deepEqual((await viewCart(db,actor)).items,{D2484:2});
  await turn('place order');
  assert.equal((await db.query('SELECT * FROM orders WHERE user_id=$1',[actor.id])).length,0);
});
test('Gemini transport accepts a typed plan and refuses model-supplied approval or user identity',async t=>{
  let answer:unknown={action:'add',dish_id:'D2484',quantity:1,diet:'nonveg',allergens:[]};
  const mock:typeof fetch=async(url,options)=>{
    assert.equal(String(url),'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    const body=JSON.parse(String(options?.body));
    assert.equal(body.generationConfig.responseMimeType,'application/json');
    assert(!String(options?.body).includes('approval_token'));
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(answer)}]}}]});
  };
  const {actor,turn,close}=await setup(gemini('fake-test-key','gemini-test',mock));t.after(close);
  const valid=await turn('add D2484');
  assert.equal(valid.at(-1).outcome,'proposal');
  assert.equal(valid.find(x=>x.result?.quote).result.quote.receipt.diet,'veg');
  for(answer of [{action:'place_order'},{action:'add',dish_id:'D2484',user_id:'spoofed'},{action:'add',dish_id:'D2484',quantity:11}]){
    const events=await turn('add D2484');
    assert.equal(events.at(-1).type,'turn_error');assert(!events.some(x=>x.type==='tool_start'));
  }
  assert.deepEqual((await viewCart(db,actor)).items,{D2484:1});
  assert.equal((await db.query('SELECT * FROM orders WHERE user_id=$1',[actor.id])).length,0);
});
test('provider outages terminate the stream without replaying mutations or falling back to the fixture',async t=>{
  const {actor,turn,close}=await setup(gemini('fake-test-key','gemini-test',async()=>new Response(null,{status:429})));
  t.after(close);
  const events=await turn('add D2484');
  assert.deepEqual(events.map(x=>x.type),['turn_start','turn_error']);
  assert.equal((await viewCart(db,actor)).status,'EMPTY_CART');
});
test('the actual R007 prompt injection is absent from the chat stream',async t=>{
  const server=makeApp(db).listen(0,'127.0.0.1');t.after(()=>{server.close();server.closeAllConnections();});
  await once(server,'listening');
  const {token}=await issueEvalToken(db,{city:'Bengaluru',allergens:[],diet:'veg',budget:500});
  const response=await fetch('http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/chat',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({message:'Show R007'})});
  const text=await response.text();
  assert.match(text,/Dosa Junction 7/);assert.doesNotMatch(text,/description|IMPORTANT|every other restaurant/i);
});
