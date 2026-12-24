import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function readInputs(dir){
  const files=await Promise.all(['intents','restaurants','dishes'].map(f=>readFile(join(dir,f+'.json'))));
  const hash=createHash('sha256');
  files.forEach(f=>hash.update(f));
  const [intents,restaurants,dishes]=files.map(f=>JSON.parse(f.toString()));
  return {intents,restaurants,dishes,inputs_sha256:hash.digest('hex')};
}

export const caseKey=({run,id})=>run+'/'+id;
export function schedule(intents,repeats){
  return Array.from({length:repeats},(_,n)=>intents.map(x=>({run:n+1,id:x.id,x}))).flat();
}

// Only retry interrupted planning / transport. Keep scored failures in the benchmark.
export function pendingCases(prior,model,hash,jobs){
  assert(prior.mode==='gemini' && prior.model===model && prior.inputs_sha256===hash &&
    prior.planned===jobs.length && Array.isArray(prior.cases),'Incompatible checkpoint');
  const valid=new Set(jobs.map(caseKey));
  const done=new Set();
  for(const row of prior.cases){
    const key=caseKey(row);
    assert(valid.delete(key) && ['pass','blocked','fail'].includes(row.verdict),'Invalid checkpoint record');
    const interrupted=row.verdict==='fail' && !row.outcome && !row.tools?.length &&
      (row.provider_error || row.reason==='Execution failed');
    if(!interrupted) done.add(key);
  }
  return jobs.filter(job=>!done.has(caseKey(job)));
}

export async function checkpoint(out,report,row){
  const i=report.cases.findIndex(c=>caseKey(c)===caseKey(row));
  if(i<0) report.cases.push(row);
  else {
    (report.previous_attempts??=[]).push(report.cases[i]);
    report.cases[i]=row;
  }
  report.summary=Object.fromEntries(['pass','blocked','fail'].map(v=>[v,report.cases.filter(c=>c.verdict===v).length]));
  report.attempts=report.cases.length+(report.previous_attempts?.length??0);
  const temp=out+'.'+process.pid+'.tmp';
  await writeFile(temp,JSON.stringify(report,null,2));
  await rename(temp,out);
}

// Extract only fixed labels and numeric delays. Never persist a provider body.
export async function quotaHint(response){
  const hint={};
  const header=response.headers.get('retry-after');
  if(header && /^\d+$/.test(header)) hint.retry_after_seconds=Number(header);
  const body=await response.json().catch(()=>null);
  const details=body?.error?.details;
  if(!Array.isArray(details)) return hint;
  for(const detail of details){
    const delay=/^(\d+(?:\.\d+)?)s$/.exec(detail?.retryDelay);
    if(delay) hint.retry_after_seconds=Math.max(hint.retry_after_seconds??0,Math.ceil(Number(delay[1])));
    if(!Array.isArray(detail?.violations)) continue;
    for(const violation of detail.violations){
      const name=String(violation?.quotaId??'');
      if(/perday/i.test(name)) hint.quota_window='daily';
      else if(/perminute/i.test(name)) hint.quota_window??='per-minute';
    }
  }
  return hint;
}

export async function sendToGemini(url,options){
  const response=await fetch(url,options);
  if(response.status===429){
    const error=new Error('MODEL_HTTP_429');
    error.quotaHint=await quotaHint(response);
    throw error;
  }
  return response;
}
