import {makeApp} from './app.js';
import {migrate,openDb} from './db.js';
import {seedCatalogue} from './catalogue.js';
import {configuredPlanner} from './planner.js';
import {hosting} from './hosting.js';
const config=hosting();
const db=await openDb(config.database,'./.twiggy-db');
try{
  await migrate(db);
  const stats=await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  const planner=configuredPlanner();
  const server=makeApp(db,undefined,planner,undefined,config.origin).listen(Number(process.env.PORT??3000),config.bind,()=>console.log('Twiggy Genie ready',stats,planner.mode,server.address()));
  for(const sig of ['SIGINT','SIGTERM'] as const) process.once(sig,()=>server.close(()=>void db.close()));
}catch(e){await db.close();throw e;}

