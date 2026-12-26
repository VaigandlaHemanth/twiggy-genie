import type {Db} from './db.js';
import type {Actor} from './auth.js';
import {tighten,dishMatches,matchesOrderName,nearMisses,eligible,travelMinutes,type Dish,type Restaurant,type searchOutput} from './catalogue.js';
import {commerceTools,menuTool} from './tools.js';
import type {Context} from './conversation.js';
import {applyLines,tightenCart,type quoteSchema} from './commerce.js';
import {explicitRules,planSchema,resolveMealRequest,type Planner} from './planner.js';
import type {z} from 'zod';

type Outcome='clarify'|'refusal'|'proposal'|'results'|'cart'|'tracking';
function* finish(outcome:Outcome,text:string){
  yield {type:'text_delta',text};
  yield {type:'turn_end',outcome};
}
async function* call(db:Db,actor:Actor,name:string,args:Record<string,unknown>){
  const tool=commerceTools.find(x=>x.name===name);
  if(!tool||['place_order','cancel_order'].includes(name)) throw Error('TOOL_FORBIDDEN');
  const input=tool.inputSchema.parse(args);
  yield {type:'tool_start',tool:name,args:input};
  const result:Record<string,unknown>=tool.outputSchema.parse(await tool.run(db,actor,input));
  yield {type:'tool_result',tool:name,result};
  return result;
}
function failed(status:unknown){
  switch(status){
    case 'OVER_BUDGET':return 'That quantity exceeds your budget. Your cart is unchanged.';
    case 'DIFFERENT_RESTAURANT':return 'Your cart belongs to another restaurant. Remove those items first to switch.';
    case 'DISH_NOT_ALLOWED':return 'This dish does not fit your profile or price limit. Choose another dish.';
    case 'EMPTY_CART':return 'Your cart is empty. Choose a dish first.';
    case 'ETA_EXCEEDED':return 'That would exceed your delivery time limit.';
    case 'CART_CONFLICT':return 'The cart changed. Check the current items before trying again.';
    case 'QUANTITY_LIMIT':return 'The limit is ten portions of each dish.';
    default:return 'I could not complete that action. Check the cart before trying again.';
  }
}

