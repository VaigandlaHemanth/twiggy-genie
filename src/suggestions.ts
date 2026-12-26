import type {Actor} from './auth.js';
import type {Db} from './db.js';
import {cityAnchors,searchRestaurants,tighten,type Profile} from './catalogue.js';
import {loadCart,viewCart} from './commerce.js';
import {z} from 'zod';

const conditions=z.object({temperature_2m:z.number().finite(),weather_code:z.number().int()});
type Conditions=z.infer<typeof conditions>;
const localHour=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'});

export function weatherClient(send:typeof fetch=fetch,clock=Date.now){
  const cache=new Map<string,{until:number;value:Promise<Conditions|undefined>}>();
  return (city:Profile['city'])=>{
    const prior=cache.get(city);
    if(prior&&prior.until>clock()) return prior.value;
    const [lat,lon]=cityAnchors[city];
    const url='https://api.open-meteo.com/v1/forecast?latitude='+lat+'&longitude='+lon+'&current=temperature_2m,weather_code';
    const value=send(url,{signal:AbortSignal.timeout(1500),redirect:'error'})
      .then(async r=>r.ok?conditions.safeParse((await r.json()).current).data:undefined)
      .catch(()=>undefined);
    const entry={until:clock()+1200000,value};
    cache.set(city,entry);
    void value.then(data=>{if(!data) entry.until=clock()+30000;});
    return value;
  };
}
const currentWeather=weatherClient();

export function mealPeriod(date:Date){
  const hour=Number(localHour.format(date));
  if(hour>=5&&hour<11) return {name:'Breakfast',match:/idli|dosa|upma|poha|paratha|toast/i};
  if(hour>=11&&hour<16) return {name:'Lunch',match:/biryani|thali|rice|dal|bowl/i};
  if(hour>=16&&hour<19) return {name:'Snack time',match:/chaat|roll|samosa|sandwich|puri|vada/i};
  return {name:'Dinner',match:/curry|roti|biryani|noodle|dal|paneer/i};
}
export async function suggestions(db:Db,actor:Actor,weather:boolean,date=new Date(),lookup=currentWeather){
  const cart=await loadCart(db,actor.id);
  const p=tighten(actor.profile,cart.restrictions);
  const {name,match}=mealPeriod(date);
  const [result,now,current]=await Promise.all([
    searchRestaurants(db,p,{limit:20}),weather?lookup(p.city):undefined,viewCart(db,actor)
  ]);
  const quote='quote' in current?current.quote:undefined;
  const remaining=Math.round(p.budget*100)-(quote?.total_paise??0);
  const rain=now&&now.weather_code>=51;
  const hot=now&&now.temperature_2m>=32;
  const picks=result.restaurants.flatMap(r=>r.dishes.flatMap(d=>{
    if(cart.restaurant_id&&(cart.restaurant_id!==r.id||!quote)) return [];
    if(d.price_paise>remaining || cart.items[d.id]>=10) return [];
    const comfort=rain&&/soup|pakora|samosa|curry|rasam/i.test(d.name);
    const cooling=!rain&&hot&&/lassi|salad|ice cream|curd|juice/i.test(d.name);
    const timely=match.test(d.name);
    return [{restaurant:r.name,restaurant_id:r.id,dish:d,
      reason:comfort?'Warm pick for wet weather':cooling?'Cooling pick for a hot day':timely?name+' pick':'Quick delivery',
      score:Number(timely)*3+Number(Boolean(comfort||cooling))*5+d.rating-d.eta_minutes/100}];
  })).sort((a,b)=>b.score-a.score).slice(0,3);
  return {period:name,picks,temperature:now?.temperature_2m};
}
