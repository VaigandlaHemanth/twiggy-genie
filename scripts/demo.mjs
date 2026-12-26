// Ephemeral local preview. No live model calls or hosted credentials.
import {once} from 'node:events';
import {makeApp} from '../dist/src/app.js';
import {openDb,migrate} from '../dist/src/db.js';
import {seedCatalogue} from '../dist/src/catalogue.js';
import {fixture} from '../dist/src/planner.js';

const db=await openDb();
try{
  await migrate(db);
  await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  const app=makeApp(db,undefined,fixture,undefined,undefined,{
    voice:true,groups:true,weather:process.env.TWIGGY_WEATHER==='1'
  });
  const port=Number(process.env.DEMO_PORT??3100);
  const server=app.listen(port,'127.0.0.1');
  try{await once(server,'listening');}
  catch(error){
    if(error.code!=='EADDRINUSE') throw error;
    throw new Error('Port '+port+' is already in use. Stop the previous demo or set DEMO_PORT to a free port.');
  }
  if(process.send) process.send({port:server.address().port});
  else console.log('Open http://127.0.0.1:'+server.address().port+' in Chrome. Demo data resets on exit.');
  for(const event of ['SIGINT','SIGTERM']) process.once(event,()=>server.close(()=>void db.close()));
}catch(err){await db.close();throw err;}
