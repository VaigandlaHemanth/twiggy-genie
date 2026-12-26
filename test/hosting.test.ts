import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {request} from 'node:http';
import {hosting,httpPolicy} from '../src/hosting.js';
import {makeApp} from '../src/app.js';
import {openDb,migrate} from '../src/db.js';

const host='twiggy-example.onrender.com';
const env={TWIGGY_HOSTED:'1',RENDER:'true',RENDER_EXTERNAL_HOSTNAME:host,NODE_ENV:'production',
  GEMINI_API_KEY:'mock',GEMINI_MODEL:'gemini-test',DATABASE_URL:'postgresql://demo:example@ep-test.neon.tech/demo?sslmode=require'};
test('Round 2 hosted mode keeps grader access and broad proxy trust is rejected',()=>{
  assert.equal(httpPolicy({NODE_ENV:'production'}).grading,false);
  assert.equal(httpPolicy({NODE_ENV:'production',TWIGGY_ENABLE_EVAL_TOKEN:'1'}).grading,true);
  assert.equal(httpPolicy(env).grading,true);
  assert.equal(httpPolicy({...env,TWIGGY_ENABLE_EVAL_TOKEN:'0'}).grading,false);
  assert.deepEqual(httpPolicy({TWIGGY_TRUSTED_PROXIES:'127.0.0.1, ::1'}).trusted,['127.0.0.1','::1']);
  for(const value of ['true','1','0.0.0.0/0','::/0','10.0.0.0/33']) assert.throws(()=>httpPolicy({TWIGGY_TRUSTED_PROXIES:value}));
});
test('Grader route respects the switch and separates clients only through trusted peers',async t=>{
  const db=await openDb();await migrate(db);t.after(async()=>db.close());
  const run=async(grading:boolean,trusted:string[])=>{
    const app=makeApp(db,{seconds:600,perSource:1,total:10},undefined,undefined,hosting(env).origin,undefined,{grading,trusted});
    const s=app.listen(0,'127.0.0.1');await once(s,'listening');
    t.after(()=>{s.closeAllConnections();s.close();});
    const port=(s.address() as {port:number}).port;
    return (ip:string)=>new Promise<number>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path:'/api/eval/token',method:'POST',
        headers:{host,'x-forwarded-for':ip,'content-type':'application/json'}},res=>{res.resume();resolve(res.statusCode!);});
      req.on('error',reject);req.end(JSON.stringify({city:'Delhi',diet:'veg',budget:300,allergens:[]}));
    });
  };
  const disabled=await run(false,[]);assert.equal(await disabled('192.0.2.1'),404);
  const direct=await run(true,[]);assert.equal(await direct('192.0.2.1'),201);assert.equal(await direct('192.0.2.2'),429);
  const proxy=await run(true,['127.0.0.1']);
  assert.equal(await proxy('192.0.2.1'),201);assert.equal(await proxy('192.0.2.1'),429);assert.equal(await proxy('192.0.2.2'),201);
});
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
  const server=makeApp(db,undefined,undefined,undefined,hosting(env).origin,undefined,httpPolicy(env)).listen(0,'127.0.0.1');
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
  const grader=await call('/api/eval/token',profile);
  assert.equal(grader.status,201);
  assert.deepEqual(Object.keys(JSON.parse(grader.text)),['token']);
  assert.equal(grader.cookie,'');
  const guest=await call('/api/browser/demo',{});
  assert.equal(guest.status,201);
  assert.match(guest.cookie,/^twiggy_session=/);
  assert.equal((await call('/api/browser/me',undefined,undefined,host,guest.cookie)).status,200);
  assert.equal((await call('/api/browser/signup',profile,'http://'+host)).status,403);
  const signup=await call('/api/browser/signup',{profile,email:'host@example.test',
    password:'demo hosting sample',address:'42 Demo Street'});
  assert.equal(signup.status,201);
  const chat=await call('/api/chat',{message:'my cart'},undefined,host,signup.cookie);
  assert.equal(chat.status,200);assert.match(chat.text,/turn_end/);
});
