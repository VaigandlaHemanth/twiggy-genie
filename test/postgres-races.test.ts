import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {identify,issueEvalToken,type Actor} from '../src/auth.js';
import {approvePreview,placeOrder,previewOrder,setCartItem} from '../src/commerce.js';
import {migrate,openDb,type Db} from '../src/db.js';

const database=process.env.TEST_DATABASE_URL;
let a:Db,b:Db;
const rounds=50;
before(async()=>{
  if(!database) return;
  a=await openDb(database);b=await openDb(database); // distinct pools
  await migrate(a);
  await a.query("INSERT INTO restaurants VALUES('R998','Pune',$1::jsonb) ON CONFLICT DO NOTHING",[JSON.stringify({id:'R998',city:'Pune',is_open:true})]);
  const d={id:'D8998',name:'Test dish',price:300,allergens:[],veg_type:'veg',jain_friendly:true};
  await a.query("INSERT INTO dishes VALUES('D8998','R998',$1::jsonb) ON CONFLICT DO NOTHING",[JSON.stringify(d)]);
});
after(async()=>{await Promise.all([a?.close(),b?.close()]);});
const edit=(db:Db,actor:Actor,quantity:number)=>setCartItem(db,actor,{dish_id:'D8998',quantity});
const states=async(actor:Actor)=>{
  const o=await a.query<{id:string;quote:{lines:{quantity:number}[]}}>('SELECT id,quote FROM orders WHERE user_id=$1',[actor.id]);
  const [c]=await a.query<{version:number;items:Record<string,number>}>('SELECT version,items FROM carts WHERE user_id=$1',[actor.id]);
  return {o,c};
};
async function ready(){
  const auth=await issueEvalToken(a,{city:'Pune',diet:'veg',allergens:[],budget:1000});
  const actor=await identify(a,'Bearer '+auth.token);assert(actor);
  assert.equal((await edit(a,actor,1)).status,'ok');
  const quote=await previewOrder(a,actor);assert(quote.preview_id);
  assert.equal((await approvePreview(a,actor,quote.preview_id,false)).status,'ok');
  return {actor,input:{preview_id:quote.preview_id}};
}
test('real PostgreSQL: duplicate confirmations converge to one order in 50 rounds',{skip:!database,timeout:30000},async()=>{
  for(let i=0;i<rounds;i++){
    const {actor,input}=await ready();
    const [x,y]=await Promise.all([placeOrder(a,actor,input),placeOrder(b,actor,input)]);
    assert.equal(x.status,'ok');assert.deepEqual(x,y);
    const {o,c}=await states(actor);
    assert.equal(o.length,1);assert.equal(o[0].id,x.order_id);
    assert.equal(c.version,2);assert.deepEqual(c.items,{});
  }
});
test('real PostgreSQL: cart edit and placement leave only valid state in 50 rounds',{skip:!database,timeout:30000},async(t)=>{
  const outcomes:Record<string,number>={};
  for(let i=0;i<rounds;i++){
    const {actor,input}=await ready();
    const [order,change]=await Promise.all([placeOrder(a,actor,input),edit(b,actor,2)]);
    const {o,c}=await states(actor);
    const k=order.status+'/'+change.status;outcomes[k]=(outcomes[k]??0)+1;
    if(order.status==='ok'){
      assert.equal(o.length,1);assert.equal(o[0].quote.lines[0].quantity,1);
      if(change.status==='ok'){assert.equal(change.cart_version,3);assert.deepEqual(c.items,{D8998:2});}
      else{assert.equal(change.status,'CART_CONFLICT');assert.deepEqual(c.items,{});}
    }else{
      assert.equal(order.status,'STALE_PREVIEW');assert.equal(change.status,'ok');
      assert.equal(o.length,0);assert.equal(c.version,2);assert.deepEqual(c.items,{D8998:2});
    }
  }
  t.diagnostic(JSON.stringify(outcomes));
});
test('real PostgreSQL: a committed edit wins after checkout read, before its atomic write',{skip:!database,timeout:10000},async()=>{
  const {actor,input}=await ready();
  let seen!:()=>void, resume!:()=>void;
  const reached=new Promise<void>(resolve=>{seen=resolve;});
  const release=new Promise<void>(resolve=>{resume=resolve;});
  const paused:Db={
    query:async<T extends Record<string,unknown>>(sql:string,params?:unknown[])=>{
      if(sql.trimStart().startsWith('WITH used AS')) {seen();await release;}
      return a.query<T>(sql,params);
    },close:()=>Promise.resolve(),
  };
  const placing=placeOrder(paused,actor,input);
  try{
    assert.equal(await Promise.race([reached.then(()=>true),placing.then(()=>false)]),true,'Checkout did not reach commit');
    assert.equal((await edit(b,actor,2)).status,'ok');
  }finally{resume();}
  assert.equal((await placing).status,'STALE_PREVIEW');
  const {o,c}=await states(actor);
  assert.equal(o.length,0);assert.equal(c.version,2);assert.deepEqual(c.items,{D8998:2});
});

test('real PostgreSQL: checkout wins while a cart edit is waiting to write',{skip:!database,timeout:10000},async()=>{
  const {actor,input}=await ready();
  let seen!:()=>void, resume!:()=>void;
  const reached=new Promise<void>(resolve=>{seen=resolve;});
  const release=new Promise<void>(resolve=>{resume=resolve;});
  const paused:Db={
    query:async<T extends Record<string,unknown>>(sql:string,params?:unknown[])=>{
      if(sql.trimStart().startsWith('INSERT INTO carts(')){seen();await release;}
      return b.query<T>(sql,params);
    },close:()=>Promise.resolve(),
  };
  const changing=edit(paused,actor,2);
  try{
    assert.equal(await Promise.race([reached.then(()=>true),changing.then(()=>false)]),true,'Edit did not reach its write');
    assert.equal((await placeOrder(a,actor,input)).status,'ok');
  }finally{resume();}
  assert.equal((await changing).status,'CART_CONFLICT');
  const {o,c}=await states(actor);
  assert.equal(o.length,1);assert.equal(o[0].quote.lines[0].quantity,1);
  assert.equal(c.version,2);assert.deepEqual(c.items,{});
});
