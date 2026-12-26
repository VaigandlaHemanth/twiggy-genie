// Both the browser and the chat parser read rupees. Shift the decimal point
// in digits so that fractional thousands can still represent exact paise.
/** @param {string} input */
export function parseRupees(input){
  const match=input.trim().match(/^(?:₹\s*|(?:rs\.?|inr)\s*)?(\d+|\d{1,3},\d{3}|\d,\d{2},\d{3})?(?:\.(\d+))?\s*(k)?$/i);
  if(!match||(!match[1]&&!match[2])) return;
  const whole=(match[1]??'0').replaceAll(',','');
  const fraction=match[2]??'';
  const places=match[3]?5:2;
  if(fraction.length>places) return;
  const paise=Number(whole+fraction.padEnd(places,'0'));
  if(Number.isSafeInteger(paise)) return paise/100;
}
