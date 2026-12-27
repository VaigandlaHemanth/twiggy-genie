// Start both demos on OS-assigned loopback ports. Only announce a verified pair.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';

const children=new Set();
let stopping=false;
function stop(code=0){
  if(stopping) return;
  stopping=true;
  process.exitCode=code;
  for(const child of children) child.kill();
}
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>stop());

async function launch(file,args=[]){
  const child=fork(new URL(file,import.meta.url),args,{
    env:{...process.env,DEMO_PORT:'0',BENCHMARK_PORT:'0',TWIGGY_WEATHER:'0'},
    windowsHide:true
  });
  children.add(child);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),60000);
  child.once('exit',()=>{
    children.delete(child);
    controller.abort();
    if(!stopping) stop(1);
  });
  try{
    const [{port}]=await once(child,'message',{signal:controller.signal});
    assert(Number.isInteger(port)&&port>0&&port<=65535);
    return 'http://127.0.0.1:'+port;
  }finally{clearTimeout(timeout);}
}
async function read(url,json=false){
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(8000)});
  assert.equal(response.status,200);
  return json?response.json():response.text();
}
try{
  const shop=await launch('./demo.mjs');
  assert.match(await read(shop+'/'),/Twiggy Genie/);
  const health=await read(shop+'/healthz',true);
  assert.equal(health.status,'ok');
  assert.equal(health.mode,'fixture');
  const dashboard=await launch('./benchmark.mjs',['--serve']);
  assert.match(await read(dashboard+'/'),/Live benchmark/);
  const report=await read(dashboard+'/report',true);
  assert.equal(report.turns,100);
  assert.equal(report.plannerCalls,0);
  assert.equal(report.attempts,10);
  assert.equal(report.orders,1);
  assert.equal(report.staleRejected,true);
  console.log('\nVerified local app          '+shop+'/');
  console.log('Verified benchmark demo    '+dashboard+'/');
  console.log('Keep this terminal open. Ctrl+C stops both demos and discards the simulated orders.');
}catch(error){
  if(!stopping) console.error('Could not verify the local demos.',error.message);
  stop(1);
}
