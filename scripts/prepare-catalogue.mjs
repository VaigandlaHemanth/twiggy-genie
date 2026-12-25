import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Private build input. Only the two catalogue tables are needed by the server.
const expected='c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f';
async function download(){
  try{
    const url=new URL(process.env.TWIGGY_DATA_URL);
    if(url.protocol!=='https:'||url.username||url.password) throw Error();
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(60000)});
    if(!response.ok) throw Error();
    const parts=[];
    let length=0;
    for await(const part of response.body){
      length+=part.length;
      if(length>16*1024*1024) throw Error();
      parts.push(part);
    }
    return Buffer.concat(parts);
  }catch{throw Error('Cannot retrieve the v1 archive. Check the private TWIGGY_DATA_URL setting.');}
}
const archive=process.argv[2]?await readFile(process.argv[2]):await download();
if(createHash('sha256').update(archive).digest('hex')!==expected) throw Error('Unexpected catalogue checksum');
const temp=await mkdtemp(join(tmpdir(),'twiggy-build-'));
try{
  const zip=join(temp,'source.zip');
  await writeFile(zip,archive,{mode:0o600});
  const dest='dist/catalogue';
  await mkdir(dest,{recursive:true});
  for(const [file,size] of [['restaurants.json',120],['dishes.json',3000]]){
    const entry='twiggy_genie_v1/'+file;
    const opts={maxBuffer:16*1024*1024,windowsHide:true};
    const bytes=process.platform==='win32'?execFileSync('tar.exe',['-xOf',zip,entry],opts):
      execFileSync('unzip',['-p',zip,entry],opts);
    const rows=JSON.parse(bytes.toString('utf8'));
    if(!Array.isArray(rows)||rows.length!==size) throw Error('Invalid catalogue size');
    await writeFile(join(dest,file),bytes,{mode:0o600});
  }
  console.log('Verified v1 catalogue for server use.');
}finally{await rm(temp,{recursive:true,force:true});}
