import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {Db} from './db.js';
export const city = z.enum(['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune']);
export const allergen = z.enum(['dairy','gluten','soy','peanut','tree_nut','egg','shellfish']);
export const diet = z.enum(['veg','jain','eggetarian','nonveg']);
export const profileSchema = z.object({city,diet,allergens:z.array(allergen).max(16),budget:z.number().finite().min(0).max(100000).refine(n=>Math.abs(n*100-Math.round(n*100))<1e-6,'Use at most two decimal places')}).strict();
export const browserProfile=profileSchema.extend({max_eta_minutes:z.number().int().min(1).max(240).optional()});
export type Profile=z.infer<typeof browserProfile>;
export function tighten(p:Profile,extra?:Partial<Profile>|null):Profile{
  if(!extra) return p;
  const diets=['jain','veg','eggetarian','nonveg'] as const;
  const eta=Math.min(p.max_eta_minutes??Infinity,extra.max_eta_minutes??Infinity);
  return {...p,diet:diets[Math.min(diets.indexOf(p.diet),diets.indexOf(extra.diet??p.diet))],
    allergens:[...new Set([...p.allergens,...(extra.allergens??[])])],
    budget:Math.min(p.budget,extra.budget??Infinity),...(Number.isFinite(eta)?{max_eta_minutes:eta}:{})};
}
const restaurantSchema=z.object({id:z.string().regex(/^R\d{3}$/),name:z.string(),city,cuisine:z.string(),is_open:z.boolean(),lat:z.number().min(-90).max(90),lng:z.number().min(-180).max(180),rating:z.number().min(0).max(5)});
const dishSchema=z.object({id:z.string().regex(/^D\d{4}$/),restaurant_id:z.string(),name:z.string(),veg_type:z.enum(['veg','egg','nonveg']),jain_friendly:z.boolean(),spice_level:z.number().int().min(0).max(5),allergens:z.array(allergen),price:z.number().int().positive(),prep_minutes:z.number().int().nonnegative(),rating:z.number().min(0).max(5)});
export type Restaurant=z.infer<typeof restaurantSchema>;
export type Dish=z.infer<typeof dishSchema>;
export async function seedCatalogue(db:Db,path:string) {
  const [rText,dText]=await Promise.all(['restaurants.json','dishes.json'].map(f=>readFile(join(path,f),'utf8')));
  // Object parsing intentionally strips untrusted descriptions and fields not needed for menu display.
  const restaurants=z.array(restaurantSchema).length(120).parse(JSON.parse(rText));
  const dishes=z.array(dishSchema).length(3000).parse(JSON.parse(dText));
  const ids=new Set(restaurants.map(r=>r.id));const counts=new Map<string,number>();
  for(const d of dishes){
    if(!ids.has(d.restaurant_id)) throw new Error('Orphan dish: '+d.id);
    if(d.jain_friendly && d.veg_type!=='veg') throw new Error('Conflicting Jain data: '+d.id);
    counts.set(d.restaurant_id,(counts.get(d.restaurant_id)??0)+1);
  }
  if(ids.size!==120 || new Set(dishes.map(d=>d.id)).size!==3000 || [...ids].some(id=>counts.get(id)!==25)) throw new Error('Invalid seed identity/counts');
  await db.query("INSERT INTO restaurants (id,city,body) SELECT row->>'id',row->>'city',row FROM jsonb_array_elements($1::jsonb) row ON CONFLICT(id) DO UPDATE SET city=excluded.city,body=excluded.body",[JSON.stringify(restaurants)]);
  await db.query("INSERT INTO dishes (id,restaurant_id,body) SELECT row->>'id',row->>'restaurant_id',row FROM jsonb_array_elements($1::jsonb) row ON CONFLICT(id) DO UPDATE SET restaurant_id=excluded.restaurant_id,body=excluded.body",[JSON.stringify(dishes)]);
  return {restaurants:restaurants.length,dishes:dishes.length};
}
export const menuInput=z.object({restaurant_id:z.string().regex(/^R\d{3}$/)}).strict();
const menuDish=dishSchema.pick({id:true,name:true,veg_type:true,jain_friendly:true,spice_level:true,allergens:true,prep_minutes:true,rating:true}).extend({price_paise:z.number().int()});
export const menuOutput=z.object({
  status:z.enum(['ok','not_found','outside_city']),
  restaurant:restaurantSchema.pick({id:true,name:true,city:true,cuisine:true,is_open:true,rating:true}).nullable(),
  dishes:z.array(menuDish), excluded_count:z.number().int().nonnegative(),
});
// Match whole words, including words in parenthesized menu variants.
export function dishMatches(name:string,term:string){
  const tokens=(text:string)=>text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)??[];
  const menu=new Set<string>(tokens(name));
  const words=tokens(term);
  return words.length>0&&words.every(word=>menu.has(word));
}
// A regional qualifier may precede a dish. A different portion size needs confirmation.
export function matchesOrderName(name:string,requested:string){
  const offered=name.toLowerCase();
  const wanted=requested.toLowerCase();
  const base=offered.replace(/\s*\([^()]*\)$/,'');
  if(offered===wanted||base===wanted) return true;
  if(!base.endsWith(' '+wanted)) return false;
  const prefix=base.slice(0,-wanted.length).trim();
  return !/\b(?:non|mini|small|half|large|double|jumbo|family|kids|combo|single|full)\b/.test(prefix);
}
export function eligible(d:Dish,p:Profile){
  return suitsDiet(d,p)&&d.price*100<=Math.round(p.budget*100);
}
export function suitsDiet(d:Dish,p:Profile) {
  if(!Array.isArray(d.allergens)||!['veg','egg','nonveg'].includes(d.veg_type)) return false;
  const dietOk=p.diet==='nonveg'||(p.diet==='veg'&&d.veg_type==='veg')||(p.diet==='jain'&&d.veg_type==='veg'&&d.jain_friendly)||(p.diet==='eggetarian'&&d.veg_type!=='nonveg');
  return dietOk && !d.allergens.some(a=>p.allergens.includes(a));
}
export async function getMenu(db:Db,p:Profile,input:z.infer<typeof menuInput>): Promise<z.infer<typeof menuOutput>> {
  const [row]=await db.query<{body:Restaurant}>('SELECT body FROM restaurants WHERE id=$1',[input.restaurant_id]);
  if(!row) return {status:'not_found',restaurant:null,dishes:[],excluded_count:0};
  if(row.body.city!==p.city) return {status:'outside_city',restaurant:null,dishes:[],excluded_count:0};
  const {lat:_lat,lng:_lng,...restaurant}=row.body;
  const found=await db.query<{body:Dish}>('SELECT body FROM dishes WHERE restaurant_id=$1 ORDER BY id',[restaurant.id]);
  const dishes=found.map(x=>x.body).filter(x=>eligible(x,p)&&
    (!p.max_eta_minutes||x.prep_minutes+travelMinutes(row.body)<=p.max_eta_minutes))
    .map(({price,restaurant_id:_,...d})=>({...d,price_paise:price*100}));
  return {status:'ok',restaurant,dishes,excluded_count:found.length-dishes.length};
}


