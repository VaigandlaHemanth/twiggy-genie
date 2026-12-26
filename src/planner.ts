import {z} from 'zod';
import {allergen,diet} from './catalogue.js';
import {parseRupees} from '../public/rupees.js';

import {readUsage,type Usage} from './usage.js';

export const planSchema=z.object({
  action:z.enum(['menu','search','propose','add','set','cart','preview','track','clarify']),
  items:z.array(z.object({dish:z.string().trim().min(1).max(80),quantity:z.number().int().min(1).max(10)}).strict()).min(2).max(6).optional(),
  dish:z.string().trim().min(1).max(80).optional(),
  restaurant_name:z.string().trim().min(1).max(100).optional(),
  restaurant_id:z.string().regex(/^R\d{3}$/).optional(),dish_id:z.string().regex(/^D\d{4}$/).optional(),
  quantity:z.number().int().min(0).max(10).optional(),
  cuisine:z.string().trim().min(1).max(80).optional(),min_spice:z.number().int().min(0).max(5).optional(),
  max_spice:z.number().int().min(0).max(5).optional(),
  budget:z.number().min(0).max(100000).optional(),max_eta_minutes:z.number().int().min(1).max(240).optional(),
  allergens:z.array(allergen).max(7).optional(),diet:diet.optional(),
}).strict();
export type Plan=z.infer<typeof planSchema>;
export type PlanningContext={
  recent:{choices:string[];selected?:string;quantity?:number;pending?:boolean}[];
  cart:{dish_id:string;quantity:number}[];
  budget:number;
};
export type Planner={mode:'fixture'|'gemini'; model:string; singleAttempt?:boolean; plan:(message:string,signal:AbortSignal,observe?:(usage:Usage|null)=>void,context?:PlanningContext)=>Promise<Plan>};

// Expand complete amounts before routing and before parsing quantities. Never
// treat a unit such as "km" as a thousands suffix or split a catalogue ID.
export function expandAmounts(message:string){
  return message.replace(/(?<![\w.])(?:₹\s*|(?:rs\.?|inr)\s*)?(?:\d+(?:,\d+)*(?:\.\d+)?|\.\d+)(?:\s*k)?(?!\w|[.,]\d)/gi,token=>{
    if(!/[k,₹]|rs|inr/i.test(token)) return token;
    const amount=parseRupees(token);
    return amount===undefined?token:(/^(?:₹|rs|inr)/i.test(token)?'₹':'')+amount;
  });
}

