const $=id=>document.getElementById(id);
const money=paise=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:0}).format(paise/100);
const labels={veg:'Vegetarian',nonveg:'No diet restriction',jain:'Jain',eggetarian:'Eggetarian',tree_nut:'Tree nuts'};
const label=x=>labels[x]??x[0].toUpperCase()+x.slice(1).replaceAll('_',' ');
const list=a=>a.map(label).join(', ');
const errors={
  CHAT_RATE_LIMIT:'Genie has reached its chat limit. Try again later or order from the menu.',
  INVALID_LOGIN:'Could not sign in. Check your details and try again.',
  ACCOUNT_UNAVAILABLE:'Could not create this account. Try signing in or use another email.',
  TRY_AGAIN_LATER:'Too many attempts. Try again in a minute.',
  CHAT_FAILED:'Genie could not finish this request. Check your cart and try again.',
  DIFFERENT_RESTAURANT:'Your cart already has dishes from another restaurant. Remove them before switching.',
  OVER_BUDGET:'That would exceed your budget. Your cart is unchanged.',
  QUANTITY_LIMIT:'You can order up to ten of each dish.',DISH_NOT_ALLOWED:'This dish does not match your saved preferences.',
  EMPTY_CART:'Your cart is empty.',CART_CONFLICT:'Your cart changed. Review it and try again.',
  STALE_PREVIEW:'This receipt expired or changed. Review the cart again before confirming.',
  TOO_LATE_TO_CANCEL:'This order has already been dispatched.',SIGN_IN_REQUIRED:'Your session expired. Sign in again.',
  INVALID_PROFILE:'Check your email, address and preferences. Use at least 12 characters for your password.',ETA_EXCEEDED:'The delivery estimate exceeds your time limit.'
};
let profile,address,latest,timer,noticeTimer,searchNumber=0,activePreview;
function el(tag,text,cls){
  const n=document.createElement(tag);
  if(text!==undefined) n.textContent=text;
  if(cls) n.className=cls;
  return n;
}
function error(e){
  const box=$('modal').open?$('dialogError'):$('notice');
  box.textContent=errors[e.message]??'Could not complete that request. Refresh to check your cart or latest order.';
  box.hidden=false;
  clearTimeout(noticeTimer);
  if(box===$('notice')) noticeTimer=setTimeout(()=>box.hidden=true,6000);
}
async function run(btn,fn){
  if(btn?.disabled) return;
  if(btn) btn.disabled=true;
  $('dialogError').hidden=$('notice').hidden=true;
  try{await fn();}catch(e){error(e);}finally{if(btn) btn.disabled=false;}
}
function button(text,fn,cls){
  const b=el('button',text,cls);
  b.type='button';
  b.onclick=()=>run(b,fn);
  return b;
}
function submit(id,fn){
  const f=$(id);
  f.onsubmit=e=>{e.preventDefault();run(f.querySelector('button'),()=>fn(Object.fromEntries(new FormData(f))));};
}
async function api(path,body){
  const response=await fetch('/api/browser/'+path,body===undefined?{}:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if(data.error==='SIGN_IN_REQUIRED') reset();
  if(data.error) throw Error(data.error);
  return data;
}
const tool=(name,args={})=>api('tools/'+name,args);
function ok(data){if(data.status!=='ok') throw Error(data.status);return data;}
function modal(title,...nodes){
  $('dialogTitle').textContent=title;
  $('body').replaceChildren(...nodes);
  $('dialogError').hidden=true;
  if(!$('modal').open) $('modal').showModal();
}
function clearReview(){
  activePreview=undefined;
  if(location.hash.startsWith('#review/')) history.replaceState(null,'','/');
}
$('close').onclick=()=>$('modal').close();
$('modal').onclose=()=>{if($('modal').open) return;clearTimeout(timer);clearReview();$('body').replaceChildren();};
function reset(){
  clearTimeout(timer);profile=address=latest=undefined;
  for(const id of ['join','login','oldLogin']) $(id).reset();
  $('legacy').open=false;
  if($('modal').open) $('modal').close();
  $('city').textContent='Simulated orders';
  $('shop').hidden=$('account').hidden=$('track').hidden=true;
  $('entry').hidden=false;
  for(const id of ['results','cart','trace','summary']) $(id).replaceChildren();
  $('search').reset();$('chat').reset();$('sort').value='fast';$('jump').hidden=true;currentResults=[];restaurants=[];dishMatches=[];showDishes(false);chosen='';clearTimeout(debounce);searchNumber++;switchMode(false);
}
function tab(login){
  $('join').hidden=login;$('loginPanel').hidden=!login;
  $('notice').hidden=true;
  $('joinTab').setAttribute('aria-pressed',String(!login));
  $('loginTab').setAttribute('aria-pressed',String(login));
}
$('joinTab').onclick=()=>tab(false);$('loginTab').onclick=()=>tab(true);
for(const name of ['dairy','gluten','soy','peanut','tree_nut','egg','shellfish']){
  const l=el('label'),check=el('input');check.type='checkbox';check.name='avoid';check.value=name;
  l.append(check,label(name));$('allergens').append(l);
}
submit('join',async f=>{
  const allergens=new FormData($('join')).getAll('avoid');
  const profile={city:f.city,diet:f.diet,budget:Number(f.budget),allergens,
    ...(f.eta?{max_eta_minutes:Number(f.eta)}:{})};
  const data=await api('signup',{email:f.email,password:f.password,address:f.address,profile});
  await enter(data);
});
async function login(credentials){
  await api('login',credentials);
  await enter(await api('me'));
}
submit('login',login);
submit('oldLogin',f=>login({key:f.key.trim()}));
async function enter(me){
  for(const id of ['join','login','oldLogin']) $(id).reset();
  const health=await (await fetch('/healthz')).json();
  $('mode').textContent=health.mode==='gemini'?'Gemini':'Local test mode';
  profile=me.profile;address=me.address;latest=me.last_order_id;
  $('entry').hidden=true;$('shop').hidden=$('account').hidden=false;
  $('track').hidden=!latest;$('city').textContent=profile.city;
  $('summary').replaceChildren(...[
    ['Deliver to',address||profile.city],
    ['Diet',label(profile.diet)],['Avoiding',list(profile.allergens)||'None'],['Budget',money(profile.budget*100)],
    ['Max ETA',profile.max_eta_minutes?profile.max_eta_minutes+' min':'Any']
  ].map(([key,value])=>row(key,value)));
  await Promise.all([search(),cart()]);
  await route();
}
$('account').onclick=()=>{
  const output=el('div');
  const advanced=el('details'),controls=el('div');
  advanced.append(el('summary','Connect an MCP client'),controls);
  controls.append(el('p','An MCP token connects an external client to this cart for two hours. Issuing a new token replaces the previous one. Only this browser can approve your order.','note'),
    el('div',location.origin+'/mcp','key'),
    button('Issue MCP token',async()=>{const {token}=await api('agent',{action:'issue'});output.replaceChildren(el('div',token,'key'));}),
    output,button('Revoke MCP token',async()=>{await api('agent',{action:'revoke'});output.textContent='Token revoked.';}));
  modal('Account',el('p',[address,profile.city].filter(Boolean).join(', '),'address'),
    el('p',[label(profile.diet),money(profile.budget*100)+' budget'].join(' · ')),advanced,
    button('Sign out',async()=>{await api('logout',{});reset();tab(true);},'dark'));
};
function row(left,right){
  const r=el('div',undefined,'row');
  r.append(typeof left==='string'?el('span',left):left,typeof right==='string'?el('span',right):right);return r;
}
const cuisineTiles=['Biryani','South Indian','Healthy','Seafood','Chinese','Street Food','North Indian','Desserts'];
// Cycle the three illustrations per cuisine in the initial ETA order, even after filtering.
function photoClass(r){
  const index=restaurants.filter(other=>other.cuisine===r.cuisine).findIndex(other=>other.id===r.id);
  const variant=['',' more',' more last'][Math.max(0,index)%3];
  return 'photo c'+Math.max(0,cuisineTiles.indexOf(r.cuisine))+variant;
}
const displayName=(name,id)=>id&&name?.endsWith(' '+Number(id.slice(1)))?name.replace(/ \d+$/,''):name;
function rating(value){
  const badge=el('span','★ '+value.toFixed(1),'rating '+(value>=4?'great':value>=3.5?'good':'fair'));
  badge.setAttribute('aria-label',value.toFixed(1)+' out of 5');
  return badge;
}
function dishLine(d){
  const info=el('div'),name=el('strong',d.name);
  const kind=d.veg_type==='nonveg'?'Non-veg':label(d.veg_type);
  const marker=el('span',undefined,'dietDot '+d.veg_type);
  marker.title=kind;marker.setAttribute('aria-label',kind);
  name.prepend(marker);if(d.rating!=null) name.append(rating(d.rating));
  info.append(name,el('div',money(d.price_paise)+' · '+(d.eta_minutes?d.eta_minutes+' min ETA':d.prep_minutes+' min prep')+' · '+kind,'note'),
    el('small','Listed allergens · '+(list(d.allergens)||'None')));
  const add=button('Add',()=>edit('add_to_cart',{dish_id:d.id}),'add');
  add.title='Add '+d.name;
  return row(info,add);
}
function restaurant(r,full=false){
  const box=el('article',undefined,'card'+(full?' full':''));
  const photo=el('div',undefined,photoClass(r));
  photo.setAttribute('aria-hidden','true');
  const cover=el('div',undefined,'cover');
  cover.title=r.cuisine+' · Illustrative photo';
  cover.append(photo);
  const details=el('div',undefined,'details');
  const title=el('div',undefined,'restaurantTitle');
  title.append(el('h3',displayName(r.name,r.id)),rating(r.rating));
  const meta=el('div',undefined,'meta');
  const eta=r.dishes[0]?.eta_minutes;
  if(!full && eta) cover.append(el('span',eta+' min','eta'));
  meta.append(el('span',r.cuisine));
  details.append(title,meta);
  if(full){
    const count=el('span');
    meta.append(count);
    const find=el('input',undefined,'menuFind');find.type='search';find.placeholder='Find a dish on this menu';find.setAttribute('aria-label',find.placeholder);
    const lines=el('div');
    const fill=()=>{
      const rows=r.dishes.filter(d=>d.name.toLowerCase().includes(find.value.trim().toLowerCase()));
      count.textContent=rows.length+' matching '+(rows.length===1?'dish':'dishes');
      lines.replaceChildren(...rows.map(dishLine));
      if(!rows.length) lines.append(el('p','No matching dishes.','note'));
    };
    find.oninput=fill;fill();details.append(find,lines);
  }else{
    const mains=[...new Set(r.dishes.map(d=>d.name.replace(/\s*\([^)]*\)$/,'').trim()))].slice(0,2);
    details.append(el('div',mains.join(' · '),'specialties'));
    const open=button('',async()=>{
      const n=++searchNumber;
      const data=ok(await tool('get_menu',{restaurant_id:r.id}));
      if(n!==searchNumber) return;
      const matches=new Set(r.dishes.map(d=>d.id));
      data.dishes.sort((a,b)=>Number(matches.has(b.id))-Number(matches.has(a.id))||
        a.prep_minutes-b.prep_minutes||a.price_paise-b.price_paise||a.id.localeCompare(b.id));
      if(r.travel_minutes) for(const d of data.dishes) d.eta_minutes=d.prep_minutes+r.travel_minutes;
      history.pushState({menu:true,scroll:window.scrollY},'',location.pathname+location.search);
      showMenu(data);
    },'openMenu');
    open.setAttribute('aria-label','Open '+displayName(r.name,r.id)+' · '+r.cuisine+' menu');
    if(dishView){
      const link=button(displayName(r.name,r.id)+' →',()=>open.click());
      title.replaceChildren(link,rating(r.rating));
      details.replaceChildren(title,meta,...r.dishes.map(dishLine));
      box.replaceChildren(details);
      return box;
    }
    details.append(open);
  }
  box.append(cover,details);
  return box;
}
let rated=false,dishView=false,query='',dishMatches=[];
function showDishes(on){
  dishView=on;
  $('restTab').setAttribute('aria-pressed',String(!on));
  $('dishTab').setAttribute('aria-pressed',String(on));
}
$('restTab').onclick=()=>{showDishes(false);renderResults();};
$('dishTab').onclick=()=>{showDishes(true);renderResults();};
let currentResults=[],fromChat=false,restaurants=[],chosen='',debounce,returnScroll=0;
function switchMode(chat){
  $('askTab').setAttribute('aria-pressed',String(chat));$('findTab').setAttribute('aria-pressed',String(!chat));
  $('chat').hidden=$('mode').hidden=!chat;$('search').hidden=chat;
  if(!chat) $('trace').textContent='';
}
$('findTab').onclick=()=>{switchMode(false);$('search').elements.cuisine.focus();};
$('askTab').onclick=()=>{switchMode(true);$('chat').elements.message.focus();};
function browseMode(full){
  $('browseTitle').textContent=full?'Menu':fromChat?'Genie picks':query?'Search results':'Restaurants';
  $('sort').hidden=full;$('filters').hidden=full||fromChat;$('matches').hidden=full;
  $('viewTabs').hidden=full||fromChat||!query;
  $('results').classList.toggle('single',full);
  $('results').classList.toggle('dishResults',!full&&dishView);
}
function restore(){
  renderResults();
  window.scrollTo(0,returnScroll);
}
window.addEventListener('popstate',()=>{
  if(profile&&!location.hash&&$('results').classList.contains('single')&&!history.state?.menu) restore();
});
function back(){
  return button('← Back to results',async()=>{
    if(history.state?.menu) {history.back();return;}
    if(fromChat){$('search').reset();await search();}else renderResults();
    $('browseTitle').scrollIntoView({block:'start'});
  },'back');
}
function showMenu(data){
  searchNumber++;clearTimeout(debounce);
  if(!data.restaurant?.is_open) throw Error('RESTAURANT_UNAVAILABLE');
  returnScroll=window.scrollY;
  browseMode(true);
  $('results').replaceChildren(back(),restaurant({...data.restaurant,dishes:data.dishes},true));
  $('results').querySelector('.back').focus({preventScroll:true});
  $('browseTitle').scrollIntoView({block:'start'});
}
function renderResults(){
  browseMode(false);
  const results=(dishView?dishMatches:currentResults).filter(r=>fromChat||((!chosen||r.cuisine===chosen)&&(!rated||r.rating>=4)));
  const cheapest=r=>Math.min(...r.dishes.map(d=>d.price_paise));
  if($('sort').value==='rated') results.sort((a,b)=>b.rating-a.rating);
  if($('sort').value==='low') results.sort((a,b)=>cheapest(a)-cheapest(b));
  $('matches').textContent=String(dishView?results.reduce((sum,r)=>sum+r.dishes.length,0):results.length);
  $('results').replaceChildren(...(fromChat?[back()]:[]),...results.map(r=>restaurant(r)));
  if(!results.length) $('results').append(el('p','No matches. Try another dish or cuisine.','emptyResults'));
}
function filters(){
  const cuisines=[...new Set(restaurants.map(r=>r.cuisine))].sort();
  const top=button('★ 4+',()=>{rated=!rated;filters();renderResults();},'filter');
  top.setAttribute('aria-pressed',String(rated));
  $('filters').replaceChildren(...['',...cuisines].map(c=>{
    const b=button(c||'All',()=>{chosen=c;if(!c) rated=false;filters();renderResults();},'filter');
    b.setAttribute('aria-pressed',String(chosen===c&&(c!==''||!rated)));return b;
  }));
  $('filters').firstChild.after(top);
}
$('sort').onchange=renderResults;
async function search(value=''){
  clearTimeout(debounce);
  const number=++searchNumber;
  const term=value.trim().toLowerCase();
  const [base,dishes]=await Promise.all([
    restaurants.length?{restaurants}:tool('search_restaurants',{limit:20}),
    term?tool('search_restaurants',{limit:20,dish:term}):{restaurants:[]}
  ]);
  if(number!==searchNumber||!profile) return;
  restaurants=base.restaurants;
  dishMatches=dishes.restaurants;
  const found=new Map(dishMatches.map(r=>[r.id,r]));
  currentResults=restaurants.filter(r=>found.has(r.id)||[displayName(r.name,r.id),r.cuisine].some(t=>t.toLowerCase().includes(term)))
    .map(r=>found.get(r.id)??r).sort((a,b)=>a.dishes[0].eta_minutes-b.dishes[0].eta_minutes);
  chosen='';rated=false;query=term;showDishes(Boolean(term)&&dishView);fromChat=false;
  if(history.state?.menu) history.replaceState(null,'',location.pathname);
  filters();renderResults();
}
$('search').elements.cuisine.oninput=e=>{
  const term=e.target.value;clearTimeout(debounce);searchNumber++;
  debounce=setTimeout(()=>run(null,()=>search(term)),220);
};
submit('search',f=>search(f.cuisine));
const progressText={
  search_restaurants:'Finding matching dishes',get_menu:'Opening the menu',
  add_to_cart:'Adding to your cart',set_cart_item:'Updating your cart',
  view_cart:'Checking your cart',preview_order:'Checking your total',track_order:'Checking your order'
};
submit('chat',async f=>{
  clearTimeout(debounce);searchNumber++;

  const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(f)});
  if(res.status===429) throw Error('CHAT_RATE_LIMIT');
  if(!res.ok) throw Error('CHAT_FAILED');
  let buffer='',preview;$('trace').textContent='Checking your request…';
  try{
  for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
    const events=(buffer+chunk).split('\n\n');buffer=events.pop();
    for(const event of events){
      const data=JSON.parse(event.split('\n').find(x=>x.startsWith('data: ')).slice(6));
      if(data.type==='tool_start'){
        $('trace').textContent=(progressText[data.tool]||'Checking your request')+'…';
      }
      if(data.type==='tool_result'&&data.tool==='search_restaurants'){
        searchNumber++;
        currentResults=data.result.restaurants;fromChat=true;showDishes(false);renderResults();
      }
      if(data.type==='tool_result'&&data.tool==='preview_order'&&data.result.status==='ok') preview=data.result.preview_id;
      if(data.type==='tool_result'&&data.result.restaurant?.is_open) showMenu(data.result);
      if(data.type==='text_delta') $('trace').textContent=data.text;
      if(data.type==='turn_error'){$('trace').textContent='';throw Error('CHAT_FAILED');}
      if(data.type==='turn_end'){
        $('chat').reset();
        if(preview) await openReceipt(preview);
      }
    }
  }
  }finally{await cart();}
});
async function edit(name,args){
  const result=await tool(name,args);await cart();ok(result);
}
async function cart(){
  const data=await tool('view_cart'),box=$('cart');
  box.replaceChildren();
  const count=Object.values(data.items??{}).reduce((n,k)=>n+k,0);
  $('count').textContent=count+(count===1?' item':' items');
  $('jump').hidden=!count;
  $('jump').textContent='View cart · '+$('count').textContent+(data.quote?' · '+money(data.quote.total_paise):'');
  if(data.status==='EMPTY_CART'){
    const bag=el('div',undefined,'bag');bag.setAttribute('aria-hidden','true');bag.append(el('i'));
    const empty=el('div',undefined,'empty');
    empty.append(bag,el('strong','Your cart is empty'),el('p','Add a dish to get started.','note'));
    box.append(empty);return;
  }
  if(!data.quote){
    box.append(el('p','Cart needs review. Remove items to meet your latest constraints.'));
    for(const [i,id] of Object.keys(data.items).entries()){
      const name=data.item_names?.[id]||'item '+(i+1);
      box.append(button('Remove '+name,()=>edit('set_cart_item',{dish_id:id,quantity:0})));
    }
    return;
  }
  const q=data.quote;
  box.append(el('strong',displayName(q.restaurant_name,q.restaurant_id)));
  if(q.receipt){
    const budget=el('div',undefined,'budget');
    const meter=el('progress');meter.max=q.receipt.budget_paise;meter.value=q.total_paise;
    meter.setAttribute('aria-label','Budget used');
    budget.append(row('Budget',money(q.total_paise)+' / '+money(q.receipt.budget_paise)),meter);
    box.append(budget);
  }
  for(const line of q.lines){
    const adjust=n=>edit('set_cart_item',{dish_id:line.dish_id,quantity:line.quantity+n});
    const controls=el('div',undefined,'actions');
    controls.append(button('−',()=>adjust(-1)),el('span',line.quantity),button('+',()=>adjust(1)));
    const desc=el('div',line.name);desc.append(el('div',money(line.quantity*line.unit_price_paise),'note'));
    box.append(row(desc,controls));
  }
  box.append(row('Total',money(q.total_paise)),button('Review order',async()=>{
    const result=ok(await tool('preview_order'));await openReceipt(result.preview_id);
  },'primary'),el('p','Simulated checkout · No payment','note'));
}
function renderReceipt(id,q,second=false){
  const r=q.receipt,items=el('div');
  for(const l of q.lines){
    const desc=el('div',l.quantity+' × '+l.name);
    desc.append(el('div',(l.veg_type==='nonveg'?'Non-veg':label(l.veg_type))+(l.jain_friendly?' · Jain friendly':'')+
      ' · Listed allergens · '+(list(l.allergens)||'None'),'note'));
    items.append(row(desc,money(l.quantity*l.unit_price_paise)));
  }
  items.append(row('Fees',money(r.fees_paise)),row(el('strong','Payable total'),el('strong',money(q.total_paise))));
  const checks=el('div',undefined,'checks');
  checks.append(el('strong','✓ '+label(r.diet)),el('span',r.excluded_allergens.length?'✓ No listed matches for '+list(r.excluded_allergens):'No allergens excluded'),
    el('span','✓ '+money(q.total_paise)+' of '+money(r.budget_paise)+' budget'),
    el('span',r.eta_minutes==null?'ETA unavailable':'Estimated '+r.eta_minutes+' min'+(r.max_eta_minutes?' of '+r.max_eta_minutes+' min':'')+' ('+r.prep_minutes+' prep + '+r.travel_minutes+' travel)'));
  checks.append(el('span','Deliver to '+[address,profile.city].filter(Boolean).join(', '),'address'));
  const confirm=button((second?'Yes, confirm again · ':r.high_value?'Continue · ':'Yes, place order · ')+money(q.total_paise),async()=>{
    const result=await api('confirm',{preview_id:id,confirm_high_value:second});
    if(result.status==='HIGH_VALUE_CONFIRMATION_REQUIRED'){renderReceipt(id,result.quote,true);return;}
    if(result.status==='STALE_PREVIEW'){
      clearReview();modal('Review needed',el('p',errors.STALE_PREVIEW),button('Return to cart',()=>{$('modal').close();return cart();},'primary'));return;
    }
    latest=ok(result).order_id;clearReview();$('track').hidden=false;await Promise.all([cart(),track()]);
  },'primary');
  const acknowledgement=el('label',undefined,'ack');
  if(second){
    const check=el('input');check.type='checkbox';confirm.disabled=true;
    check.onchange=()=>{confirm.disabled=!check.checked;};
    acknowledgement.append(check,'I confirm the '+money(q.total_paise)+' total above ₹2,000.');
  }
  modal(second?'Confirm high-value order':'Constraint Receipt',el('h3',displayName(q.restaurant_name,q.restaurant_id)),items,checks,
    el('p','Based on menu listings. Cross-contact is unknown. Travel uses the city centre.','note'),
    second?acknowledgement:el('p','Simulated order. No money will be charged.','note'),confirm);
}
async function route(){
  const id=location.hash.match(/^#review\/([a-f0-9-]{36})$/i)?.[1];
  if(!profile||!id){if(activePreview) $('modal').close();return;}
  history.replaceState(null,'','/');
  await openReceipt(id);
}
async function openReceipt(id){
  activePreview=id;
  const result=await api('receipt/'+id);
  if(activePreview!==id) return;
  if(result.status!=='ok'){clearReview();await cart();throw Error(result.status);}
  renderReceipt(id,result.quote);
}
window.addEventListener('hashchange',()=>run(null,route));
window.addEventListener('focus',()=>{if(profile&&!$('modal').open) run(null,cart);});
async function track(){
  clearTimeout(timer);
  const orderId=latest;
  const {order}=ok(await tool('track_order',{order_id:orderId}));
  if(orderId!==latest) return;
  const status=el('div',label(order.state.toLowerCase()),'checks');
  // Only a display reference. Tracking and cancellation still use the full owner-scoped ID.
  const reference=order.order_id.slice(0,8).toUpperCase();
  const nodes=[status,el('p',displayName(order.quote.restaurant_name,order.quote.restaurant_id)+' · '+money(order.quote.total_paise)),
    el('p',order.quote.lines.map(l=>l.quantity+' × '+l.name).join(', '),'note'),
    el('p','Simulated order #'+reference,'note')];
  if(order.can_cancel) nodes.push(button('Cancel order',async()=>{
    if(!window.confirm('Cancel this simulated order?')) return;
    const result=await tool('cancel_order',{order_id:orderId});await track();ok(result);
  }));
  modal('Your order',...nodes);
  if(!['DELIVERED','CANCELLED'].includes(order.state)) timer=setTimeout(()=>{if($('modal').open) run(null,track);},4000);
}
new IntersectionObserver(([entry])=>$('jump').classList.toggle('visible',!entry.isIntersecting)).observe($('sidebar'));
$('track').onclick=()=>run($('track'),track);
run(null,async()=>{try{await enter(await api('me'));}catch(e){if(e.message!=='SIGN_IN_REQUIRED') throw e;tab(!!location.hash);}});
