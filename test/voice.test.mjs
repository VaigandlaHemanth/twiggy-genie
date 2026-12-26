import test from 'node:test';
import assert from 'node:assert/strict';
import {voiceControls} from '../public/voice.js';

function screen(mic=true){
  const nodes={},spoken=[];
  const $=id=>nodes[id]??={setAttribute(){},elements:{message:{value:'',focus(){}}}};
  let current;
  const host={
    SpeechRecognition:mic?class{
      start(){current=this;}
      abort(){current=null;}
    }:undefined,
    SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},
    speechSynthesis:{cancel(){},speak(item){spoken.push(item.text);spoken.lang=item.lang;}}
  };
  const voice=voiceControls({$,host});
  return {$,voice,spoken,start(){ $('mic').onclick();return current;}};
}
test('Voice 1 · unsupported recognition leaves the keyboard available',()=>{
  const {$}=screen(false);assert($('mic').disabled);assert.match($('voiceStatus').textContent,/Type/);
});
test('Voice 2 · denial returns to the text field without submitting',()=>{
  const {$,start}=screen();
  const r=start();r.onerror({error:'not-allowed'});r.onend();
  assert.match($('voiceStatus').textContent,/access/);assert.equal($('mic').textContent,'Speak');
});
test('Voice 3 · Hindi transcript is editable, even for a spoken confirmation',()=>{
  const {$,start}=screen();$('lang').value='hi-IN';
  const r=start();assert.equal(r.lang,'hi-IN');
  r.onresult({results:[[{transcript:'yes'}]]});r.onend();
  assert.equal($('chat').elements.message.value,'yes');
  assert.match($('voiceStatus').textContent,/Check/);
});
test('Voice 4 · speech is opt-in, includes actual total and stops on reset',()=>{
  const {$,voice,spoken}=screen();$('lang').value='hi-IN';
  voice.respond('Review.',{lines:[{name:'Idli',quantity:2}],total_paise:16000});
  assert.equal(spoken.length,0);$('audio').onclick();assert.equal(spoken.lang,'hi-IN');assert.match(spoken[0],/2 times Idli.*160 rupees/);
  $('audio').onclick();voice.respond('Muted');assert.equal(spoken.length,1);
  voice.reset();$('replay').onclick();assert.equal(spoken.length,1);
});
