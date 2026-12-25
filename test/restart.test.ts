import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeApp} from '../src/app.js';
import {migrate,openDb} from '../src/db.js';

test('a local account can sign back in after the disk database is reopened',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'twiggy-restart-'));
  async function request(action:string,data:object){
    const db=await openDb(undefined,dir);
    const server=makeApp(db).listen(0,'127.0.0.1');
    try{
      await once(server,'listening');await migrate(db);
      const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
      const response=await fetch(origin+'/api/browser/'+action,{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
      assert(response.ok);return await response.json();
    }finally{server.close();server.closeAllConnections();await db.close();}
  }
  try{
    const profile={city:'Pune',diet:'jain',allergens:['soy'],budget:600};
    const login={email:'restart@example.test',password:'testing a restart'};
    await request('signup',{profile,...login,address:'42 Demo Street'});
    assert.deepEqual((await request('login',login)).profile,profile);
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:3});}
});