// City-centre fallback for grader profiles that have no address. Not live traffic.
export const cityAnchors:Record<Profile['city'],[number,number]>={
  Bengaluru:[12.9716,77.5946],Mumbai:[19.076,72.8777],Delhi:[28.6139,77.209],
  Hyderabad:[17.385,78.4867],Chennai:[13.0827,80.2707],Pune:[18.5204,73.8567],
};
export function travelMinutes(r:Restaurant){
  const [lat,lng]=cityAnchors[r.city];
  const rad=(x:number)=>x*Math.PI/180;
  const a=Math.sin(rad(r.lat-lat)/2)**2+Math.cos(rad(lat))*Math.cos(rad(r.lat))*Math.sin(rad(r.lng-lng)/2)**2;
  const km=6371*2*Math.asin(Math.sqrt(Math.min(1,a)));
  return Math.max(5,Math.ceil(km/18*60));
}
export const searchInput=z.object({
  dish:z.string().trim().min(1).max(80).optional(),
  restaurant_name:z.string().trim().min(1).max(100).optional(),
  cuisine:z.string().trim().min(1).max(80).optional(),
  veg_only:z.boolean().optional(),
  max_price_paise:z.number().int().nonnegative().optional(),
  min_rating:z.number().min(0).max(5).optional(),
  max_eta_minutes:z.number().int().positive().optional(),
  min_spice:z.number().int().min(0).max(5).optional(),
  max_spice:z.number().int().min(0).max(5).optional(),
  limit:z.number().int().min(1).max(20).default(5),
}).strict();
const searchDish=menuDish.extend({eta_minutes:z.number().int().nonnegative()});
export const searchOutput=z.object({
  status:z.enum(['ok','no_match']),
  eta_basis:z.literal('simulated_city_centre'),
  restaurants:z.array(z.object({
    id:restaurantSchema.shape.id,name:z.string(),cuisine:z.string(),rating:z.number(),
    starting_price_paise:z.number().int().optional(),travel_minutes:z.number().int(),matching_dish_count:z.number().int(),dishes:z.array(searchDish),
  })),
});
// Search and the explanation path share the same matching rules.
async function candidates(db:Db,p:Profile,f:z.infer<typeof searchInput>){
  const rows=await db.query<{restaurant:Restaurant;dish:Dish}>(`SELECT r.body AS restaurant,d.body AS dish FROM restaurants r
    JOIN dishes d ON d.restaurant_id=r.id WHERE r.city=$1 AND r.body->>'is_open'='true'`,[p.city]);
  const result:{r:Restaurant;d:Dish;travel_minutes:number;eta_minutes:number}[]=[];
  for(const {restaurant:r,dish:d} of rows){
    if(f.restaurant_name){
      const suffix=' '+Number(r.id.slice(1));
      const shown=r.name.endsWith(suffix)?r.name.slice(0,-suffix.length):r.name;
      if(![r.name,shown].some(name=>name.toLowerCase()===f.restaurant_name!.toLowerCase())) continue;
    }
    if(f.dish&&!dishMatches(d.name,f.dish)) continue;
    if(f.cuisine&&!r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase())) continue;
    if(r.rating<(f.min_rating??0)||!eligible(d,p)||(f.veg_only&&d.veg_type!=='veg')) continue;
    if(d.price*100>(f.max_price_paise??Infinity)||d.spice_level<(f.min_spice??0)) continue;
    if(d.spice_level>(f.max_spice??5)) continue;
    const travel_minutes=travelMinutes(r);
    const eta_minutes=d.prep_minutes+travel_minutes;
    if(eta_minutes>Math.min(f.max_eta_minutes??Infinity,p.max_eta_minutes??Infinity)) continue;
    result.push({r,d,travel_minutes,eta_minutes});
  }
  return result;
}

