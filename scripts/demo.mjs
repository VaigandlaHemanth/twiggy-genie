// Ephemeral local preview. No live model calls or hosted credentials.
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
  const server=app.listen(Number(process.env.DEMO_PORT??3100),'127.0.0.1',()=>{
    console.log('Open http://127.0.0.1:'+server.address().port+' in Chrome. Demo data resets on exit.');
  });
  for(const event of ['SIGINT','SIGTERM']) process.once(event,()=>server.close(()=>void db.close()));
}catch(err){await db.close();throw err;}
