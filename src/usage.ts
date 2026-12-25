import {z} from 'zod';

const tokens=z.number().int().nonnegative();
const usage=z.object({
  promptTokenCount:tokens, candidatesTokenCount:tokens,
  cachedContentTokenCount:tokens.default(0), thoughtsTokenCount:tokens.default(0),
  totalTokenCount:tokens.optional()
});
export type Usage=z.infer<typeof usage>;
export function readUsage(raw:unknown){
  const checked=usage.safeParse(raw);
  if(!checked.success || checked.data.cachedContentTokenCount>checked.data.promptTokenCount) return null;
  return checked.data;
}

const pricing=z.object({
  model:z.string(),date:z.iso.date(),input:z.number().nonnegative(),
  cached:z.number().nonnegative(),output:z.number().nonnegative()
});
export function usageTotals(model:string,attempts:(Usage|null)[],config?:unknown){
  const rates=pricing.safeParse(config).data;
  const known=attempts.filter(u=>u!==null);
  const totals=known.reduce((s,u)=>({
    input:s.input+u.promptTokenCount,cached:s.cached+u.cachedContentTokenCount,
    output:s.output+u.candidatesTokenCount,thinking:s.thinking+u.thoughtsTokenCount
  }),{input:0,cached:0,output:0,thinking:0});
  const cost=rates?.model===model && known.length===attempts.length && attempts.length?
    ((totals.input-totals.cached)*rates.input+totals.cached*rates.cached+
     (totals.output+totals.thinking)*rates.output)/1e6:null;
  return {provider_attempts:attempts.length,unknown_usage:attempts.length-known.length,
    known_tokens:known.length?totals:null,estimated_usd:cost,rate_date:cost===null?null:rates?.date};
}
