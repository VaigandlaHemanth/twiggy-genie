import type {Request} from 'express';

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
