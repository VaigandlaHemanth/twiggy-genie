import {makeApp} from './app.js';
import {migrate,openDb} from './db.js';
import {seedCatalogue} from './catalogue.js';
import {configuredPlanner} from './planner.js';
const db=await openDb(process.env.DATABASE_URL,'./.twiggy-db');
try{
  await migrate(db);
  const stats=await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  const planner=configuredPlanner();
  const server=makeApp(db,undefined,planner).listen(Number(process.env.PORT??3000),'127.0.0.1',()=>console.log('Twiggy Genie ready',stats,planner.mode,server.address()));
  for(const sig of ['SIGINT','SIGTERM'] as const) process.once(sig,()=>server.close(()=>void db.close()));
}catch(e){await db.close();throw e;}

