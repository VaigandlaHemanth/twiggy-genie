import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {makeApp} from '../dist/src/app.js';
import {migrate,openDb} from '../dist/src/db.js';
import {seedCatalogue} from '../dist/src/catalogue.js';

const db=await openDb();
let server;
try{
  await migrate(db);
  await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  server=makeApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  const child=spawn(process.execPath,['scripts/mcp-check.mjs','http://127.0.0.1:'+server.address().port],{stdio:'inherit',windowsHide:true});
  const [code]=await once(child,'exit');
  if(code!==0) throw Error('Standalone SDK check failed');
}finally{
  server?.close();server?.closeAllConnections();await db.close();
}
