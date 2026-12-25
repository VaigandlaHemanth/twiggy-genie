import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {request} from 'node:http';
import {hosting} from '../src/hosting.js';
import {makeApp} from '../src/app.js';
import {openDb,migrate} from '../src/db.js';

const host='twiggy-example.onrender.com';
const env={TWIGGY_HOSTED:'1',RENDER:'true',RENDER_EXTERNAL_HOSTNAME:host,NODE_ENV:'production',
  GEMINI_API_KEY:'mock',GEMINI_MODEL:'gemini-test',DATABASE_URL:'postgresql://demo:example@ep-test.neon.tech/demo?sslmode=require'};
test('hosted mode requires a Render hostname, Neon and Gemini, with loopback by default',()=>{
  assert.equal(hosting({}).bind,'127.0.0.1');
  const config=hosting(env);
  assert.equal(config.bind,'0.0.0.0');
  assert.equal(config.origin,'https://'+host);
  assert.equal(new URL(config.database!).searchParams.get('sslmode'),'verify-full');
  for(const key of Object.keys(env).filter(k=>k!=='TWIGGY_HOSTED')){
    assert.throws(()=>hosting({...env,[key]:''}));
  }
  assert.throws(()=>hosting({...env,RENDER_EXTERNAL_HOSTNAME:host+'.invalid'}));
});
test('Render HTTP ingress uses the pinned HTTPS origin for signup and chat',async t=>{
  const db=await openDb();await migrate(db);
  const server=makeApp(db,undefined,undefined,undefined,hosting(env).origin).listen(0,'127.0.0.1');
  t.after(async()=>{server.close();server.closeAllConnections();await db.close();});
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  function call(path:string,body?:object,origin='https://'+host,hostname=host,cookie=''){
    return new Promise<{status:number,cookie:string,text:string}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',
        headers:{host:hostname,origin,cookie,'content-type':'application/json'}},res=>{
        let text='';res.on('data',c=>text+=c);
        res.on('end',()=>resolve({text,status:res.statusCode!,cookie:res.headers['set-cookie']?.[0]?.split(';')[0]??''}));
      });
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
  }
  assert.equal((await call('/healthz')).status,200);
  assert.equal((await call('/healthz',undefined,undefined,'localhost')).status,403);
  const profile={diet:'veg',allergens:[],city:'Delhi',budget:500};
  assert.equal((await call('/api/browser/signup',profile,'http://'+host)).status,403);
  const signup=await call('/api/browser/signup',{profile,email:'host@example.test',
    password:'demo hosting sample',address:'42 Demo Street'});
  assert.equal(signup.status,201);
  const chat=await call('/api/chat',{message:'my cart'},undefined,host,signup.cookie);
  assert.equal(chat.status,200);assert.match(chat.text,/turn_end/);
});
