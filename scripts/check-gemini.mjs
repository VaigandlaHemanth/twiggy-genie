import {spawnSync} from 'node:child_process';
import {copyFile,readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {gemini} from '../dist/src/planner.js';
import {pendingCases,readInputs,schedule,sendToGemini} from './eval-progress.mjs';

// Use the same planner, endpoint, validation and timeout as the app.
// Never print a provider body, prompt response, request headers or raw error.
function checkFailure(error) {
  const status = /^MODEL_HTTP_(\d{3})$/.exec(error?.message)?.[1];
  if (status === '401' || status === '403') return 'Check key activation and project permissions.';
  if (status === '400') return 'Check the key and model request format.';
  if (status === '404') return 'This model was not found for this API version.';
  if (status === '429') return 'Rate or quota limit reached. Check usage in Google AI Studio.';
  if (status) return 'Google returned HTTP ' + status + '.';
  if (error?.name === 'TimeoutError') return 'The request timed out.';
  if (error?.cause?.code === 'ENOTFOUND') return 'The Gemini API hostname could not be resolved.';
  if (error instanceof TypeError && error.cause) return 'Could not connect to the Gemini API.';
  return 'No valid structured cart plan was returned.';
}

async function main() {
  const key = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL;
  if (!key || !model) {
    console.error('Missing key or model. Nothing sent.');
    return 1;
  }
  const resume=process.env.TWIGGY_RESUME==='1';
  const dir = process.env.TWIGGY_DATA_DIR ?? 'data/twiggy_genie_v1';
  const {intents,inputs_sha256}=await readInputs(dir);
  if (!Array.isArray(intents) || intents.length !== 40 || new Set(intents.map(x => x.id)).size !== 40) {
    console.error('Expected 40 distinct organizer cases. Nothing sent.');
    return 1;
  }
  const previous='dist/gemini-results.json';
  let prior;
  try {
    prior=JSON.parse(await readFile(previous,'utf8'));
  } catch (error) {
    if (error.code!=='ENOENT') throw error;
  }
  const interval=Number(process.env.EVAL_INTERVAL_MS??13000);
  if(!Number.isSafeInteger(interval)||interval<1000||interval>60000){
    console.error('Set EVAL_INTERVAL_MS between 1000 and 60000. Nothing sent.');
    return 1;
  }
  function runBatch(args,runs){
    const result=spawnSync(process.execPath,['scripts/eval.mjs','--live',...args],{
      stdio:'inherit',env:{...process.env,GEMINI_API_KEY:key,EVAL_RUNS:String(runs),EVAL_INTERVAL_MS:String(interval),TWIGGY_DATA_DIR:dir}
    });
    if(result.error||result.status===null) throw Error('Evaluation interrupted');
    return result.status;
  }
  console.log('Batch requests are spaced by at least',interval/1000,'seconds.');
  if(resume){
    if(!prior){console.error('No saved full evaluation. Nothing sent.');return 1;}
    let remaining;
    try {remaining=pendingCases(prior,model,inputs_sha256,schedule(intents,3));}
    catch {console.error('Checkpoint does not match the model, inputs or evaluation. Nothing sent.');return 1;}
    if(!remaining.length){console.log('No pending cases. Nothing sent.');return 0;}
    const n=remaining.length;
    console.log(120-n,'scored cases kept.',n,'pending including interrupted attempts.');
    console.log('Next: run',remaining[0].run,'case',remaining[0].id+'. No separate cart check.');
    console.log('Allow about',Math.ceil(n*interval/60000),'minutes or more for all pending cases.');
    const terminal=createInterface({input:process.stdin,output:process.stdout});
    let answer;
    try {
      answer=await terminal.question('Type RESUME '+n+' or RESUME followed by a smaller request count. Enter stops: ');
    } finally {terminal.close();}
    const count=Number(/^RESUME ([1-9]\d*)$/.exec(answer)?.[1]);
    if(!Number.isInteger(count)||count>n){console.log('Nothing sent.');return 0;}
    return runBatch(['--resume='+count],3);
  }
  try {
    const planner = gemini(key, model, sendToGemini);
    const plan = await planner.plan('Show me my cart.', new AbortController().signal);
    if (plan.action !== 'cart') throw Error('Unexpected plan');
  } catch (error) {
    console.error('Gemini check failed.', checkFailure(error), 'Full evaluation skipped.');
    return 1;
  }
  console.log('Gemini check passed. One request returned the expected cart action.');
  // Sample one profile per distinct prompt with an actual incorrect response.
  // Transport failures have no semantic outcome and belong in the full run.
  const failures=new Set(prior?.cases?.filter(c=>c.verdict==='fail' && c.outcome).map(c=>c.id));
  const sample=new Map();
  for(const x of intents) if(failures.has(x.id)&&!sample.has(x.text)) sample.set(x.text,x.id);
  const retryIds=[...sample.values()];
  const retryCommand='RETRY '+retryIds.length;
  if (retryIds.length) {
    console.log('Type '+retryCommand+' for one case per distinct incorrect response prompt: '+retryIds.join(', ')+'.');
    console.log('This uses up to '+retryIds.length+' additional requests and keeps the original report.');
  }
  console.log('The full evaluation sends 40 simulated cases to Google three times.');
  console.log('Up to 120 additional requests may use quota or incur charges.');
  console.log('A full run takes about',Math.ceil(120*interval/60000),'minutes or more.');
  const terminal = createInterface({input:process.stdin, output:process.stdout});
  let answer;
  try {
    answer = await terminal.question('Type RUN 120 for the full evaluation, '+(retryIds.length?retryCommand+' for the sample, ':'')+'or press Enter to stop: ');
  } finally {
    terminal.close();
  }
  const retry=retryIds.length>0 && answer===retryCommand;
  if (!retry && answer !== 'RUN 120') {
    console.log('Stopped after the single check.');
    return 0;
  }
  const args=[];
  if (retry) args.push('--ids='+retryIds.join(','));
  else if (prior) await copyFile(previous,'dist/gemini-results-'+Date.now()+'.json');
  const status=runBatch(args,retry?1:3);
  console.log('Evaluation output is written to dist/gemini'+(retry?'-retry':'')+'-results.json.');
  return status;
}

try {
  process.exitCode = await main();
} catch {
  console.error('Could not complete the evaluation. Check the local dataset and project setup.');
  process.exitCode = 1;
}
