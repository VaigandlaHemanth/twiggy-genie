import {setTimeout as delay} from 'node:timers/promises';
import type {Planner} from './planner.js';

export function transient(error:unknown){
  if(!(error instanceof Error)) return false;
  const code=(error.cause as {code?:string})?.code;
  return error.name==='TimeoutError' || /^MODEL_HTTP_5\d\d$/.test(error.message) ||
    ['ECONNRESET','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(code??'');
}

// Wrap planning only. No retry can repeat a tool call or a cart mutation.
export function recover(provider:Planner,reserve:()=>Promise<boolean>,coolDown:(seconds:number)=>void):Planner{
  if(provider.mode!=='gemini') return provider;
  return {...provider,async plan(message,signal,observe,context){
    const stop=AbortSignal.any([signal,AbortSignal.timeout(25000)]);
    for(let i=0;;i++){
      stop.throwIfAborted();
      if(i && !await reserve()) throw Error('CHAT_RATE_LIMIT');
      try{
        const attempt=i||provider.singleAttempt?stop:AbortSignal.any([stop,AbortSignal.timeout(12500)]);
        return await provider.plan(message,attempt,observe,context);
      }catch(error){
        if(error instanceof Error&&error.message==='MODEL_HTTP_429'){
          const hint=(error as {quotaHint?:{retry_after_seconds?:number}}).quotaHint;
          coolDown(Math.max(1,hint?.retry_after_seconds||60));
        }
        if(i || provider.singleAttempt || stop.aborted || !transient(error)) throw error;
        await delay(300,undefined,{signal:stop});
      }
    }
  }};
}
