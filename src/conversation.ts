import type {Db} from './db.js';
import type {Actor} from './auth.js';
import {tighten,type Profile} from './catalogue.js';
import {expandAmounts,explicitRules,type Plan,type PlanningContext} from './planner.js';
import {parseRupees} from '../public/rupees.js';

type Query=Pick<Plan,'dish'|'cuisine'|'restaurant_name'|'min_spice'|'max_spice'|'restaurant_id'>;
type Turn={
  version:number; revision:number; profile:Profile; choices:string[]; query?:Query;
  selected?:string; quantity?:number; pending?:boolean; restaurants?:string[];
};
export type Context={
  committed:Profile; hasCart:boolean; key:string; turns:Turn[]; state:Turn; message:string; local?:Plan; reference?:string;
  problem?:string; sensitive:boolean; planning?:PlanningContext;
  followup?:'balance'|'compare'|'cheaper';
};
const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,ek:1,do:2,teen:3,chaar:4,paanch:5};
const allergens:Record<string,string>={moongfali:'peanut',mungfali:'peanut',moongphali:'peanut',doodh:'dairy',anda:'egg',ande:'egg'};
export function normalize(message:string){
  const hindiOrder=/\b(?:chahiye|mangwa do|de do|order karo)[.! ]*$/i.test(message)||/चाहिए/.test(message);
  const text=message.trim().toLowerCase().replace(/[.!]+$/,'');
  // A bare "2k" is a price follow-up. Keep bare "2" as a numbered choice.
  const amount=parseRupees(text);
  if(amount!==undefined&&(/k$|,/.test(text)||/^(?:₹|rs|inr)/.test(text))) return 'under ₹'+amount;
  return expandAmounts(text)
    .replace(/^show [a-z ]+,?\s+no wait[ ,]+(?:actually )?(?=show )/,'')
    .replace(/^do you (?:have|serve|offer) (.+?)\??$/,'show $1')
    .replace(/^do (?=(?:veg dum biryani|paneer biryani|chicken biryani|lemon rice|samosas?)$)/,'order 2 ')
    .replace(/\bnot (?:too |very )?spicy\b|\bkam teekha\b/g,'mild')
    .replace(/^(?:i(?: am|'m) )?not strictly (?:veg|vegetarian)[, ]+(?=show|find|list|browse)/,'')
    .replace(/^(?:do not|don't|don’t) (?:avoid|exclude) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)[, ]+(?=show|find|list|browse)/,'')
    .replace(/\bbiriyani(s?)\b/g,'biryani$1')
    .replace(/एक/g,'ek').replace(/दम/g,'dum').replace(/और/g,'and').replace(/पनीर/g,'paneer')
    .replace(/^(\d+) log(?:o|on)? ke liye /,'order $1 ')
    .replace(/₹?(\d+(?:\.\d+)?) per person ke andar/g,'under ₹$1 per person')
    .replace(/^(?:my )?budget(?: of| is)?\s*[:=]?\s*(₹?\d+(?:\.\d{1,2})?)$/,'under $1')
    .replace(/^(₹?\d+(?:\.\d{1,2})?) budget$/,'under $1')
    .replace(/^no rush[, ]+(?=show|list|browse|find)/,'')
    .replace(/मूंगफली|मूँगफली/g,'peanut').replace(/दूध/g,'dairy').replace(/अंडा/g,'egg')
    .replace(/नहीं|नही/g,'nahi').replace(/दो कर दो/g,'do kar do').replace(/वेज/g,'veg')
    .replace(/बिरयानी/g,'biryani').replace(/के अंदर/g,'ke andar').replace(/रुपये|रुपए/g,'rupees')
    .replace(/मुझे/g,'mujhe').replace(/चाहिए/g,'chahiye').replace(/दिखाओ/g,'dikhao')
    .replace(/\b(no|avoid|without|exclude) nuts?\b/g,'no peanuts and tree nuts')
    .replace(/\b(dikhao|dikha do)\b/g,'show').replace(/[.!]+$/,'')
    .replace(/\b(moongfali|mungfali|moongphali|doodh|anda|ande)\b/g,s=>allergens[s])
    .replace(/\bbina (peanuts?|dairy|eggs?|soy|gluten) aur (peanuts?|dairy|eggs?|soy|gluten) ke\b/g,'without $1 and $2')
    .replace(/\b(peanuts?|dairy|eggs?|soy|gluten|shellfish|tree nuts?)\s+(?:nahi[n]?|mat (?:daalna|dalna|dalo|daalo))\b/g,'no $1')
    .replace(/\b(?:bina|bagair)\s+(tree nuts?|[a-z]+)(?:\s+ke)?\b/g,'without $1')
    .replace(/₹?\s*(\d+(?:\.\d+)?)\s*(?:rs\.?|rupaye|rupees?)?\s*ke (?:andar|neeche)\b/g,' under $1 ')
    .replace(/\b(\d+) (?:minutes?|min) (?:mein|me|ke andar)\b/g,'within $1 minutes')
    .replace(/^(ek|do|teen|chaar|paanch|\d+) kar do$/,(_,n)=>'make it '+(words[n]??n))
    .replace(/\b(pehla|pehli|dusra|doosra|dusri|teesra)\s+(?:wala\s+)?(?:add kar do|laga do|de do)/,
      (_,w:string)=>'add the '+(w.startsWith('p')?'first':w.startsWith('d')?'second':'third')+' one')
    .replace(/^mujhe\s+/,'').replace(/\s+(chahiye|mangwa do|de do|order karo)$/,'')
    .replace(/^(ek|do|teen|chaar|paanch)\s+(?!(?:not|you|we|i|they)\b)/,(original,w:string)=>w==='do'&&!hindiOrder?original:'order '+words[w]+' ')
    .replace(/^(please )?(order|add|get me|bring me) (one|two|three|four|five|six|seven|eight|nine|ten)\b/,
      (_,please,verb,n)=>(please??'')+verb+' '+words[n])
    .replace(/\bbiryanis\b/g,'biryani')
    .replace(/\s+/g,' ').trim();
}
const choiceNumbers=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
const stale='Which option do you mean? Refresh the choices or open the current cart.';
// Accept only complete browse requests. Unknown qualifiers need the planner.
// Parse the suffixes in reverse order so an unmatched word cannot disappear.
function localBrowse(message:string,filters:Partial<Plan>):Plan|undefined{
  const request=message
    .replace(/ (?:without|no|avoid) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)$/,'')
    .replace(/ within \d{1,3} (?:min|minutes?)$/,'')
    .replace(/ (?:under|below|up to) ₹?\d{1,5}(?:\.\d{1,2})?$/,'');
  const match=request.replace(/\bmild /,'').match(/^(?:show|find|list|browse)(?: me)? (?:(?:veg|vegetarian|jain|spicy) )?(biryani|north indian|south indian|street food|chinese|seafood|healthy|desserts?|restaurants|food|dishes)$/);
  if(!match) return;
  const cuisine=/^(restaurants|food|dishes)$/.test(match[1])?undefined:match[1].replace(/^dessert$/,'desserts');
  return {action:'search',cuisine,...(cuisine==='biryani'?{dish:'biryani'}:{}),...filters};
}
export function localRequest(c:Context,staleTurn:boolean):Plan|undefined{
  const {message:m,state}=c;
  const prior=c.turns.at(-1);
  if(c.sensitive) return;
  if(/^(?:how much (?:budget|money) (?:do i have |is )?left|(?:remaining|available) budget)\??$/.test(m)){
    c.followup='balance';return {action:'cart'};
  }
  if(/^(?:swap|replace) (?:it|that|this) (?:for|with) (?:something|a) cheaper/.test(m)){
    c.followup='cheaper';return {action:'cart'};
  }
  if(/^(?:which|what) (?:one |dish )?is (?:the )?(?:least spicy|fastest)(?: and (?:the )?(?:least spicy|fastest))?\??$/.test(m)){
    if(staleTurn||!state.choices.length){c.problem=stale;return;}
    c.followup='compare';return {action:'search'};
  }
  if(/\b(?:whole team|whole group|entire team|everyone in my team)\b/.test(m)&&!/\b\d+\b/.test(m)){
    c.problem='How many people should I plan for? Choose 1 to 10 portions.';return;
  }
  if(/^(?:please )?(?:order|get me|add) (?:a )?biryani$/.test(m)){
    c.problem='Which biryani would you like? You can also ask to see the options.';return;
  }
  // A denial of a preference never opts a user in or out of a saved exclusion.
  if(/\b(?:not|never|no longer|isn't|aren't|wasn't|amn't) (?:an? )?(?:allergic|veg|vegetarian|vegan|jain)\b|\b(?:don't|do not) have (?:an? )?.*allerg/.test(m)){
    c.problem='Your saved preferences are unchanged. To change them, open Account and edit your preferences.';return;
  }
  if(/\b(?:no|not|without|avoid) (?:spicy|spice|chilli|chilies)\b/.test(m)){
    c.problem='Would you like a mild dish? Check the spice level on the menu before adding it.';return;
  }
  if(/^no rush[, ]*$/.test(m)){
    c.problem='What would you like to browse? You can set a delivery time if you need one.';return;
  }
  if(/^do\b(?! not\b)|\b(?:don't|do not|don’t) (?:avoid|exclude)\b|\bnot strictly (?:veg|vegetarian)\b/.test(m)){
    c.problem='Which dish or restaurant should I check? Your cart is unchanged.';return;
  }
  if(/\b(cancel|cancellation|cancelled|refund)\b/.test(m)){
    c.problem='To cancel, open your order and choose Cancel order before dispatch. Your cart is unchanged.';return;
  }
  if(/\b(?:do not|don't|never|mat) (?:add|order|place|cancel)\b/.test(m)){
    c.problem='Your cart is unchanged. Would you like to browse instead?';return;
  }
  if(/^(?:yes|haan|ha|ok|confirm|place (?:the )?order|confirm kar do|pay now)$/.test(m)){
    c.problem='Ready to order? Review the current receipt and confirm there.';return;
  }
  if(/^(?:show (?:me )?)?my cart$|^cart$/.test(m)) return {action:'cart'};
  if(/\b(?:nahi[n]?|mat|allergy|allergic to|avoid|without|exclude|no)\b/.test(m)&&
     !explicitRules(m).allergens?.length && !/\bno (?:preference|limit|restriction)\b/.test(m)){
    c.problem='Which ingredients should I exclude? I can check only allergens listed on the menu.';return;
  }
  if(/\b(?:or|ya|instead of)\b/.test(m)&&/\b(?:order|add|bring|choose)\b/.test(m)){
    c.problem='Which of those options should I add?';return;
  }
  const ordinal=m.match(/^(?:(add|order|choose|show|open) )?(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th)?)(?: one| option| dish| restaurant)?(?: please)?$/);
  if(ordinal){
    const index=/^\d/.test(ordinal[2])?parseInt(ordinal[2],10)-1:choiceNumbers.indexOf(ordinal[2]);
    const restaurant=state.restaurants?.[index];
    if(restaurant) return {action:'menu',restaurant_id:restaurant};
    const dish=state.choices[index];
    if(!dish||staleTurn){c.problem=stale;return;}
    if(!['add','order','choose'].includes(ordinal[1])){
      state.selected=dish;
      c.problem='Add this choice? Say “add it” or pick a dish from the menu.';return;
    }
    c.reference=dish;
    return {action:'add',dish_id:dish,quantity:1};
  }
  if(/^(add|order) (it|that|this)( one)?$/.test(m)){
    c.reference=state.selected??(state.choices.length===1?state.choices[0]:undefined);
    if(!c.reference){c.problem=stale;return;}
    return {action:'add',dish_id:c.reference,quantity:1};
  }
  const change=m.match(/^(?:make (?:it|that)|set (?:it )?to) (\w+)$/);
  if(change){
    const n=words[change[1]]??Number(change[1]);
    if(staleTurn||!Number.isInteger(n)||n<0||n>10){c.problem=stale;return;}
    c.reference=state.selected;
    return {action:'set',dish_id:c.reference,quantity:n};
  }
  const filters=explicitRules(m);
  if(filters.max_eta_minutes!==undefined&&(filters.max_eta_minutes<1||filters.max_eta_minutes>240)){
    c.problem='What delivery limit between 1 and 240 minutes should I use?';return;
  }
  // A malformed numeric limit must not silently become an uncapped order.
  if(filters.budget===undefined&&filters.max_eta_minutes===undefined&&
    /\b(?:under|within|below|up to|budget(?: of| is)?|max(?:imum)?)\s*[:=]?\s*₹?\s*\d/.test(m)){
    c.problem='What is your budget in rupees? You can type 2000 or 2k for ₹2,000.';return;
  }
  if(filters.budget!==undefined&&filters.budget>100000){
    c.problem='What budget up to ₹100,000 should I use?';return;
  }
  const browse=localBrowse(m,filters);
  if(browse) return browse;
  // A standalone constraint after adding an item applies to checkout. An
  // explicit menu search above only affects browsing, even with a full cart.
  const standaloneExclusion=/^(?:no|without|avoid) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)$/.test(m);
  if(standaloneExclusion&&c.hasCart) return {action:'preview',...filters};
  if(c.hasCart&&(!prior?.query||state.selected||state.quantity)&&/^(?:under|within) ₹?\d+(?:\.\d{1,2})?(?: minutes?)?$/.test(m)){
    return {action:'preview',...filters};
  }
  if(!prior?.query&&standaloneExclusion) return {action:'search',...filters};
  if(prior?.query &&
    /^(?:(?:no|without|avoid) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)|(?:under|within) ₹?\d+(?:\.\d{1,2})?(?: minutes?)?|(?:only )?(?:veg|vegetarian|jain|spicy)(?: only)?)$/.test(m)){
    return {...prior.query,...filters,action:prior.query.restaurant_id?'menu':'search'};
  }
  if(filters.budget!==undefined&&/^(?:under|within) ₹?\d+(?:\.\d{1,2})?$/.test(m)){
    return {action:'search',...filters};
  }
  const multi=m.match(/^(?:please )?(?:add|order|get me|bring me) (.+)$/);
  const orderText=multi?.[1].replace(/\s+(?:no|without|avoid|exclude)\s+(?:tree nuts?|peanuts?|soy|gluten|dairy|eggs?|shellfish)\b(?:(?:,\s*| (?:and|aur|or) )(?:tree nuts?|peanuts?|soy|gluten|dairy|eggs?|shellfish)\b)*/g,'');
  if(multi&&orderText&&/\s(?:and|aur|\+)\s/.test(orderText)){
    const named=multi[1].match(/\s+from\s+(.+?)(?=\s+(?:under|within|without|no)\b|$)/);
    const parts=orderText.split(/\s(?:and|aur|\+)\s/);
    if(parts.length>6){c.problem='Can you choose up to six dishes at a time?';return;}
    const items=parts.map(s=>{
      const found=s.trim().match(/^(?:(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|paanch) )?(.*?)$/)!;
      return {dish:found[2].replace(/\s+(?:under|within|without|no|from) .+$/,'').trim(),
        quantity:words[found[1]]??(Number(found[1])||(/^\d+$/.test(found[1])?0:1))};
    });
    if(items.some(x=>!x.dish||x.dish.length>80||x.quantity<1||x.quantity>10)||(m.match(/\bfrom\b/g)?.length??0)>1||(named?.[1].length??0)>100){
      c.problem='Which dishes from one restaurant should I add? Choose 1 to 10 of each.';return;
    }
    return {action:'propose',items,restaurant_name:named?.[1],...filters};
  }
}

// Read the cart revision and session history together. A browser menu and a
// chat turn use the same constraints and discard stale references identically.
async function contextState(db:Db,actor:Actor,key:string){
  const [cart]=await db.query<{version:number;restrictions:Profile|null;items:Record<string,number>|null;turns:Turn[]|null}>(`
    SELECT COALESCE(c.version,0) AS version,c.restrictions,c.items,m.turns
    FROM (SELECT $1::uuid AS id) u LEFT JOIN carts c ON c.user_id=u.id
    LEFT JOIN chat_memory m ON m.session_key=$2 AND m.user_id=u.id AND m.expires_at>now()`,[actor.id,key]);
  const last=cart.turns?.at(-1);
  const revision=actor.profile_version??0;
  const staleTurn=!!last&&(last.revision!==revision||cart.version!==last.version);
  const turns=staleTurn?[]:cart.turns??[];
  const state:Turn=structuredClone(turns.at(-1)??{choices:[],revision,version:cart.version,profile:actor.profile});
  const committed=tighten(actor.profile,cart.restrictions);
  state.profile=tighten(committed,state.profile);
  return {state,turns,staleTurn,committed,hasCart:!!cart.restrictions,items:cart.items};
}
export async function shoppingActor(db:Db,actor:Actor,key:string):Promise<Actor>{
  const {state}=await contextState(db,actor,key);
  return {...actor,profile:state.profile};
}
export async function prepareChat(db:Db,actor:Actor,key:string,input:string):Promise<Context>{
  const {state,turns,staleTurn,committed,hasCart,items}=await contextState(db,actor,key);
  const sensitive=/(?:^|[^\w-])(?:[\w-]{43}(?![\w-])|(?:AIza|AQ\.)[\w-]{30,}|(?:sk-(?:proj-)?|gh[pousr]_|github_pat_)[\w-]{8,}|Bearer\s+[\w.-]{8,})/i.test(input);
  const message=normalize(input);
  const c:Context={key,state,turns,message,sensitive,committed,hasCart};
  c.local=localRequest(c,staleTurn);
  // Never send raw past messages, login data, delivery addresses or profile
  // exclusions. The server rechecks all persistent limits after planning.
  if(!sensitive&&!c.local&&!c.problem&&(turns.length||items)){
    c.planning={budget:state.profile.budget,
      recent:turns.slice(-3).map(t=>({choices:t.choices.slice(0,30),selected:t.selected,quantity:t.quantity,pending:t.pending})),
      cart:Object.entries(items??{}).map(([dish_id,quantity])=>({dish_id,quantity}))};
  }
  return c;
}

export async function remember(db:Db,actor:Actor,c:Context){
  if(c.sensitive) return;
  await db.query('WITH expired AS (DELETE FROM chat_memory WHERE expires_at<=now() AND session_key<>$1) '+
    'INSERT INTO chat_memory(session_key,user_id,turns,expires_at) '+
    "SELECT $1,$2,$3,now()+interval '30 minutes' FROM eval_users WHERE id=$2 AND profile_version=$4 "+
    'AND COALESCE((SELECT version FROM carts WHERE user_id=$2),0)=$5 '+
    'ON CONFLICT(session_key) DO UPDATE SET turns=excluded.turns,expires_at=excluded.expires_at WHERE chat_memory.user_id=$2',
    [c.key,actor.id,JSON.stringify([...c.turns.slice(-4),c.state]),c.state.revision,c.state.version]);
}
