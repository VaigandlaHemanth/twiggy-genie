import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
const origin=new URL(process.argv[2]??'http://127.0.0.1:3000');
if(!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&origin.protocol!=='https:'){
  throw Error('Use HTTPS outside loopback.');
}
const res=await fetch(new URL('/api/eval/token',origin),{
  method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({city:'Hyderabad',diet:'veg',allergens:['peanut'],budget:300})
});
assert.equal(res.status,201);
const {token}=await res.json();
const client=new Client({name:'twiggy-standalone-smoke',version:'1.0.0'});
try{
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',origin),{
    requestInit:{headers:{Authorization:'Bearer '+token},redirect:'error'}
  }));
  const {tools}=await client.listTools();
  const names=['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order'];
  for(const name of names) assert(tools.some(x=>x.name===name),name);
  const hints=name=>tools.find(t=>t.name===name)?.annotations;
  assert.equal(hints('set_cart_item')?.destructiveHint,true);
  assert.equal(hints('set_cart_item')?.idempotentHint,true);
  assert.equal(hints('add_to_cart')?.idempotentHint,false);
  assert.equal(hints('cancel_order')?.idempotentHint,true);
  assert.equal(hints('place_order')?.destructiveHint,true);
  async function call(name,args={}){
    const result=await client.callTool({name,arguments:args});
    assert(!result.isError,name);
    assert.equal(result.structuredContent.status,'ok',name);
    return result.structuredContent;
  }
  const [restaurant]=(await call('search_restaurants')).restaurants;
  const menu=await call('get_menu',{restaurant_id:restaurant.id});
  const dish=menu.dishes.find(d=>d.id===restaurant.dishes[0].id);
  assert.equal(dish.veg_type,'veg');assert(!dish.allergens.includes('peanut'));
  await call('add_to_cart',{dish_id:dish.id});
  const cart=await call('view_cart');
  assert.equal(cart.quote.total_paise,dish.price_paise);
  const preview=await call('preview_order');
  assert.deepEqual(preview.quote,cart.quote);
  const replay=await call('set_cart_item',{dish_id:dish.id,quantity:1});
  assert.equal(replay.cart_version,cart.cart_version);
  const {order_id}=await call('place_order',{confirmation_id:preview.confirmation_id});
  assert.deepEqual((await call('track_order',{order_id})).order.quote,preview.quote);
  assert.equal((await call('cancel_order',{order_id})).order.state,'CANCELLED');
  console.log('Standalone SDK check passed all eight tools on '+origin.origin+' with a disposable grader account.');
}finally{await client.close();}
