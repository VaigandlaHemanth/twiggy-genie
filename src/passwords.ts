import {randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';

export const credentials=z.object({
  email:z.string().trim().max(254).toLowerCase().pipe(z.email()),
  password:z.string().min(12).max(128).refine(s=>s.trim().length>=12),
}).strict();

// A versioned format lets us change the work factor without invalidating stored logins.
const version='scrypt-v1';
function derive(password:string,salt:Buffer){
  return new Promise<Buffer>((resolve,reject)=>{
    scrypt(password,salt,32,{N:32768,r:8,p:3,maxmem:48*1024*1024},
      (error,key)=>error?reject(error):resolve(key));
  });
}
export async function hashPassword(password:string){
  const salt=randomBytes(16);
  const key=await derive(password,salt);
  return [version,salt.toString('hex'),key.toString('hex')].join('$');
}
export async function matchesPassword(password:string,stored?:string){
  const [scheme,salt,hash]=(stored??'').split('$');
  const valid=scheme===version&&/^[a-f0-9]{32}$/.test(salt)&&/^[a-f0-9]{64}$/.test(hash);
  // Run the same expensive step for an unknown email.
  const actual=await derive(password,valid?Buffer.from(salt,'hex'):randomBytes(16));
  return valid&&timingSafeEqual(actual,Buffer.from(hash,'hex'));
}