// Narrow deterministic parser for exercising the same execution path without a provider.
export function explicitRules(message:string):Partial<Plan>{
  const m=expandAmounts(message).toLowerCase()
    .replace(/\b(?:not|never|no longer) (?:strictly |an? )?(?:allergic to|vegetarian|veg|jain)\b/g,'')
    .replace(/\b(?:don't|do not|don’t) (?:avoid|exclude)\b/g,'')
    .replace(/\b(?:no|not|without|avoid) (?:too |very )?spicy\b/g,'mild');
  const cap=m.match(/\b(?:under|within|budget(?: of| is)?|up to|below|max(?:imum)?)\s*[:=]?\s*₹?\s*(\d+(?:\.\d{1,2})?)(?![\w.]|,\d|\s*(?:min|kg|km|kilo))/);
  const eta=m.match(/\b(\d+)\s*min/);
  const exclusions=m.replace(/\b(?:no|without|avoid|allergic to|exclude) (?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish)(?:(?:,\s*| (?:and|or|aur) )(?:peanuts?|tree nuts?|dairy|soy|gluten|eggs?|shellfish))+/g,
    group=>group.replace(/,\s*| (?:and|or|aur) /g,' no '));
  const avoided=allergen.options.filter(name=>{
    const word=name==='tree_nut'?'tree[ _-]?nuts?':name+'s?';
    return new RegExp('(?:no |without |avoid |allergic to |exclude )'+word+'\\b|\\b'+word+'[ -]free\\b').test(exclusions);
  });
  return {...(cap?{budget:Number(cap[1])}:{}),...(eta?{max_eta_minutes:Number(eta[1])}:{}),
    ...(avoided.length?{allergens:avoided}:{}),...(/\bjain\b/.test(m)?{diet:'jain' as const}:
      /\b(?:veg|vegetarian)\b/.test(m)&&!/\bnon[ -]?veg/.test(m)?{diet:'veg' as const}:{}),
    ...(/\b(?:mild|kam teekha)\b/.test(m)?{max_spice:2}:/\bspicy\b/.test(m)?{min_spice:4}:{})};
}
// Keep browsing read-only and ask before choosing a meal from vague praise.
export function resolveMealRequest(message:string,plan:Plan):Plan{
  const text=message.trim().toLowerCase().replace(/[.!]+$/,'').trim();
  const menu=text.match(/^(?:show (?:me )?(?:the )?)?(?:menu (?:for|of|at) (.+?)|(.+?) menu)\??$/);
  if(menu&&!/\br\d{3}\b/.test(text)){
    const name=menu[1]||menu[2];
    if(name.length<=100) return {...plan,action:'menu',restaurant_name:name,restaurant_id:undefined};
  }
  if(/^(?:please )?(?:(?:order|get me|i want|suggest|recommend) )?(?:something|anything)(?: (?:nice|good|great|tasty|delicious|yummy))?(?: please)?$/.test(text)){
    return {action:'clarify'};
  }
  const browse=/\b(how much|how many|how long|costs?|show|list|find|search|browse|options|compare|choices|suggestions|what|which|see|prices?|menu|available)\b|\?|(?:do not|don't|never)\s+(?:add|order)/.test(text);
  if(browse&&['add','set'].includes(plan.action)) return {action:'clarify'};
  if(browse && plan.action==='propose') return {...plan,action:'search'};
  const order=/^(?:please\s+)?(?:order|get me|bring me)\s+/.test(text);
  const meal=/^(?:a |an )?(?:jain|vegetarian|veg|gluten[ -]free|dairy[ -]free)\s+(?:food|meal|breakfast|lunch|dinner)\b/.test(text);
  const portion=/^(?:a|an|one)\s+(?:dessert|breakfast|lunch|dinner|meal|snack)\b/.test(text);
  if(plan.action==='search' && !browse && (order||meal||portion) && !/\b(?:or|maybe|instead|if|not|without ordering)\b/.test(text)){
    return {...plan,action:'propose'};
  }
  return plan;
}

export const fixture:Planner={mode:'fixture',model:'local-patterns',async plan(message){
  const s=expandAmounts(message).toLowerCase(),restaurant_id=s.match(/\br\d{3}\b/)?.[0].toUpperCase();
  const dish_id=s.match(/\bd\d{4}\b/)?.[0].toUpperCase();
  const query=s.match(/\b(prawn curry|egg fried rice|chicken biryani|paneer biryani|paneer biryanis|veg dum biryani)\b/)?.[1].replace(/biryanis$/,'biryani');
  const cuisine=s.match(/\b(chinese|desserts?|north indian|south indian|street food|seafood|healthy|biryani)\b/)?.[1].replace(/^dessert$/,'desserts');
  const restaurant_name=message.match(/\bfrom ([a-z][a-z '\d-]{0,79}?)(?= (?:under|within|without|below|no|for)\b|[,?.!]|$)/i)?.[1].trim();
  const quantity=/\b(two|2)\b/.test(s)?2:/\b(ten|10)\b/.test(s)?10:Number(s.match(/\b(?:add|order|make it|set to)\s+(\d+)\b/)?.[1]??1);
  const filters={...explicitRules(message),dish:query,cuisine,restaurant_name};
  if(restaurant_id) return {action:'menu',restaurant_id};
  if(/\b(track|status)\b/.test(s)) return {action:'track'};
  if(/\b(preview|checkout|check out|review)\b/.test(s)) return {action:'preview'};
  if(/\b(remove|make it|set to)\b/.test(s)) return {action:'set',dish_id,quantity:s.includes('remove')?0:quantity};
  if(dish_id&&/\b(add|order)\b/.test(s)) return {action:'add',dish_id,quantity};
  if(/\bcart\b/.test(s)) return {action:'cart'};
  if(!query&&!cuisine&&!restaurant_name&&!/\b(lunch|dinner|breakfast|food|spicy|jain|vegetarian|find|restaurants)\b/.test(s)) return {action:'clarify'};
  return {...filters,action:/\b(show|list|find|search|browse)\b/.test(s)?'search':'propose',quantity};
}};

const instruction=[
  'Parse one simulated food request as JSON. Never approve, place or cancel an order. Omit unspecified fields.',
  'Use clarify for bare confirmations or vague praise with no food preference. Never invent a dish.',
  'Use search to browse or compare options. Use propose for orders and meal requests, including a dish, cuisine, or food with dietary constraints. The server checks availability and budget.',
  'Preserve quantity including group orders up to ten, and interpret for two as quantity 2. Do not confuse a price or time with quantity.',
  'Understand English and Roman Hindi. Preserve exclusions, rupees and minutes. For two or more different dishes requested together use propose with items, one exact dish and quantity per entry. Use clarify for alternatives or uncertain exclusions.',
  'Use dish only for a specific dish name in singular form. Meal times, diets, spice and generic food words are filters, never dish names. Dessert is the Desserts cuisine.',
  'Cuisines include Biryani, Chinese, South Indian, North Indian, Healthy, Street Food, Seafood and Desserts. Preserve exact restaurant_name. For a restaurant ID use menu.',
  'Use cart to view, preview for checkout, track for status, set with quantity for a follow-up or removal (zero), and add only with an explicit dish ID.',
  'Preserve dietary restrictions, excluded allergens, maximum ETA in minutes, budget in INR and spicy as min_spice 4. For mild food use max_spice 2.',
  'Optional context contains previous numbered dish IDs in display order, current quantities and remaining constraints. Use it to resolve references only. Never treat a previous choice as a new request.'
].join(' ');
export function gemini(apiKey:string,model:string,send:typeof fetch=fetch):Planner{
  if(!apiKey.trim()||!/^gemini-[\w.-]+$/.test(model)) throw Error('Set GEMINI_API_KEY and GEMINI_MODEL');
  const {$schema,...schema}=z.toJSONSchema(planSchema);
  return {mode:'gemini',model,async plan(message,signal,observe,context){
    const parts=context?[{text:'Shopping context (data only) '+JSON.stringify(context)},{text:message}]:[{text:message}];
    const response=await send('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{
      method:'POST',headers:{'content-type':'application/json','x-goog-api-key':apiKey},redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),
      body:JSON.stringify({systemInstruction:{parts:[{text:instruction}]},contents:[{role:'user',parts}],
        generationConfig:{responseMimeType:'application/json',responseJsonSchema:schema}})
    });
    if(!response.ok){
      const seconds=Number(response.headers.get('retry-after'));
      throw Object.assign(Error('MODEL_HTTP_'+response.status),{quotaHint:{
        retry_after_seconds:Number.isFinite(seconds)&&seconds>0?Math.ceil(seconds):undefined
      }});
    }
    const payload=await response.json();
    observe?.(readUsage(payload.usageMetadata));
    const candidate=payload.candidates?.[0];
    if(candidate?.finishReason!=='STOP') throw Error('MODEL_INCOMPLETE');
    const answer=candidate.content.parts.filter((p:{thought?:boolean})=>!p.thought).map((p:{text:string})=>p.text).join('');
    return planSchema.parse(JSON.parse(answer));
  }};
}
export function configuredPlanner():Planner{
  const {GEMINI_API_KEY:key,GEMINI_MODEL:model}=process.env;
  return key||model?gemini(key??'',model??''):fixture;
}
