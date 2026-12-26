import {randomUUID} from 'node:crypto';
import express from 'express';
import {z} from 'zod';
import type {Db} from './db.js';
import {city} from './catalogue.js';

const line=(min:number,max:number)=>z.string().trim().min(min).max(max).regex(/^[^\r\n\x00]*$/);
export const addressLine=line(3,120);
export const displayName=line(0,40);
const change=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),city,address:addressLine,label:line(1,28)}).strict(),
  z.object({action:z.literal('remove'),id:z.uuid()}).strict(),
  z.object({action:z.literal('favourite'),restaurant_id:z.string().regex(/^R\d{3}$/),enabled:z.boolean()}).strict()
]);

async function readSaved(db:Db,user:string){
  const addresses=await db.query('SELECT id,label,city,address FROM saved_places WHERE user_id=$1 ORDER BY label,city,address',[user]);
  const favourites=await db.query(`SELECT r.id,r.body->>'name' AS name,r.city,r.body->>'cuisine' AS cuisine
    FROM favourite_restaurants f JOIN restaurants r ON f.restaurant_id=r.id
    WHERE f.user_id=$1 ORDER BY r.city,r.id`,[user]);
  return {addresses,favourites};
}

// Mounted after browser authentication and same-origin checks. A saved place is
// applied through the normal profile editor so it invalidates open receipts.
export function savedRoutes(db:Db){
  const router=express.Router();
  router.get('/',async(_req,res)=>{res.json(await readSaved(db,res.locals.actor.id));});
  router.post('/',async(req,res)=>{
    const parsed=change.safeParse(req.body);
    if(!parsed.success){res.status(400).json({error:'INVALID_ACTION'});return;}
    const data=parsed.data,user=res.locals.actor.id;
    if(data.action==='save'){
      await db.query(`INSERT INTO saved_places(id,user_id,label,city,address) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(user_id,city,address) DO UPDATE SET label=excluded.label`,
        [randomUUID(),user,data.label,data.city,data.address]);
    }else if(data.action==='remove'){
      await db.query('DELETE FROM saved_places WHERE id=$1 AND user_id=$2',[data.id,user]);
    }else if(data.enabled){
      await db.query(`INSERT INTO favourite_restaurants(user_id,restaurant_id)
        SELECT $1,id FROM restaurants WHERE id=$2 AND city=$3 ON CONFLICT DO NOTHING`,
        [user,data.restaurant_id,res.locals.actor.profile.city]);
    }else{
      await db.query('DELETE FROM favourite_restaurants WHERE user_id=$1 AND restaurant_id=$2',[user,data.restaurant_id]);
    }
    res.json(await readSaved(db,user));
  });
  return router;
}