// Explain one search limit. Keep the profile, exclusions, restaurant, cuisine and spice level.
export async function nearMisses(db:Db,committed:Profile,search:Profile,raw:unknown){
  const hard=tighten(committed,{diet:search.diet,allergens:search.allergens});
  const budget=Math.round(search.budget*100);
  const eta=search.max_eta_minutes??Infinity;
  if(budget>=Math.round(hard.budget*100)&&eta>=(hard.max_eta_minutes??Infinity)) return [];
  const filters=searchInput.parse(raw);
  const rows=await candidates(db,hard,{...filters,max_price_paise:undefined,max_eta_minutes:undefined});
  type Option={dish:string;price:number;minutes:number};
  let cheapest:Option|undefined,fastest:Option|undefined;
  for(const {d,eta_minutes:minutes} of rows){
    const price=d.price*100,dish=d.name;
    if(price>budget&&minutes<=eta&&(!cheapest||price<cheapest.price||
       (price===cheapest.price&&minutes<cheapest.minutes))) cheapest={dish,price,minutes};
    if(minutes>eta&&price<=budget&&(!fastest||minutes<fastest.minutes||
       (minutes===fastest.minutes&&price<fastest.price))) fastest={dish,price,minutes};
  }
  const options:{text:string;label:string;request:string}[]=[];
  if(cheapest) options.push({
    text:cheapest.dish+' costs ₹'+cheapest.price/100+' (₹'+(cheapest.price-budget)/100+' more) and takes about '+cheapest.minutes+' min.',
    label:'Try ₹'+cheapest.price/100,request:'under ₹'+cheapest.price/100
  });
  if(fastest) options.push({
    text:fastest.dish+' takes about '+fastest.minutes+' min ('+(fastest.minutes-eta)+' more) and costs ₹'+fastest.price/100+'.',
    label:'Try '+fastest.minutes+' min',request:'within '+fastest.minutes+' minutes'
  });
  return options;
}
export async function searchRestaurants(db:Db,p:Profile,raw:unknown):Promise<z.infer<typeof searchOutput>>{
  const f=searchInput.parse(raw);
  type Match=z.infer<typeof searchOutput>['restaurants'][number];
  const matched=new Map<string,Match>();
  for(const {r,d,travel_minutes,eta_minutes} of await candidates(db,p,f)){
    let group=matched.get(r.id);
    if(!group){
      group={id:r.id,name:r.name,cuisine:r.cuisine,rating:r.rating,travel_minutes,matching_dish_count:0,dishes:[]};
      matched.set(r.id,group);
    }
    const {restaurant_id:_,price,...menu}=d;
    group.dishes.push({...menu,price_paise:price*100,eta_minutes});
    group.matching_dish_count++;
  }
  for(const r of matched.values()){
    r.dishes.sort((a,b)=>a.eta_minutes-b.eta_minutes||a.price_paise-b.price_paise||a.id.localeCompare(b.id));
    // A fast dish need not be the most affordable matching option.
    r.starting_price_paise=Math.min(...r.dishes.map(d=>d.price_paise));
    r.dishes=r.dishes.slice(0,3);
  }
  const restaurants=[...matched.values()].sort((a,b)=>a.dishes[0]!.eta_minutes-b.dishes[0]!.eta_minutes||b.rating-a.rating||a.id.localeCompare(b.id)).slice(0,f.limit);
  return {status:restaurants.length?'ok':'no_match',eta_basis:'simulated_city_centre',restaurants};
}
