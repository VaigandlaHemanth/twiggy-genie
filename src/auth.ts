import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Db} from './db.js';
import {browserProfile,type Profile} from './catalogue.js';
export const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
export type Actor={id:string;profile_version?:number;profile:Profile;scope:'interactive'|'grader'};

export async function issueEvalToken(db:Db,p:Profile) {
  const token=randomBytes(32).toString('base64url');
  const approval_token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO eval_users(id,token_digest,profile,expires_at,approval_digest,scope) VALUES($1,$2,$3::jsonb,now()+interval '24 hours',$4,'interactive')",[randomUUID(),digest(token),JSON.stringify(p),digest(approval_token)]);
  return {token,approval_token};
}
export async function issueGraderToken(db:Db,p:Profile) {
  const token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO eval_users(id,token_digest,profile,expires_at,scope) VALUES($1,$2,$3::jsonb,now()+interval '2 hours','grader')",[randomUUID(),digest(token),JSON.stringify(p)]);
  return {token};
}
export async function identify(db:Db,header?:string,kind:'agent'|'approval'='agent'):Promise<Actor|null>{
  const match=header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  if(!match) return null;
  const clause=kind==='agent'?`token_digest=$1 AND NOT EXISTS (
    SELECT 1 FROM accounts WHERE user_id=eval_users.id AND (agent_until IS NULL OR agent_until<=now())
  )`:"approval_digest=$1 AND scope='interactive'";
  const [row]=await db.query<Actor>('SELECT id,profile,scope,profile_version FROM eval_users WHERE '+clause+' AND expires_at>now()',[digest(match[1])]);
  return row?{id:row.id,scope:row.scope,profile_version:row.profile_version,profile:browserProfile.parse(row.profile)}:null;
}
