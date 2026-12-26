import {families,dishFamily,menuControls} from './menu.js';
import {icon,counter} from './controls.js';
import {voiceControls} from './voice.js';
import {groupControls} from './group.js';
import {turnHistory} from './turn-history.js';
import {parseRupees} from './rupees.js';
const $=id=>document.getElementById(id);
const money=paise=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:0}).format(paise/100);
const labels={veg:'Vegetarian',nonveg:'No diet restriction',jain:'Jain',eggetarian:'Eggetarian',tree_nut:'Tree nuts'};
const label=x=>labels[x]??x[0].toUpperCase()+x.slice(1).replaceAll('_',' ');
const list=a=>a.map(label).join(', ');
const errors={
  ALREADY_SIGNED_IN:'An account is already open in this browser. Refresh to continue.',
  GROUP_UNAVAILABLE:'This group has expired, ended or is unavailable to this account.',
  CART_NOT_EMPTY:'Review or empty your cart before ordering again.',
  RESTAURANT_UNAVAILABLE:'This restaurant is unavailable for your current location.',
  INVALID_ACTION:'Please check the details and try again.',
  BAD_INVITE:'Paste the full invitation link from this Twiggy site.',
  NO_GROUP_MENU:'No dishes fit the whole group’s preferences at this restaurant. Try another restaurant.',
  GROUP_CONFLICT:'Check the group’s city, combined preferences, quantity and budget. The shared cart is unchanged.',
  CHAT_RATE_LIMIT:'Genie has reached its chat limit. Try again later or order from the menu.',
  INVALID_LOGIN:'Could not sign in. Check your details and try again.',
  ACCOUNT_UNAVAILABLE:'Could not create this account. Try signing in or use another email.',
  LOGIN_BUSY:'Sign-in is busy. Try again in a few seconds.',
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
let features={},incoming,nickname='',saved={addresses:[],favourites:[]};
let cartVersion=0,undoTimer,shoppingProfile;
let quantities={},cartRead=0,cartEdits=Promise.resolve(),currentMenu;
const sync='BroadcastChannel' in window?new BroadcastChannel('twiggy-cart'):null;
sync?.addEventListener('message',({data})=>{
  if(!profile) return;
  if(data==='signed-out'){reset();tab(true);return;}
  if(data==='changed') run(null,cart);
});
for(const [id,glyph] of Object.entries({location:'pin',account:'user',track:'receipt',groups:'group',menuIndex:'menu',editProfile:'edit'})){
  $(id).prepend(icon(glyph));
}
$('location').append(icon('down'));
$('location').onclick=()=>{preferences();$('editForm').elements.city.focus();};
$('jump').onclick=()=>{
  $('sidebar').scrollIntoView({block:'start'});
  $('cart').querySelector('button.primary,button')?.focus({preventScroll:true});
};
function captureInvite(){
  const hash=location.hash.match(/^#group\/([\w-]{43})$/);
  if(hash){incoming=hash[1];history.replaceState(null,'',location.pathname);}
}
captureInvite();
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
async function api(path,body,method='POST'){
  const response=await fetch('/api/browser/'+path,body===undefined?{}:{
    method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if(data.error==='SIGN_IN_REQUIRED') reset();
  if(data.error) throw Error(data.error);
  return data;
}
const tool=(name,args={})=>api('tools/'+name,args);
function ok(data){if(data.status!=='ok') throw Error(data.status);return data;}
function modal(title,...nodes){
  if($('dialogTitle').textContent!==title) $('modal').scrollTop=0;
  $('dialogTitle').textContent=title;
  $('body').replaceChildren(...nodes);
  $('dialogError').hidden=true;
  $('modal').classList.toggle('groupPage',title==='Group order');
  if(!$('modal').open) $('modal').showModal();
}
function clearReview(){
  activePreview=undefined;
  if(location.hash.startsWith('#review/')) history.replaceState(null,'','/');
}
$('close').onclick=()=>$('modal').close();
$('modal').onclose=()=>{if($('modal').open) return;clearTimeout(timer);clearReview();$('body').replaceChildren();};
const speech=voiceControls({$});
const turns=turnHistory({$,el});
const groups=groupControls({$,api,el,row,modal,button,run,money,restaurants:()=>restaurants,currentMenu:()=>currentMenu,
  preferences,displayName:(name,id)=>displayName(name,id),renderReceipt});
function clearChoices(){
  $('choices').replaceChildren();$('choices').hidden=true;
}
function reset(){
  turns.clear();
  hideUndo();shoppingProfile=undefined;$('limits').hidden=true;nickname='';saved={addresses:[],favourites:[]};cartVersion=0;signupStep(false);
  speech.reset();groups.stop();clearChoices();features={};
  clearTimeout(timer);profile=address=latest=undefined;
  for(const id of ['join','login','oldLogin']) $(id).reset();
  $('legacy').open=false;
  if($('modal').open) $('modal').close();
  $('location').hidden=true;$('demoLabel').hidden=false;
  $('menuIndex').hidden=true;quantities={};cartRead++;currentMenu=undefined;
  $('shop').classList.remove('menuOpen');
  $('shop').hidden=$('account').hidden=$('track').hidden=true;
  $('entry').hidden=false;window.scrollTo(0,0);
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
function signupStep(second){
  $('credentialsStep').hidden=second;$('preferencesStep').hidden=!second;
  if(!$('entry').hidden) $('join').scrollIntoView({block:'nearest'});
}
$('stepBack').onclick=()=>{signupStep(false);$('join').elements.display_name.focus();};
function budgetField(input){
  // Use text input so a browser cannot silently discard the k in "2k".
  function validate(){
    const amount=parseRupees(input.value);
    const valid=amount!==undefined&&amount>=0.01&&amount<=100000;
    input.setCustomValidity(valid?'':'Enter ₹0.01 to ₹1,00,000. For ₹2,000, type 2000 or 2k.');
    if(valid) return amount;
  }
  input.oninput=validate;
  input.onchange=()=>{
    const amount=validate();
    if(amount!==undefined) input.value=String(amount);
  };
  return validate;
}
const signupBudget=budgetField($('join').elements.budget);
$('join').onsubmit=e=>{
  e.preventDefault();
  const first=!$('credentialsStep').hidden;
  const step=first?$('credentialsStep'):$('preferencesStep');
  const budget=first?undefined:signupBudget();
  for(const field of step.querySelectorAll('input,select')) if(!field.reportValidity()) return;
  if(first){signupStep(true);$('join').elements.address.focus({preventScroll:true});return;}
  run(step.querySelector('button.primary'),async()=>{
    const fields=new FormData($('join')),f=Object.fromEntries(fields);
    const profile={city:f.city,diet:f.diet,budget,allergens:fields.getAll('avoid'),
      ...(f.eta?{max_eta_minutes:Number(f.eta)}:{})};
    try{
      const data=await api('signup',{email:f.email,password:f.password,display_name:f.display_name,address:f.address,profile});
      await enter(data);
    }catch(e){
      if(['ACCOUNT_UNAVAILABLE','INVALID_PROFILE'].includes(e.message)) signupStep(false);
      throw e;
    }
  });
};
async function login(credentials){
  await api('login',credentials);
  await enter(await api('me'));
}
submit('login',login);
submit('oldLogin',f=>login({key:f.key.trim()}));
$('demoLogin').onclick=()=>run($('demoLogin'),async()=>enter(await api('demo',{})));
async function enter(me){
  turns.clear();
  for(const id of ['join','login','oldLogin']) $(id).reset();
  [features,saved]=await Promise.all([api('features'),api('saved')]);
  nickname=me.display_name||'';
  $('voicePanel').hidden=!features.voice;$('voicePanel').open=false;
  $('groups').hidden=!features.groups;
  $('voice').hidden=$('voiceStatus').hidden=!features.voice;
  const health=await (await fetch('/healthz')).json();
  $('mode').textContent=health.mode==='gemini'?'Gemini':'Local demo';
  profile=me.profile;shoppingProfile=profile;$('limits').hidden=true;address=me.address;latest=me.last_order_id;
  $('entry').hidden=true;$('shop').hidden=$('account').hidden=false;
  switchMode(true);personalise();hideUndo();
  $('track').hidden=!latest;$('city').textContent=profile.city;
  $('location').hidden=false;$('demoLabel').hidden=true;$('location').title='Edit delivery location';
  $('summary').replaceChildren(...[
    ['Deliver to',address||profile.city],
    ['Diet',label(profile.diet)],['Avoiding',list(profile.allergens)||'None'],['Budget',money(profile.budget*100)],
    ['Max ETA',profile.max_eta_minutes?profile.max_eta_minutes+' min':'Any']
  ].map(([key,value])=>row(key,value)));
  loading();
  await Promise.all([search(),cart()]);
  window.scrollTo(0,0);
  await route();
}
function loading(){
  $('results').setAttribute('aria-busy','true');
  $('results').replaceChildren(...Array.from({length:3},()=>el('div',undefined,'skeleton')));
}
function personalise(){
  const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Asia/Kolkata'}).format(new Date()));
  const period=hour<12?'morning':hour<17?'afternoon':'evening';
  const meal=hour<6?'a snack':hour<11?'breakfast':hour<16?'lunch':hour<18?'a snack':'dinner';
  const first=nickname.split(/\s+/)[0];
  $('greeting').textContent='Good '+period+(first?', '+first:'');
  $('mealHeading').replaceChildren('What’s for ',el('em',meal+'?'));
  $('dietSummary').textContent=[label(profile.diet),'Up to '+money(profile.budget*100),
    profile.allergens.length?'Avoiding '+list(profile.allergens):'',profile.max_eta_minutes?profile.max_eta_minutes+' min max':''].filter(Boolean).join(' · ');
  const account=$('account');account.querySelector('.initials')?.remove();
  account.querySelector('.icon').style.display=nickname?'none':'';
  if(nickname) account.prepend(el('span',initials(),'initials'));
  const prompt=(title,request)=>button(title,()=>{
    switchMode(true);
    const field=$('chat').elements.message;field.value=request;field.focus();
  },'example');
  const cap=Math.min(300,shoppingProfile.budget);
  const time=Math.min(shoppingProfile.max_eta_minutes??20,20);
  const dish=shoppingProfile.diet==='nonveg'?'biryani':shoppingProfile.diet==='jain'?'Jain dishes':'veg biryani';
  const examples=[prompt('Under '+money(cap*100),'Show '+dish+' under '+money(cap*100)),
    prompt('Within '+time+' min','Show '+dish+' within '+time+' minutes')];
  if(latest){
    const again=button('Order again',async()=>repeatOrder((await api('orders')).orders[0]));
    again.prepend(icon('repeat'));examples.push(again);
  }
  $('prompts').replaceChildren(...examples);
  $('prompts').classList.toggle('returning',Boolean(latest));
}
function initials(){
  const words=nickname.trim().split(/\s+/);
  return [...new Set([0,words.length-1])].map(i=>Array.from(words[i])[0]).join('').toLocaleUpperCase();
}
$('account').onclick=()=>{
  const output=el('div');
  const advanced=el('details'),controls=el('div');
  advanced.append(el('summary','Connect an MCP client'),controls);
  controls.append(el('p','An MCP token connects an external client to this cart for two hours. Issuing a new token replaces the previous one. Only this browser can approve your order.','note'),
    el('div',location.origin+'/mcp','key'),
    button('Issue MCP token',async()=>{const {token}=await api('agent',{action:'issue'});output.replaceChildren(el('div',token,'key'));}),
    output,button('Revoke MCP token',async()=>{await api('agent',{action:'revoke'});output.textContent='Token revoked.';}));
  const overview=el('section',undefined,'profileSummary');
  const avatar=el('span',undefined,'avatar');avatar.append(nickname?initials():icon('user'));
  const destination=el('div');
  destination.append(el('strong',nickname||profile.city),el('p',[address,nickname?profile.city:''].filter(Boolean).join(' · '),'address'));
  const facts=el('div',undefined,'facts');
  facts.append(el('span',label(profile.diet)),el('span',money(profile.budget*100)+' budget'));
  if(profile.max_eta_minutes) facts.append(el('span',profile.max_eta_minutes+' min max'));
  if(profile.allergens.length) facts.append(el('span','Avoiding '+list(profile.allergens)));
  overview.append(avatar,destination,facts);
  const actions=el('div',undefined,'profileLinks');
  function entry(glyph,title,action){
    const item=button(title,action,'actionLink');
    item.prepend(icon(glyph));item.append(icon('next'));return item;
  }
  actions.append(entry('edit','Edit preferences',()=>preferences()),entry('pin','Saved addresses',addressBook),
    entry('heart','Favourites',favourites),entry('receipt','Order history',()=>orderHistory()));
  if(features.groups) actions.append(entry('group','Group orders',groups.hub));
  advanced.className='advanced';
  modal('Account',overview,actions,advanced,
    button('Sign out',async()=>{
      await api('logout',{});sync?.postMessage('signed-out');reset();tab(true);
    },'signOut'));
};
$('editProfile').onclick=()=>preferences();
function preferences(placeToUse){
  const form=el('form');form.id='editForm';
  const field=$('join').elements.address.closest('label').cloneNode(true);
  const choices=$('join').querySelector('.split:not(.credentials)').cloneNode(true);
  const allergens=$('join').querySelector('fieldset').cloneNode(true);
  allergens.querySelector('#allergens').removeAttribute('id');
  const save=el('button','Save preferences','primary');save.type='submit';
  const delivery=el('section',undefined,'editorBlock'),food=el('section',undefined,'editorBlock');
  const heading=el('h3','Delivery'),foodHeading=el('h3','Food preferences');
  heading.prepend(icon('pin'));foodHeading.prepend(icon('leaf'));
  const place=el('div',undefined,'locationFields');
  place.append(choices.querySelector('[name=city]').closest('label'),field);
  delivery.append(heading,place);
  choices.classList.add('foodFields');
  food.append(foodHeading,choices,allergens);
  const name=$('join').elements.display_name.closest('label').cloneNode(true);
  name.querySelector('input').value=nickname;
  form.append(name,delivery,food,el('p','Changes reset chat and open receipts. Existing cart limits stay until you empty it.','note'),save);
  for(const [key,val] of Object.entries({address:placeToUse?.address??address??'',city:placeToUse?.city??profile.city,diet:profile.diet,budget:profile.budget,eta:profile.max_eta_minutes??''})){
    form.elements[key].value=val;
  }
  for(const box of form.querySelectorAll('[name=avoid]')) box.checked=profile.allergens.includes(box.value);
  const editBudget=budgetField(form.elements.budget);
  form.onsubmit=e=>{
    e.preventDefault();
    const budget=editBudget();
    if(!form.reportValidity()) return;
    run(save,async()=>{
      const data=new FormData(form),f=Object.fromEntries(data);
      await api('profile',{address:f.address,display_name:f.display_name,profile:{city:f.city,diet:f.diet,budget,
        allergens:data.getAll('avoid'),...(f.eta?{max_eta_minutes:Number(f.eta)}:{})}},'PATCH');
      $('modal').close();restaurants=[];$('search').reset();$('chat').reset();clearChoices();speech.reset();switchMode(false);
      await enter(await api('me'));
    });
  };
  modal('Edit preferences',form);
}
function syncHearts(){
  for(const b of document.querySelectorAll('.favourite')){
    const on=saved.favourites.some(r=>r.id===b.dataset.restaurant);
    b.setAttribute('aria-pressed',String(on));
    b.title=on?'Remove from favourites':'Save to favourites';
  }
}
function heart(r){
  const b=button('',async()=>{
    saved=await api('saved',{action:'favourite',restaurant_id:r.id,enabled:b.getAttribute('aria-pressed')!=='true'});
    syncHearts();
    if($('dialogTitle').textContent==='Favourites'&&$('modal').open) await favourites();
  },'favourite');
  b.dataset.restaurant=r.id;
  b.setAttribute('aria-label','Favourite '+displayName(r.name,r.id)+' · '+r.cuisine);
  b.append(icon('heart'));
  return b;
}
async function favourites(){
  saved=await api('saved');
  const entries=saved.favourites.map(f=>{
    const match=restaurants.find(r=>r.id===f.id);
    const title=el('div',displayName(f.name,f.id));
    title.append(el('p',f.city+' · '+f.cuisine,'note'));
    const block=el('section',undefined,'savedRow');
    block.append(row(title,heart(f)));
    if(match) block.append(button('View menu',async()=>{
      $('modal').close();await openRestaurant(match);
    },'textAction'));
    else block.append(el('p','Unavailable for your current city or preferences.','note'));
    return block;
  });
  modal('Favourites',...(entries.length?entries:[el('p','Tap the heart on a restaurant to save it here.','note')]));
  syncHearts();
}
async function addressBook(){
  saved=await api('saved');
  const entries=saved.addresses.map(a=>{
    const info=el('div');info.append(el('strong',a.label),el('p',a.address+' · '+a.city,'note'));
    const remove=button('Remove',async()=>{
      if(!confirm('Remove this saved address?')) return;
      await api('saved',{action:'remove',id:a.id});await addressBook();
    },'textAction');
    const block=el('section',undefined,'savedRow');
    block.append(info,row(button('Use address',()=>preferences(a)),remove));
    return block;
  });
  const form=el('form');form.className='addressForm';
  const title=el('label','Save as'),field=el('input');
  field.name='label';field.required=true;field.maxLength=28;field.placeholder='Home or work';title.append(field);
  const city=$('join').elements.city.closest('label').cloneNode(true);
  const street=$('join').elements.address.closest('label').cloneNode(true);
  const save=el('button','Save address','primary');save.type='submit';
  form.append(el('h3','Save a place'),title,city,street,save);
  form.elements.city.value=profile.city;form.elements.address.value=address||'';
  form.onsubmit=e=>{
    e.preventDefault();
    run(save,async()=>{
      await api('saved',{action:'save',...Object.fromEntries(new FormData(form))});
      await addressBook();
    });
  };
  modal('Saved addresses',...entries,form);
}
function repeatOrder(order){
  if(!order) throw Error('NOT_FOUND');
  const q=order.quote;
  const add=button('Add to cart',async()=>{
    await change({action:'repeat',order_id:order.order_id},'Added your previous order');
    $('modal').close();
    $('sidebar').scrollIntoView({block:'start'});
  },'primary');
  modal('Order again',el('h3',displayName(q.restaurant_name,q.restaurant_id)),
    ...q.lines.map(l=>el('p',l.quantity+' × '+l.name)),
    el('p','We’ll check today’s prices and your preferences. Review the new total in your cart before confirming.','note'),add);
}
async function orderHistory(cursor){
  const {orders,next}=await api('orders'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
  const items=orders.map(o=>{
    const detail=el('div',displayName(o.quote.restaurant_name,o.quote.restaurant_id)+' · '+money(o.quote.total_paise));
    detail.append(el('p',o.quote.lines.map(l=>l.quantity+' × '+l.name).join(', '),'note'),
      el('small',new Date(o.created_at).toLocaleString('en-IN')+' · '+label(o.state.toLowerCase())));
    const choices=el('div',undefined,'historyButtons');
    choices.append(button('View',()=>track(o.order_id)),button('Order again',()=>repeatOrder(o),'dark'));
    const card=el('section',undefined,'savedRow');card.append(detail,choices);return card;
  });
  if(next) items.push(button('Older orders',()=>orderHistory(next)));
  modal('Order history',...(items.length?items:[el('p','Your orders will appear here.')]));
}
$('picks').onclick=()=>run($('picks'),async()=>{
  const {period,picks,temperature}=await api('suggestions');
  const items=picks.map(p=>{
    const detail=el('div',p.dish.name);
    detail.append(el('p',displayName(p.restaurant,p.restaurant_id)+' · '+p.reason,'note'),
      el('small',money(p.dish.price_paise)+' · '+p.dish.eta_minutes+' min · Listed allergens · '+(list(p.dish.allergens)||'None')));
    return row(detail,quantityFor(p.dish));
  });
  if(!items.length) items.push(el('p','No picks fit your remaining budget and preferences.'));
  if(temperature!=null){
    const credit=el('a',profile.city+' · '+temperature+' °C · Weather by Open-Meteo','note');
    credit.href='https://open-meteo.com/';credit.target='_blank';credit.rel='noopener noreferrer';items.push(credit);
  }
  modal(period+' picks',...items);
});
function row(left,right){
  const r=el('div',undefined,'row');
  r.append(typeof left==='string'?el('span',left):left,typeof right==='string'?el('span',right):right);return r;
}
const cuisineTiles=['Biryani','South Indian','Healthy','Seafood','Chinese','Street Food','North Indian','Desserts'];
// Cycle the five illustrations per cuisine in the initial ETA order, even after filtering.
function photoClass(r){
  const index=restaurants.filter(other=>other.cuisine===r.cuisine).findIndex(other=>other.id===r.id);
  const variant=[' more fresh',' more',' more fresh last','',' more last'][Math.max(0,index)%5];
  return 'photo c'+Math.max(0,cuisineTiles.indexOf(r.cuisine))+variant;
}
const displayName=(name,id)=>id&&name?.endsWith(' '+Number(id.slice(1)))?name.replace(/ \d+$/,''):name;
function rating(value){
  const badge=el('span','★ '+value.toFixed(1),'rating '+(value>=4?'great':value>=3.5?'good':'fair'));
  badge.setAttribute('aria-label',value.toFixed(1)+' out of 5');
  return badge;
}
function quantityFor(dish){
  const box=el('div',undefined,'qtySlot');
  box.refresh=()=>{
    const before=box.contains(document.activeElement)?document.activeElement.textContent:null;
    const count=quantities[dish.id]??0;
    if(box.firstChild&&box.count===count) return;
    box.count=count;
    box.replaceChildren(counter(button,dish.name,count,change=>adjust(dish.id,change)));
    if(before){
      const choices=Array.from(box.querySelectorAll('button:enabled'));
      (choices.find(b=>b.textContent===before)??choices.at(-1))?.focus({preventScroll:true});
    }
  };
  box.refresh();
  return box;
}
const {familyCard,menuList}=menuControls({$,button,el,row,money,list,label,rating,quantityFor,modal,displayName,icon,
  quantities:()=>quantities});
async function openRestaurant(r){
  const n=++searchNumber;
  const data=ok(await tool('get_menu',{restaurant_id:r.id}));
  if(n!==searchNumber) return;
  const matches=new Set(r.dishes.map(d=>d.id));
  data.dishes.sort((a,b)=>Number(matches.has(b.id))-Number(matches.has(a.id))||
    a.prep_minutes-b.prep_minutes||a.price_paise-b.price_paise||a.id.localeCompare(b.id));
  if(r.travel_minutes) for(const d of data.dishes) d.eta_minutes=d.prep_minutes+r.travel_minutes;
  if(!currentMenu) history.pushState({menu:true,scroll:window.scrollY},'',location.pathname+location.search);
  showMenu(data);
}
function restaurant(r,full=false){
  const box=el('article',undefined,'card'+(full?' full':''));
  const photo=el('div',undefined,photoClass(r));
  photo.setAttribute('aria-hidden','true');
  const cover=el('div',undefined,'cover');
  cover.title=r.cuisine+' · Illustrative photo';
  cover.append(photo,heart(r));
  const details=el('div',undefined,'details');
  const title=el('div',undefined,'restaurantTitle');
  title.append(el('h3',displayName(r.name,r.id)),rating(r.rating));
  const meta=el('div',undefined,'meta');
  const eta=r.dishes[0]?.eta_minutes;
  if(!full && eta) cover.append(el('span',eta+' min','eta'));
  meta.append(el('span',r.cuisine));
  if(!full&&r.starting_price_paise) meta.append(el('span','From '+money(r.starting_price_paise),'starting'));
  details.append(title,meta);
  if(full){
    const count=el('span');
    meta.append(count);
    const summary=el('div',undefined,'menuHead'),name=el('div');
    name.append(title,meta);
    summary.append(name,cover);
    details.replaceChildren(summary,...menuList(r,count));
    box.append(details);
    return box;
  }else{
    const mains=[...new Set(r.dishes.map(d=>dishFamily(d.name)))].slice(0,2);
    details.append(el('div',mains.join(' · '),'specialties'));
    const open=button('',async()=>{
      box.setAttribute('aria-busy','true');
      try{await openRestaurant(r);}finally{box.removeAttribute('aria-busy');}
    },'openMenu');
    open.setAttribute('aria-label','Open '+displayName(r.name,r.id)+' · '+r.cuisine+' menu');
    if(dishView){
      const link=button(displayName(r.name,r.id)+' →',()=>open.click());
      title.replaceChildren(link,rating(r.rating));
      const selections=new Map();
      details.replaceChildren(title,meta,...Array.from(families(r.dishes),([name,dishes])=>familyCard(name,dishes,selections)));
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
  $('chatOptions').hidden=!chat;$('prompts').hidden=!chat;
  if(!chat) $('voicePanel').open=false;
  $('conversation').hidden=!chat;
  if(!chat){speech.stop();clearChoices();}
}
$('findTab').onclick=()=>run($('findTab'),async()=>{
  const field=$('search').elements.cuisine;
  if(currentMenu||fromChat) await search(field.value);
  switchMode(false);field.focus();
});
$('askTab').onclick=()=>{switchMode(true);$('chat').elements.message.focus();};
function browseMode(full){
  $('shop').classList.toggle('menuOpen',full);
  $('shop').classList.toggle('chatMenu',full&&!$('chat').hidden&&fromChat);
  $('browseTitle').parentElement.hidden=full;
  if(!full){
    currentMenu=undefined;
    $('menuIndex').hidden=true;
    $('menuIndex').onclick=null;
  }
  $('browseTitle').textContent=full?'Menu':fromChat?'Genie picks':query?'Search results':'Restaurants';
  $('sort').hidden=full;$('filters').hidden=full||fromChat;$('matches').hidden=full;
  $('viewTabs').hidden=full||fromChat||!query;
  $('results').classList.toggle('single',full);
  $('results').classList.toggle('dishResults',!full&&dishView);
}
function restore(){
  showDishes(false);renderResults();
  window.scrollTo(0,returnScroll);
}
window.addEventListener('popstate',()=>{
  if(profile&&!location.hash&&$('results').classList.contains('single')&&!history.state?.menu) restore();
});
function back(){
  const b=button('Back to restaurants',async()=>{
    if(history.state?.menu&&$('results').classList.contains('single')) {history.back();return;}
    if(fromChat){$('search').reset();await search();}else {showDishes(false);renderResults();}
    $('browseTitle').scrollIntoView({block:'start'});
  },'back');
  b.prepend(icon('back'));return b;
}
function showMenu(data){
  searchNumber++;clearTimeout(debounce);
  if(!data.restaurant?.is_open) throw Error('RESTAURANT_UNAVAILABLE');
  returnScroll=window.scrollY;
  browseMode(true);
  currentMenu=data.restaurant;
  const nav=el('div',undefined,'menuNav');
  nav.append(back());
  if(features.groups){
    const start=button('Start group order',()=>groups.create(data.restaurant.id),'groupStart');
    start.prepend(icon('group'));nav.append(start);
  }
  $('results').replaceChildren(nav,restaurant({...data.restaurant,dishes:data.dishes},true));
  syncHearts();
  nav.querySelector('.back').focus({preventScroll:true});
  if(!$('search').hidden){document.querySelector('main').scrollTop=0;window.scrollTo(0,0);}
  else nav.scrollIntoView({block:'start'});
}
function renderResults(){
  browseMode(false);$('results').removeAttribute('aria-busy');
  const results=(dishView?dishMatches:currentResults).filter(r=>fromChat||((!chosen||r.cuisine===chosen)&&(!rated||r.rating>=4)));
  const cheapest=r=>r.starting_price_paise??Math.min(...r.dishes.map(d=>d.price_paise));
  if($('sort').value==='rated') results.sort((a,b)=>b.rating-a.rating);
  if($('sort').value==='low') results.sort((a,b)=>cheapest(a)-cheapest(b));
  $('matches').textContent=String(dishView?results.reduce((sum,r)=>sum+r.dishes.length,0):results.length);
  $('results').replaceChildren(...(fromChat?[back()]:[]),...results.map(r=>restaurant(r)));
  syncHearts();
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
$('forget').onclick=()=>run($('forget'),async()=>{
  await api('forget',{});speech.reset();clearChoices();$('chat').reset();$('search').reset();restaurants=[];
  turns.clear();
  $('trace').textContent='Chat cleared. Your cart is unchanged.';
  await Promise.all([search(),cart()]);
});
function displayChoices(items,action){
  const box=$('choices');
  const choice=(d,i)=>button((i+1)+'. '+d.name,()=>{
    const field=$('chat').elements.message;
    field.value=action+' '+(i+1);field.focus();
  });
  box.replaceChildren(...items.slice(0,5).map(choice));
  if(items.length>5){
    const more=button('More choices',()=>{
      more.remove();
      for(const [i,d] of items.entries()) if(i>=5) box.append(choice(d,i));
    });
    box.append(more);
  }
  box.hidden=!items.length;
}
const progressText={
  search_restaurants:'Finding matching dishes',get_menu:'Opening the menu',
  add_items:'Adding dishes together',
  add_to_cart:'Adding to your cart',set_cart_item:'Updating your cart',
  view_cart:'Checking your cart',preview_order:'Checking your total',track_order:'Checking your order'
};
submit('chat',async f=>{
  clearTimeout(debounce);searchNumber++;
  speech.stop();
  const revision=turns.revision();
  const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(f)});
  if(revision!==turns.revision()){await res.body?.cancel();return;}
  if(res.status===401){reset();throw Error('SIGN_IN_REQUIRED');}
  if(res.status===429) throw Error('CHAT_RATE_LIMIT');
  if(!res.ok) throw Error('CHAT_FAILED');
  turns.begin();
  let buffer='',preview,quote,options,menus,reply,alternatives;$('trace').textContent='Checking your request…';
  try{
  for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
    if(revision!==turns.revision()) return;
    const events=(buffer+chunk).split('\n\n');buffer=events.pop();
    for(const event of events){
      const data=JSON.parse(event.split('\n').find(x=>x.startsWith('data: ')).slice(6));
      turns.observe(data,f.message);
      if(data.type==='tool_start'){
        $('trace').textContent=(progressText[data.tool]||'Checking your request')+'…';
      }
      if(data.type==='tool_result'&&data.tool==='search_restaurants'){
        searchNumber++;
        currentResults=data.result.restaurants;fromChat=true;
        options=currentResults.flatMap(r=>r.dishes.map(d=>({name:displayName(r.name,r.id)+' · '+d.name+' · '+money(d.price_paise)})));
        menus=currentResults.map(r=>({name:displayName(r.name,r.id)+' · '+r.cuisine}));showDishes(false);renderResults();
      }
      if(data.type==='tool_result'&&data.tool==='preview_order'&&data.result.status==='ok'){preview=data.result.preview_id;quote=data.result.quote;}
      if(data.type==='tool_result'&&data.result.restaurant?.is_open){showMenu(data.result);options=data.result.dishes.map(d=>({name:d.name+' · '+money(d.price_paise)}));}
      if(data.type==='text_delta'){
        $('trace').textContent=reply=data.text;
        alternatives=data.options;
      }
      if(data.type==='turn_error'){
        $('trace').textContent='Genie is unavailable. You can still order from the menu.'+(data.retry_after?' Try chat again in '+data.retry_after+' seconds.':'');
        return;
      }
      if(data.type==='turn_end'){
        $('chat').reset();
        if(alternatives?.length){
          const box=$('choices');
          box.replaceChildren(...alternatives.map(option=>button(option.label,()=>{
            const form=$('chat');
            form.elements.message.value=option.request;
            clearChoices();form.requestSubmit();
          })));
          box.hidden=false;
        }else if(data.outcome==='results'&&options) displayChoices(options,'add');
        else if(data.outcome==='clarify'&&menus&&reply?.includes('location')) displayChoices(menus,'open');
        else if(data.outcome!=='clarify') clearChoices();
        if(features.voice){
          const spoken=data.outcome==='results'&&options?.length?
            reply+' '+options.slice(0,3).map((o,i)=>(i+1)+'. '+o.name.replace('₹','rupees ')).join('. '):reply;
          speech.respond(spoken,quote);
        }
        if(preview) await openReceipt(preview);
      }
    }
  }
  }finally{
    if(revision===turns.revision()){
      turns.finish();
      if(profile) await cart();
      sync?.postMessage('changed');
    }
  }
});
function adjust(id,delta){
  // Queue rapid taps. Always read the count from the latest successful server response.
  const owner=profile;
  const apply=async()=>{
    if(profile!==owner) return;
    const count=quantities[id]??0;
    if(delta<0&&count===0) return;
    return change({action:'set',dish_id:id,quantity:count+delta},delta>0?'Added to cart':count===1?'Removed from cart':'Quantity updated');
  };
  cartEdits=cartEdits.then(apply,apply);
  return cartEdits;
}
function hideUndo(){
  clearTimeout(undoTimer);$('undo').hidden=true;$('undo').replaceChildren();
}
async function change(request,message){
  clearChoices();hideUndo();
  const result=await api('cart/change',{...request,version:cartVersion});
  await cart();ok(result);sync?.postMessage('changed');
  if(message&&cartVersion===result.cart_version){
    const undo=button('Undo',async()=>{
      if(cartVersion!==result.cart_version) throw Error('CART_CONFLICT');
      await change({action:'undo'});
    });
    const toast=$('undo');
    const status=el('span',message);status.setAttribute('role','status');
    toast.replaceChildren(status,undo);toast.hidden=false;
    undoTimer=setTimeout(hideUndo,6500);
  }
}
function updateLimits(p,hasCart){
  if(!p) return;
  const extra=[];
  if(p.budget<profile.budget) extra.push('Up to '+money(p.budget*100));
  if(p.diet!==profile.diet) extra.push(label(p.diet));
  if(p.max_eta_minutes&&p.max_eta_minutes!==profile.max_eta_minutes) extra.push(p.max_eta_minutes+' min max');
  const excluded=p.allergens.filter(a=>!profile.allergens.includes(a));
  if(excluded.length) extra.push('Avoiding '+list(excluded));
  const box=$('limits');
  box.hidden=!extra.length;
  box.replaceChildren(el('strong','Genie filters'),el('span',extra.join(' · ')));
  if(hasCart) box.append(el('small','Your receipt keeps the limits accepted with your items.'));
  box.append(button(hasCart?'Clear search':'Clear filters',()=>$('forget').click(),'textAction'));
  if(JSON.stringify(shoppingProfile)!==JSON.stringify(p)){
    shoppingProfile=p;personalise();
    return true;
  }
}
async function cart(){
  const read=++cartRead;
  const data=await tool('view_cart'),box=$('cart');
  if(read!==cartRead||!profile) return;
  if(cartVersion!==data.cart_version) hideUndo();
  cartVersion=data.cart_version;quantities=data.items??{};
  document.querySelectorAll('.qtySlot,.variantCount').forEach(n=>n.refresh());
  box.replaceChildren();
  const count=Object.values(data.items??{}).reduce((n,k)=>n+k,0);
  const limitsChanged=updateLimits(data.shopping_profile,count>0);
  if(limitsChanged){
    const base=await tool('search_restaurants',{limit:20});
    if(read!==cartRead||!profile) return;
    restaurants=base.restaurants;
    if(!fromChat&&!currentMenu) await search($('search').elements.cuisine.value);
    if(read!==cartRead||!profile) return;
  }
  $('count').textContent=count+(count===1?' item':' items');
  $('jump').hidden=!count;
  $('jump').replaceChildren(icon('bag'),el('span','View cart · '+$('count').textContent));
  if(data.quote) $('jump').append(el('strong',money(data.quote.total_paise)));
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
      box.append(button('Remove '+name,()=>change({action:'set',dish_id:id,quantity:0},'Removed from cart')));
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
    const controls=counter(button,line.name,line.quantity,delta=>adjust(line.dish_id,delta));
    const desc=el('div',line.name);desc.append(el('div',money(line.quantity*line.unit_price_paise),'note'));
    box.append(row(desc,controls));
  }
  box.append(row('Total',money(q.total_paise)),button('Review order',async()=>{
    const result=ok(await tool('preview_order'));await openReceipt(result.preview_id);
  },'primary'),el('p','Simulated checkout · No payment','note'));
}
function renderReceipt(id,q,second=false,groupId){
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
    const result=await api(groupId?'groups/'+groupId+'/confirm':'confirm',{preview_id:id,confirm_high_value:second});
    if(result.status==='HIGH_VALUE_CONFIRMATION_REQUIRED'){renderReceipt(id,result.quote,true,groupId);return;}
    if(result.status==='STALE_PREVIEW'){
      clearReview();
      if(groupId){
        modal('Review needed',el('p','The shared cart changed. Check the latest items before confirming.'),
          button('Return to group',()=>groups.open(groupId),'primary'));return;
      }
      modal('Review needed',el('p',errors.STALE_PREVIEW),button('Return to cart',()=>{$('modal').close();return cart();},'primary'));return;
    }
    latest=ok(result).order_id;personalise();hideUndo();sync?.postMessage('changed');clearReview();$('track').hidden=false;await Promise.all([cart(),track()]);
  },'primary');
  const acknowledgement=el('label',undefined,'ack');
  if(second){
    const check=el('input');check.type='checkbox';confirm.disabled=true;
    check.onchange=()=>{confirm.disabled=!check.checked;};
    acknowledgement.append(check,'I confirm the '+money(q.total_paise)+' total above ₹2,000.');
  }
  modal(second?'Confirm high-value order':groupId?'Group receipt':'Review your order',el('h3',displayName(q.restaurant_name,q.restaurant_id)),items,checks,
    el('p','Based on menu listings. Cross-contact is unknown. Travel uses the city centre.','note'),
    second?acknowledgement:el('p','Demo checkout · No payment will be taken.','note'),confirm);
}
async function route(){
  captureInvite();
  if(incoming&&profile){
    const secret=incoming;incoming=undefined;
    if(!features.groups) throw Error('GROUP_UNAVAILABLE');
    groups.offer(secret);return;
  }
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
async function track(id=latest){
  clearTimeout(timer);
  const orderId=id;
  const {order}=ok(await tool('track_order',{order_id:orderId}));
  if(!profile) return;
  const status=el('section',undefined,'orderState');
  const stamp=el('span',undefined,'avatar');stamp.append(icon(order.state==='DELIVERED'?'check':'bag'));
  const detail=el('div');
  detail.append(el('strong',label(order.state.toLowerCase())),el('p',new Date(order.created_at).toLocaleString('en-IN',{
    day:'numeric',month:'short',hour:'numeric',minute:'2-digit'
  }),'note'));
  status.append(stamp,detail);
  const items=el('section',undefined,'orderLines');
  items.append(el('h3',displayName(order.quote.restaurant_name,order.quote.restaurant_id)));
  for(const l of order.quote.lines) items.append(row(l.quantity+' × '+l.name,money(l.quantity*l.unit_price_paise)));
  items.append(row(el('strong','Total'),el('strong',money(order.quote.total_paise))));
  const nodes=[status];
  if(order.state!=='CANCELLED'){
    const stages=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
    const steps=el('ol',undefined,'timeline');
    steps.setAttribute('aria-label','Order progress');
    for(const [i,state] of stages.entries()){
      const step=el('li',label(state.toLowerCase()),i<=stages.indexOf(order.state)?'done':'');
      if(state===order.state) step.setAttribute('aria-current','step');
      steps.append(step);
    }
    nodes.push(steps);
  }
  nodes.push(items);
  if(order.can_cancel) nodes.push(button('Cancel order',async()=>{
    if(!window.confirm('Cancel this order?')) return;
    const result=await tool('cancel_order',{order_id:orderId});await track(id);ok(result);
  }));
  if(['CANCELLED','DELIVERED'].includes(order.state)) nodes.push(button('Order again',()=>repeatOrder(order),'primary'));
  modal('Your order',...nodes);
  if(!['DELIVERED','CANCELLED'].includes(order.state)) timer=setTimeout(()=>{if($('modal').open) run(null,()=>track(id));},4000);
}
new IntersectionObserver(([entry])=>{
  $('jump').classList.toggle('visible',!entry.isIntersecting);
},{rootMargin:'0px 0px -160px 0px'}).observe($('sidebar'));
$('track').onclick=()=>run($('track'),track);
run(null,async()=>{try{await enter(await api('me'));}catch(e){if(e.message!=='SIGN_IN_REQUIRED') throw e;tab(!!location.hash||!!incoming);}});
