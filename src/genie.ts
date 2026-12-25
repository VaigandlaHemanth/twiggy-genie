import type {Db} from './db.js';
import type {Actor} from './auth.js';
import {tighten,type Profile,type searchOutput} from './catalogue.js';
import {commerceTools,menuTool} from './tools.js';
import {tightenCart} from './commerce.js';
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
    default:return 'I could not complete that action. Check the cart before trying again.';
  }
}

export async function* genieTurn(db:Db,actor:Actor,message:string,planner:Planner,signal:AbortSignal){
  yield {type:'turn_start',mode:planner.mode};
  if(/(?:^|[^\w-])(?:[\w-]{43}(?![\w-])|(?:AIza|AQ\.)[\w-]{30,})/.test(message)) return yield* finish('refusal','Keep sign-in keys and access tokens out of chat.');
  const plan=resolveMealRequest(message,planSchema.parse(await planner.plan(message,signal)));
  signal.throwIfAborted();
  const literal=explicitRules(message);
  const [cart]=await db.query<{restrictions:Profile|null}>('SELECT restrictions FROM carts WHERE user_id=$1',[actor.id]);
  const profile=tighten(tighten(tighten(actor.profile,cart?.restrictions),plan),literal);
  const constrained={...actor,profile};
  const count=message.match(/^\s*(?:please\s+)?(?:order|get me|bring me)\s+(\d+)\s+[a-z]/i);
  const forTwo=(plan.action==='search'||plan.action==='propose')&&
    /\bfor (?:two|2)(?: (?:people|persons?|of us))?[.! ]*$/i.test(message);
  const quantity=count?Number(count[1]):forTwo?2:plan.quantity??1;
  if(count && (quantity<1 || quantity>10)) return yield* finish('clarify','How many portions would you like, from 1 to 10?');
  // An ambiguous group order can still be ruled out if no portion fits the per-person cap.
  // Never pick a substitute or change the cart on a clarification.
  const unclear=plan.action==='clarify'||(plan.action==='menu'&&!plan.restaurant_id)||
    (plan.action==='add'&&(!plan.dish_id||!message.toUpperCase().includes(plan.dish_id)));
  if(count && quantity>1 && unclear){
    const fits=yield* call(db,constrained,'search_restaurants',{
      max_price_paise:Math.floor(Math.round(profile.budget*100)/quantity),limit:1
    });
    if(fits.status==='no_match') return yield* finish('refusal','No eligible meal fits that quantity and budget. Would fewer portions work?');
    return yield* finish('clarify','Which dish would you like for that many portions?');
  }
  if(plan.action==='menu'&&(plan.restaurant_name||plan.restaurant_id)){
    let id=plan.restaurant_id;
    if(!id||!message.toUpperCase().includes(id)){
      if(!plan.restaurant_name) return yield* finish('clarify','Which restaurant menu would you like to see?');
      const matches=(yield* call(db,constrained,'search_restaurants',{
        restaurant_name:plan.restaurant_name,limit:20
      })) as z.infer<typeof searchOutput>;
      if(!matches.restaurants.length) return yield* finish('refusal','I couldn’t find an open restaurant by that name with matching dishes in your city.');
      if(matches.restaurants.length>1) return yield* finish('clarify','Which location would you like? Choose a menu below by cuisine, rating or delivery time.');
      id=matches.restaurants[0].id;
    }
    const args={restaurant_id:id};
    yield {type:'tool_start',tool:menuTool.name,args};
    const result=await menuTool.invoke(db,constrained,args);
    yield {type:'tool_result',tool:menuTool.name,result};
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
    return yield* finish('cart',result.status==='ok'?'Your cart is up to date.':failed(result.status));
  }
  if(plan.action==='clarify'||plan.action==='menu'||/^\s*(yes|confirm|ok|place (the )?order)[.! ]*$/i.test(message)){
    return yield* finish('clarify','Which dish or cuisine would you like? To confirm a cart, use Review order.');
  }
  let dishId=plan.dish_id;
  if(plan.action==='search'||plan.action==='propose'){
    if(quantity<1) return yield* finish('clarify','How many portions would you like?');
    const args={dish:plan.dish,cuisine:plan.cuisine,restaurant_name:plan.restaurant_name,
      max_price_paise:Math.floor(Math.round(profile.budget*100)/quantity),
      max_eta_minutes:profile.max_eta_minutes,min_spice:Math.max(plan.min_spice??0,literal.min_spice??0),limit:10};
    const result=(yield* call(db,constrained,'search_restaurants',args)) as z.infer<typeof searchOutput>;
    const match=result.restaurants[0]?.dishes[0];
    if(!match){
      const alternate=(yield* call(db,constrained,'search_restaurants',{max_price_paise:args.max_price_paise,limit:1})) as z.infer<typeof searchOutput>;
      const alt=alternate.restaurants[0]?.dishes[0];
      return yield* finish('refusal',alt?'No exact match. Would '+alt.name+' at ₹'+alt.price_paise/100+' each work instead?':
        'No matching meal fits these constraints. Would a different budget or delivery time work?');
    }
    if(plan.action==='search') return yield* finish('results','Matching restaurants are below. Select a dish to add it.');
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
    if(status!=='ok') return yield* finish('refusal',status==='EMPTY_CART'?failed(status):'Your cart needs review. Check the new limits and remove any incompatible dishes.');
  }else{
    if(!dishId || (plan.action==='add'&&!message.toUpperCase().includes(dishId)) ||
      (plan.action==='set'&&plan.dish_id&&!message.toUpperCase().includes(plan.dish_id)) ||
      (plan.action!=='set'&&quantity===0)) return yield* finish('clarify','Which dish would you like? Tell me its name or choose it from the menu.');
    signal.throwIfAborted();
    const edited=yield* call(db,constrained,plan.action==='set'?'set_cart_item':'add_to_cart',{dish_id:dishId,quantity});
    if(edited.status!=='ok') return yield* finish('refusal',failed(edited.status));
    if(quantity===0) return yield* finish('cart','Removed the dish.');
  }
  signal.throwIfAborted();
  const result=yield* call(db,actor,'preview_order',{});
  if(result.status!=='ok') return yield* finish('refusal',failed(result.status));
  return yield* finish('proposal','Review the receipt to confirm your simulated order.');
}
