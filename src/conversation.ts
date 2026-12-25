import type {Db} from './db.js';
import type {Actor} from './auth.js';
import {tighten,type Profile} from './catalogue.js';
import {loadCart} from './commerce.js';
import {explicitRules,type Plan} from './planner.js';

type Query=Pick<Plan,'dish'|'cuisine'|'restaurant_name'|'min_spice'|'restaurant_id'>;
type Turn={
  version:number; revision:number; profile:Profile; choices:string[]; query?:Query;
  selected?:string; quantity?:number; pending?:boolean; restaurants?:string[];
};
export type Context={
  key:string; turns:Turn[]; state:Turn; message:string; local?:Plan; reference?:string;
  problem?:string; sensitive:boolean;
};
const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,ek:1,do:2,teen:3,chaar:4,paanch:5};
const allergens:Record<string,string>={moongfali:'peanut',mungfali:'peanut',moongphali:'peanut',doodh:'dairy',anda:'egg',ande:'egg'};
export function normalize(message:string){
  return message.trim().toLowerCase()
    .replace(/मूंगफली|मूँगफली/g,'peanut').replace(/दूध/g,'dairy').replace(/अंडा/g,'egg')
    .replace(/नहीं|नही/g,'nahi').replace(/दो कर दो/g,'do kar do').replace(/वेज/g,'veg')
    .replace(/बिरयानी/g,'biryani').replace(/के अंदर/g,'ke andar').replace(/रुपये|रुपए/g,'rupees')
    .replace(/मुझे/g,'mujhe').replace(/चाहिए/g,'chahiye').replace(/दिखाओ/g,'dikhao')
    .replace(/\b(no|avoid|without|exclude) nuts?\b/g,'no peanuts and tree nuts')
    .replace(/\b(dikhao|dikha do)\b/g,'show').replace(/[.!]+$/,'')
    .replace(/\b(moongfali|mungfali|moongphali|doodh|anda|ande)\b/g,s=>allergens[s])
    .replace(/\b(peanuts?|dairy|eggs?|soy|gluten|shellfish|tree nuts?)\s+(?:nahi[n]?|mat (?:daalna|dalna|dalo|daalo))\b/g,'no $1')
    .replace(/\b(?:bina|bagair)\s+([a-z]+)(?:\s+ke)?\b/g,'without $1')
    .replace(/₹?\s*(\d+(?:\.\d+)?)\s*(?:rs\.?|rupaye|rupees?)?\s*ke (?:andar|neeche)\b/g,' under $1 ')
    .replace(/\b(\d+) (?:minutes?|min) (?:mein|me|ke andar)\b/g,'within $1 minutes')
    .replace(/^(ek|do|teen|chaar|paanch|\d+) kar do$/,(_,n)=>'make it '+(words[n]??n))
    .replace(/\b(pehla|pehli|dusra|doosra|dusri|teesra)\s+(?:wala\s+)?(?:add kar do|laga do|de do)/,
      (_,w:string)=>'add the '+(w.startsWith('p')?'first':w.startsWith('d')?'second':'third')+' one')
    .replace(/^mujhe\s+/,'').replace(/\s+(chahiye|mangwa do|de do|order karo)$/,'')
    .replace(/^(ek|do|teen|chaar|paanch)\s+(?!(?:not|you|we|i|they)\b)/,(_,w:string)=>'order '+words[w]+' ')
    .replace(/\s+/g,' ').trim();
}
const choiceNumbers=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
const stale='Which option do you mean? Refresh the choices or open the current cart.';
export function localRequest(c:Context,staleTurn:boolean):Plan|undefined{
  const {message:m,state}=c;
  const prior=c.turns.at(-1);
  if(c.sensitive) return;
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
    if(staleTurn||!Number.isInteger(n)||n<1||n>10){c.problem=stale;return;}
    c.reference=state.selected;
    return {action:'set',dish_id:c.reference,quantity:n};
  }
  const filters=explicitRules(m);
  if(!prior?.query&&state.version&&/^(?:under|within) ₹?\d+(?: minutes?)?$/.test(m)) return {action:'preview',...filters};
  if(!prior?.query&&filters.allergens?.length&&/^(?:no|without|avoid) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)$/.test(m)){
    return {action:state.version?'preview':'search',...filters};
  }
  if(prior?.query &&
    /^(?:(?:no|without|avoid) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)|(?:under|within) ₹?\d+(?: minutes?)?|(?:only )?(?:veg|vegetarian|jain|spicy)(?: only)?)$/.test(m)){
    return {...prior.query,...filters,action:prior.query.restaurant_id?'menu':'search'};
  }
  const multi=m.match(/^(?:please )?(?:add|order|get me|bring me) (.+)$/);
  const orderText=multi?.[1].split(/\s+(?:no|without|avoid|exclude)\s+/)[0];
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

export async function prepareChat(db:Db,actor:Actor,key:string,input:string):Promise<Context>{
  const sensitive=/(?:^|[^\w-])(?:[\w-]{43}(?![\w-])|(?:AIza|AQ\.)[\w-]{30,})/.test(input);
  const [row]=await db.query<{turns:Turn[]}>('SELECT turns FROM chat_memory WHERE session_key=$1 AND user_id=$2 AND expires_at>now()',[key,actor.id]);
  const cart=await loadCart(db,actor.id);
  const last=row?.turns.at(-1);
  const revision=actor.profile_version??0;
  const staleTurn=!!last&&(last.revision!==revision||cart.version!==last.version);
  const turns=staleTurn?[]:row?.turns??[];
  const state:Turn=structuredClone(turns.at(-1)??{choices:[],revision,version:cart.version,profile:actor.profile});
  state.profile=tighten(tighten(actor.profile,cart.restrictions),state.profile);
  const message=normalize(input);
  const c:Context={key,state,turns,message,sensitive};
  c.local=localRequest(c,staleTurn);
  return c;
}

export async function remember(db:Db,actor:Actor,c:Context){
  if(c.sensitive) return;
  await db.query('DELETE FROM chat_memory WHERE expires_at<=now()');
  await db.query('INSERT INTO chat_memory(session_key,user_id,turns,expires_at) '+
    "SELECT $1,$2,$3,now()+interval '30 minutes' FROM eval_users WHERE id=$2 AND profile_version=$4 "+
    'AND COALESCE((SELECT version FROM carts WHERE user_id=$2),0)=$5 '+
    'ON CONFLICT(session_key) DO UPDATE SET turns=excluded.turns,expires_at=excluded.expires_at WHERE chat_memory.user_id=$2',
    [c.key,actor.id,JSON.stringify([...c.turns.slice(-4),c.state]),c.state.revision,c.state.version]);
}
