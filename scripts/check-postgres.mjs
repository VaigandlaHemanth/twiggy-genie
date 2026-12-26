// Windows only. Run from the project with npm.cmd run check:postgres.
import {randomBytes,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {createReadStream,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import pg from 'pg';

const filename='postgresql-17.12-4-windows-x64-binaries.zip';
// https://get.enterprisedb.com/postgresql/postgresql-17.12-4-windows-x64-binaries.zip.sha256
const expected='a8cc32b7b87f849fe02f53a07a08f5f3fea1941bd607d347f1454e0502806a08';
const url='https://sbp.enterprisedb.com/getfile.jsp?fileid=1260827';
const system=join(process.env.SystemRoot,'System32');
const tmp=mkdtempSync(join(tmpdir(),'twiggy-pg-'));
const data=join(tmp,'cluster'), log=join(tmp,'server.log');
const bin=name=>join(tmp,'pgsql','bin',name+'.exe');
const env={...process.env};
for(const key of Object.keys(env)){
  if(/^(PG[A-Z_]+|DATABASE_URL|TEST_DATABASE_URL)$/i.test(key)) delete env[key];
}
function run(file,args,options={}){
  const child=spawnSync(file,args,{windowsHide:true,encoding:'utf8',env,timeout:120000,...options});
  if(child.error) throw child.error;
  if(child.status!==0) throw Error((child.stderr||child.stdout||file+' exited '+child.status).trim());
  return child.stdout;
}
async function extract(){
  const custom=process.argv[2];
  let archive=custom?resolve(custom):join(homedir(),'Downloads',filename);
  if(!custom&&!existsSync(archive)){
    console.log('Fetching the Windows PostgreSQL archive from EDB...');
    archive=join(tmp,filename);
    run(join(system,'curl.exe'),['--proto','=https','--proto-redir','=https','-fLsS',
      '--connect-timeout','15','--max-time','480','--output',archive,url],{timeout:490000});
  }
  const hash=createHash('sha256');
  for await(const bytes of createReadStream(archive)) hash.update(bytes);
  if(hash.digest('hex')!==expected) throw Error('EDB checksum mismatch. Nothing was extracted.');
  console.log('Verified the PostgreSQL 17.12 archive.');
  run(join(system,'tar.exe'),['-xf',archive,'-C',tmp,'pgsql/bin','pgsql/share','pgsql/lib']);
}
async function freePort(){
  const socket=createServer();
  await new Promise((ok,fail)=>socket.once('error',fail).listen(0,'127.0.0.1',ok));
  const port=socket.address().port;
  await new Promise((ok,fail)=>socket.close(e=>e?fail(e):ok()));
  return port;
}

let started=false;
try{
  await extract();
  const password=randomBytes(32).toString('hex');
  const pwfile=join(tmp,'init-password');
  writeFileSync(pwfile,password+'\n',{flag:'wx',mode:0o600});
  try{
    run(bin('initdb'),['-D',data,'-U','twiggy_test','--auth=scram-sha-256','--no-locale',
      '--encoding=UTF8','--pwfile='+pwfile,'--no-sync']);
  }finally{rmSync(pwfile,{force:true});}
  const port=await freePort();
  // Avoid inherited pipes keeping spawnSync open after pg_ctl exits on Windows.
  run(bin('pg_ctl'),['-D',data,'-l',log,'-o','-h 127.0.0.1 -p '+port,'-w','-t','40','start'],
    {stdio:'ignore',timeout:50000});
  started=true;
  const base='postgresql://twiggy_test:'+password+'@127.0.0.1:'+port+'/';
  const client=new pg.Client({connectionString:base+'postgres',connectionTimeoutMillis:5000});
  await client.connect();
  let version;
  try{
    version=(await client.query('SHOW server_version')).rows[0].server_version;
    if(!version.startsWith('17.12')) throw Error('Unexpected server version '+version);
    await client.query('CREATE DATABASE twiggy_verify');
  }finally{await client.end();}
  const git=(...args)=>spawnSync('git',args,{encoding:'utf8',windowsHide:true}).stdout?.trim();
  const revision=git('rev-parse','HEAD')||'unknown';
  const dirty=git('status','--porcelain')?' (working tree changed)':'';
  const title='Source '+revision+dirty+'\nPostgreSQL '+version+' on loopback, fresh test database, '+new Date().toISOString();
  console.log(title+'\nRunning npm test. The checkout, commerce tools and race suites use PostgreSQL.');
  const npm=process.env.npm_execpath||join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  const result=spawnSync(process.execPath,[npm,'test'],{encoding:'utf8',windowsHide:true,
    timeout:300000,env:{...env,TEST_DATABASE_URL:base+'twiggy_verify',NO_COLOR:'1'}});
  if(result.error) throw result.error;
  const output=(result.stdout+result.stderr).replaceAll(password,'[redacted]');
  mkdirSync('verification',{recursive:true});
  const report=join('verification','postgres-local.txt');
  writeFileSync(report,title+'\n'+output);
  console.log(output);
  if(result.status!==0||!/^# skipped 0\s*$/m.test(output)||
      (output.match(/^ok \d+ - real PostgreSQL:/gm)||[]).length<4)
    throw Error('Tests failed or races did not run. See '+report);
  console.log('All checkout races ran. Results saved in '+report);
}catch(e){
  console.error(e.message);
  if(!started&&existsSync(log)) console.error(readFileSync(log,'utf8').slice(-1200));
  process.exitCode=1;
}finally{
  if(started||existsSync(join(data,'postmaster.pid'))){
    run(bin('pg_ctl'),['-D',data,'-w','-t','40','-m','fast','stop']);
    console.log('Stopped the temporary PostgreSQL server.');
  }
  // Only the directory freshly created by this process can be removed.
  if(dirname(tmp)===resolve(tmpdir())&&!existsSync(join(data,'postmaster.pid'))){
    rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
}