export async function* genieTurn(db:Db,actor:Actor,ctx:Context,planner:Planner,signal:AbortSignal){
  const {message,state}=ctx;
  yield {type:'turn_start',mode:planner.mode,local:!!ctx.local||!!ctx.problem,sensitive:ctx.sensitive};
  if(ctx.sensitive) return yield* finish('refusal','Keep sign-in keys and access tokens out of chat.');
  if(ctx.problem) return yield* finish('clarify',ctx.problem);
  if(ctx.followup==='compare'){
    const rows=await db.query<{d:Dish;r:Restaurant}>(`SELECT d.body AS d,r.body AS r FROM dishes d
      JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=ANY($1::text[]) AND r.city=$2`,
      [state.choices,actor.profile.city]);
    const options=rows.filter(({d,r})=>r.is_open&&eligible(d,state.profile))
      .map(({d,r})=>({name:d.name,option:state.choices.indexOf(d.id)+1,spice:d.spice_level,eta:d.prep_minutes+travelMinutes(r)}))
      .filter(o=>o.eta<=(state.profile.max_eta_minutes??Infinity));
    if(!options.length) return yield* finish('clarify','Please refresh the list to compare current options.');
    const mild=options.sort((a,b)=>a.spice-b.spice||a.eta-b.eta||a.option-b.option)[0];
    const fast=options.sort((a,b)=>a.eta-b.eta||a.spice-b.spice||a.option-b.option)[0];
    const describe=(o:typeof fast)=>'option '+o.option+', '+o.name+' (spice '+o.spice+'/5, '+o.eta+' min)';
    return yield* finish('results',mild===fast?'Mildest and fastest is '+describe(mild)+'.':
      'Mildest is '+describe(mild)+'. Fastest is '+describe(fast)+'.');
  }
  const plan=resolveMealRequest(message,planSchema.parse(ctx.local??await planner.plan(message,signal,undefined,ctx.planning)));
  signal.throwIfAborted();
  const literal=explicitRules(message);
  if(literal.max_eta_minutes!==undefined&&(literal.max_eta_minutes<1||literal.max_eta_minutes>240)){
    return yield* finish('clarify','What delivery limit between 1 and 240 minutes should I use?');
  }
  const count=message.match(/^\s*(?:please\s+)?(?:order|add|get me|bring me)\s+(\d+)\s+[a-z]/i);
  const forTwo=(plan.action==='search'||plan.action==='propose')&&
    /\bfor (?:two|2)(?: (?:people|persons?|of us))?[.! ]*$/i.test(message);
  const quantity=count?Number(count[1]):forTwo?2:plan.quantity??1;
  if(count && (quantity<1 || quantity>10)) return yield* finish('clarify','How many portions would you like, from 1 to 10?');

  // Search limits can be revised independently. A profile or committed cart
  // remains a hard ceiling. Preview and quantity edits use the actual cart.
  const browsing=plan.action==='search'||plan.action==='menu';
  const base={...(['preview','set'].includes(plan.action)?ctx.committed:state.profile)};
  if(browsing&&literal.budget!==undefined) base.budget=ctx.committed.budget;
  if(browsing&&literal.max_eta_minutes!==undefined) base.max_eta_minutes=ctx.committed.max_eta_minutes;
  if(literal.budget!==undefined&&/\d\s*(?:each|per (?:person|portion|item))\b/.test(message)){
    if(plan.items||quantity<2) return yield* finish('clarify','How many portions should I check against that price?');
    literal.budget=Math.round(literal.budget*100)*quantity/100;
    plan.budget=literal.budget;
  }
  const profile=tighten(tighten(base,plan),literal);
  if(browsing||plan.action==='add'||plan.action==='propose') state.profile=profile;
  const constrained={...actor,profile};
  const minSpice=literal.max_spice!==undefined?0:Math.max(plan.min_spice??0,literal.min_spice??0);
  const maxSpice=Math.min(plan.max_spice??5,literal.max_spice??5);
  if(/\b(?:show|browse|compare|find|list|do not|don't|never)\b|\?/.test(message)&&['set','add'].includes(plan.action)){
    return yield* finish('clarify','Which items would you like to browse? Your cart is unchanged.');
  }
  if(plan.items){
    if(plan.action!=='propose'||!/^\s*(?:please )?(?:order|add|get me|bring me)\b/.test(message)||
      plan.items.some(i=>!message.includes(i.dish.toLowerCase()))){
      return yield* finish('clarify','Which dishes would you like to add together?');
    }
    const lines=[];
    let restaurant=state.query?.restaurant_id;
    if(plan.restaurant_name){
      const matches=(yield* call(db,constrained,'search_restaurants',{restaurant_name:plan.restaurant_name,limit:20})) as z.infer<typeof searchOutput>;
      if(matches.restaurants.length!==1){
        state.restaurants=matches.restaurants.map(r=>r.id);state.selected=undefined;state.choices=[];
        return yield* finish('clarify','Which location should I use? Open a menu and try the items together.');
      }
      restaurant=matches.restaurants[0].id;
    }
    let menu;
    if(restaurant){
      const args={restaurant_id:restaurant};
      yield {type:'tool_start',tool:menuTool.name,args};
      menu=await menuTool.invoke(db,constrained,args);
      yield {type:'tool_result',tool:menuTool.name,result:menu};
      if(!menu.restaurant?.is_open) return yield* finish('refusal','This restaurant is unavailable.');
      state.choices=menu.dishes.map(d=>d.id);state.query={restaurant_id:restaurant};
      state.restaurants=undefined;state.selected=undefined;state.quantity=undefined;
    }
    for(const item of plan.items){
      const phrase=item.dish.toLowerCase();
      const matches=menu?menu.dishes.filter(d=>dishMatches(d.name,phrase)&&d.spice_level>=minSpice&&d.spice_level<=maxSpice):
        ((yield* call(db,constrained,'search_restaurants',{dish:item.dish,limit:20,min_spice:minSpice,max_spice:maxSpice})) as z.infer<typeof searchOutput>).restaurants.flatMap(r=>r.dishes);
      if(!matches.length) return yield* finish('refusal','One of the dishes is unavailable under your preferences. Your cart is unchanged.');
      const exact=matches.filter(d=>d.name.toLowerCase()===item.dish.toLowerCase());
      const options=exact.length?exact:matches;
      if(options.length!==1) return yield* finish('clarify','Which matching dish did you mean? Choose one restaurant and try again.');
      lines.push({dish_id:options[0].id,quantity:item.quantity});
    }
    signal.throwIfAborted();
    yield {type:'tool_start',tool:'add_items',args:{lines}};
    const result=await applyLines(db,constrained,lines,state.version);
    yield {type:'tool_result',tool:'add_items',result};
    if(result.status!=='ok'||result.cart_version===undefined) return yield* finish('refusal',failed(result.status));
    state.version=result.cart_version;state.selected=undefined;state.choices=[];state.restaurants=undefined;
    const preview=yield* call(db,actor,'preview_order',{});
    if(preview.status!=='ok') return yield* finish('refusal',failed(preview.status));
    return yield* finish('proposal','Review all items and the total before confirming.');
  }
  // An ambiguous group order can still be ruled out if no portion fits the per-person cap.
  // Never pick a substitute or change the cart on a clarification.
  const unclear=plan.action==='clarify'||(plan.action==='menu'&&!plan.restaurant_id)||
    (plan.action==='add'&&!ctx.reference&&(!plan.dish_id||!message.toUpperCase().includes(plan.dish_id)));
  if(count && quantity>1 && unclear){
    const fits=yield* call(db,constrained,'search_restaurants',{
      max_price_paise:Math.floor(Math.round(profile.budget*100)/quantity),limit:1
    });
    if(fits.status==='no_match') return yield* finish('refusal','No eligible meal fits that quantity and budget. Would fewer portions work?');
    return yield* finish('clarify','Which dish would you like for that many portions?');
  }
  if(plan.action==='menu'&&(plan.restaurant_name||plan.restaurant_id)){
    let id=plan.restaurant_id;
    if(!id||(!ctx.local&&!message.toUpperCase().includes(id))){
      if(!plan.restaurant_name) return yield* finish('clarify','Which restaurant menu would you like to see?');
      const matches=(yield* call(db,constrained,'search_restaurants',{
        restaurant_name:plan.restaurant_name,limit:20
      })) as z.infer<typeof searchOutput>;
      if(!matches.restaurants.length){
        const prefix=plan.restaurant_name.toLowerCase().trim()+' ';
        const rows=await db.query<{body:Restaurant}>('SELECT body FROM restaurants WHERE city=$1',[profile.city]);
        const nearby=rows.filter(({body:r})=>r.is_open&&r.name.toLowerCase().startsWith(prefix));
        if(nearby.length===1){
          const name=nearby[0].body.name.replace(/\s+\d+$/,'');
          return yield* finish('clarify','Did you mean '+name+'? Ask for the '+name+' menu.');
        }
        return yield* finish('refusal','I couldn’t find an open restaurant by that name with matching dishes in your city.');
      }
      state.restaurants=matches.restaurants.map(r=>r.id);state.choices=[];state.selected=undefined;
      if(matches.restaurants.length>1) return yield* finish('clarify','Which location would you like? Choose a menu below by cuisine, rating or delivery time.');
      id=matches.restaurants[0].id;
    }
    const args={restaurant_id:id};
    yield {type:'tool_start',tool:menuTool.name,args};
    const result=await menuTool.invoke(db,constrained,args);
    yield {type:'tool_result',tool:menuTool.name,result};
    state.choices=result.dishes.map(d=>d.id);state.query={restaurant_id:id};
    state.restaurants=undefined;state.selected=undefined;state.quantity=undefined;
    return yield* finish('results',result.restaurant?.is_open?result.dishes.length+' matching dishes.':'No available menu in your city for that restaurant.');
  }
  if(plan.action==='track'){
    const [last]=await db.query<{id:string}>('SELECT id FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1',[actor.id]);
    if(!last) return yield* finish('refusal','There are no orders on this account.');
    const result=yield* call(db,actor,'track_order',{order_id:last.id});
    return yield* finish('tracking','Latest order · '+String((result.order as {state:string}).state).replaceAll('_',' '));
  }
  if(plan.action==='cart'){
    const result=yield* call(db,actor,'view_cart',{});
    const quote=result.quote as z.infer<typeof quoteSchema>|undefined;
    if(ctx.followup==='balance'&&(quote||result.status==='EMPTY_CART')){
      const limit=quote?.receipt?.budget_paise??Math.round(profile.budget*100);
      const balance=limit-(quote?.total_paise??0);
      return yield* finish('cart','You have ₹'+balance/100+' left from ₹'+limit/100+'.');
    }
    if(ctx.followup==='cheaper'){
      if(quote?.lines.length!==1) return yield* finish('clarify','Which single dish would you like to replace?');
      const line=quote.lines[0],args={restaurant_id:quote.restaurant_id};
      yield {type:'tool_start',tool:menuTool.name,args};
      const menu=await menuTool.invoke(db,{...actor,profile:ctx.committed},args);
      yield {type:'tool_result',tool:menuTool.name,result:menu};
      const alternative=menu.dishes.filter(d=>d.price_paise<line.unit_price_paise)
        .sort((a,b)=>a.price_paise-b.price_paise||a.id.localeCompare(b.id))[0];
      if(!alternative) return yield* finish('cart','There is no cheaper eligible dish here. Your cart is unchanged.');
      const savings=(line.unit_price_paise-alternative.price_paise)*line.quantity;
      return yield* finish('cart',alternative.name+' costs ₹'+alternative.price_paise/100+' each. You could save ₹'+savings/100+
        '. Your cart is unchanged. Remove the current item and add this one from the menu to switch.');
    }
    return yield* finish('cart',result.status==='ok'?'Your cart is up to date.':failed(result.status));
  }
  if(plan.action==='clarify'||plan.action==='menu'||/^\s*(yes|confirm|ok|place (the )?order)[.! ]*$/i.test(message)){
    return yield* finish('clarify','Which dish or cuisine would you like? To confirm a cart, use Review order.');
  }
  let dishId=plan.dish_id;
  if(plan.action==='search'||plan.action==='propose'){
    if(quantity<1) return yield* finish('clarify','How many portions would you like?');
    if(plan.action==='propose'&&plan.restaurant_name){
      const listings=(yield* call(db,constrained,'search_restaurants',{restaurant_name:plan.restaurant_name,limit:20})) as z.infer<typeof searchOutput>;
      if(listings.restaurants.length>1){
        state.restaurants=listings.restaurants.map(r=>r.id);state.choices=[];state.selected=undefined;
        return yield* finish('clarify','Which location should I use? Choose the restaurant first.');
      }
      if(!listings.restaurants.length) return yield* finish('refusal','That restaurant is unavailable with these preferences.');
    }
    const args={dish:plan.dish,cuisine:plan.cuisine,restaurant_name:plan.restaurant_name,
      max_price_paise:Math.floor(Math.round(profile.budget*100)/quantity),
      max_eta_minutes:profile.max_eta_minutes,min_spice:minSpice,max_spice:maxSpice,limit:10};
    const result=(yield* call(db,constrained,'search_restaurants',args)) as z.infer<typeof searchOutput>;
    state.choices=result.restaurants.flatMap(r=>r.dishes.map(d=>d.id));
    state.restaurants=undefined;state.selected=undefined;state.quantity=undefined;
    state.query={dish:plan.dish,cuisine:plan.cuisine,restaurant_name:plan.restaurant_name,min_spice:minSpice,max_spice:maxSpice};
    // A partial match such as "Mini" must not outrank the requested full dish name.
    const exact=plan.dish?.toLowerCase();
    const match=(exact?result.restaurants.flatMap(r=>r.dishes).find(d=>d.name.toLowerCase()===exact):undefined)
      ??result.restaurants[0]?.dishes[0];
    if(!match){
      if(browsing&&!ctx.hasCart&&quantity===1){
        const options=await nearMisses(db,ctx.committed,profile,args);
        if(options.length){
          yield {type:'text_delta',text:'No exact match. '+options.map(o=>o.text).join(' ')+' Change one search limit?',options};
          yield {type:'turn_end',outcome:'refusal'};
          return;
        }
      }
      const alternate=(yield* call(db,constrained,'search_restaurants',{max_price_paise:args.max_price_paise,limit:1})) as z.infer<typeof searchOutput>;
      const alt=alternate.restaurants[0]?.dishes[0];
      return yield* finish('refusal',alt?'No exact match. Would '+alt.name+' at ₹'+alt.price_paise/100+' each work instead?':
        'No matching meal fits these constraints. Would a different budget or delivery time work?');
    }
    if(plan.action==='search') return yield* finish('results','Matching restaurants are below. Select a dish to add it.');
    if(exact&&!matchesOrderName(match.name,exact)){
      return yield* finish('clarify','I found '+match.name+'. Would you like this option? Your cart is unchanged.');
    }
    dishId=match.id;
  }
  if(plan.action==='set'){
    const current=yield* call(db,actor,'view_cart',{});
    const keys=Object.keys(current.items as object);
    if(!dishId&&keys.length===1) dishId=keys[0];
    if(!dishId||!keys.includes(dishId)||plan.quantity===undefined) return yield* finish('clarify','Which item in the cart should I change?');
  }
  if(plan.action==='preview'){
    const status=await tightenCart(db,actor,profile);
    if(status!=='CART_CONFLICT'&&status!=='EMPTY_CART') state.profile=profile;
    if(status!=='ok') return yield* finish('refusal',status==='EMPTY_CART'?failed(status):'Your cart needs review. Check the new limits and remove any incompatible dishes.');
  }else{
    if(!dishId || (!ctx.reference&&plan.action==='add'&&!message.toUpperCase().includes(dishId)) ||
      (!ctx.reference&&plan.action==='set'&&plan.dish_id&&!message.toUpperCase().includes(plan.dish_id)) ||
      (plan.action!=='set'&&quantity===0)) return yield* finish('clarify','Which dish would you like? Tell me its name or choose it from the menu.');
    signal.throwIfAborted();
    const tool=plan.action==='set'?'set_cart_item':'add_to_cart';
    const args={dish_id:dishId,quantity};
    yield {type:'tool_start',tool,args};
    const edited=await applyLines(db,constrained,[args],state.version,plan.action==='set');
    yield {type:'tool_result',tool,result:edited};
    if(edited.status!=='ok'||edited.cart_version===undefined) return yield* finish('refusal',failed(edited.status));
    state.version=edited.cart_version;state.selected=quantity?dishId:undefined;state.quantity=quantity;
    if(quantity===0) return yield* finish('cart','Removed the dish.');
  }
  signal.throwIfAborted();
  const result=yield* call(db,actor,'preview_order',{});
  if(result.status!=='ok') return yield* finish('refusal',failed(result.status));
  state.version=Number(result.cart_version);
  return yield* finish('proposal','Review the receipt to confirm your simulated order.');
}
