import {createHash} from 'node:crypto';
import type {Db} from './db.js';
export type TokenLimits={seconds:number;perSource:number;total:number};
export const defaultTokenLimits:TokenLimits={seconds:600,perSource:60,total:300};
export type ChatLimits={perAccount:number;perMinute:number;perDay:number};
export const defaultChatLimits:ChatLimits={perAccount:4,perMinute:10,perDay:300};
export async function reserveTokenSlot(db:Db,source:string,limits:TokenLimits,now=Date.now()){
  const epoch=Math.floor(now/1000), start=epoch-(epoch%limits.seconds);
  const retryAfter=start+limits.seconds-epoch;
  const key='source:'+createHash('sha256').update(source).digest('hex');
  await db.query("DELETE FROM eval_token_windows WHERE start_s < $1 AND (bucket='global' OR bucket LIKE 'source:%')",[start-limits.seconds*2]);
  if(!await reserve(db,start,key,limits.perSource)) return {allowed:false,retryAfter};
  return {allowed:await reserve(db,start,'global',limits.total),retryAfter};
}

async function reserve(db:Db,start:number,bucket:string,max:number){
  return !!(await db.query<{count:number}>(`
    INSERT INTO eval_token_windows(bucket,start_s,count) VALUES($1,$2,1)
    ON CONFLICT (bucket,start_s)
    DO UPDATE SET count=eval_token_windows.count+1
    WHERE eval_token_windows.count<$3
    RETURNING count
  `,[bucket,start,max]))[0];
}

export async function allowTraffic(db:Db,user:string){
  const minute=Math.floor(Date.now()/60000)*60;
  await db.query("DELETE FROM eval_token_windows WHERE start_s<$1 AND bucket LIKE 'traffic:%'",[minute-120]);
  return reserve(db,minute,'traffic:'+user,30);
}

// Shared across processes. Failed submissions still consume earlier reservations.
export async function reserveChatSlot(db:Db,account:string,limits:ChatLimits,now=Date.now()){
  const epoch=Math.floor(now/1000), minute=epoch-epoch%60, day=epoch-epoch%86400;
  const key='chat:account:'+createHash('sha256').update(account).digest('hex');
  await db.query("DELETE FROM eval_token_windows WHERE start_s < $1 AND bucket LIKE 'chat:%'",[day-86400]);
  if(!await reserve(db,minute,key,limits.perAccount) ||
     !await reserve(db,minute,'chat:minute',limits.perMinute)){
    return {allowed:false,retryAfter:minute+60-epoch};
  }
  return {allowed:await reserve(db,day,'chat:day',limits.perDay),retryAfter:day+86400-epoch};
}
