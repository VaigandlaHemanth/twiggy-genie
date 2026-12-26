import type {Request} from 'express';
import {isIP} from 'node:net';

export function httpPolicy(env:NodeJS.ProcessEnv=process.env){
  const trusted=(env.TWIGGY_TRUSTED_PROXIES??'').split(',').map(s=>s.trim()).filter(Boolean);
  for(const subnet of trusted){
    const [ip,bits,extra]=subnet.split('/');
    const family=isIP(ip);
    if(!family||extra!==undefined||(bits!==undefined&&(!/^[1-9]\d*$/.test(bits)||Number(bits)>(family===4?32:128)))){
      throw Error('Expected explicit trusted proxy addresses or nonzero CIDR ranges');
    }
  }
  // Existing manually managed Round 2 services may not inherit render.yaml.
  // Keep the grader contract available there as well as in the local runner.
  const roundTwo=env.TWIGGY_HOSTED==='1'&&env.RENDER==='true';
  const grading=env.TWIGGY_ENABLE_EVAL_TOKEN===undefined
    ?env.NODE_ENV!=='production'||roundTwo:env.TWIGGY_ENABLE_EVAL_TOKEN==='1';
  return {trusted,grading};
}
export function requestSource(req:Request){
  // Express walks X-Forwarded-For right to left only through configured proxies.
  return req.ip&&isIP(req.ip)?req.ip:req.socket.remoteAddress??'unknown';
}

// Render terminates TLS. Pin the public origin independently of forwarded headers.
export function hosting(env:NodeJS.ProcessEnv=process.env){
  if(env.TWIGGY_HOSTED!=='1') return {bind:'127.0.0.1',origin:undefined,database:env.DATABASE_URL};
  const hostname=env.RENDER_EXTERNAL_HOSTNAME??'';
  if(env.NODE_ENV!=='production'||env.RENDER!=='true'||!/^[a-z0-9][a-z0-9-]*\.onrender\.com$/.test(hostname)){
    throw Error('Hosted mode requires production and the Render service hostname');
  }
  if(!env.GEMINI_API_KEY?.trim()||!env.GEMINI_MODEL?.trim()) throw Error('Missing hosted Gemini configuration');
  let url:URL;
  try {url=new URL(env.DATABASE_URL??'');}catch{throw Error('Missing or invalid Neon database configuration');}
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname.endsWith('.neon.tech')||
     !url.username||!url.password||url.pathname.length<2) throw Error('Expected a Neon connection URL');
  const dbParams=new URLSearchParams({sslmode:'verify-full'});
  if(url.searchParams.get('channel_binding')==='require') dbParams.set('channel_binding','require');
  url.search=dbParams.toString();
  return {bind:'0.0.0.0',origin:'https://'+hostname,database:url.toString()};
}

export function requestOrigin(req:Request):string{
  return req.app.locals.publicOrigin??(req.protocol+'://'+req.get('host'));
}
