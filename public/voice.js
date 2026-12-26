// Browser accessibility controls. Recognition never submits or confirms an order.
export function voiceControls({$,host=window}){
  const input=$('chat').elements.message;
  const mic=$('mic'),audio=$('audio'),replay=$('replay'),lang=$('lang'),status=$('voiceStatus');
  const Recognition=host.SpeechRecognition??host.webkitSpeechRecognition;
  const speaker=host.speechSynthesis;
  let active,last='',enabled=false;
  mic.disabled=!Recognition;
  audio.disabled=!speaker||!host.SpeechSynthesisUtterance;
  replay.disabled=true;
  const help=Recognition?'Tap Speak, then check the text before sending. Your browser may process speech online.':
    'Microphone input is unavailable here. Type your request instead.';
  status.textContent=help;
  function stop(){
    const pending=active;active=null;
    pending?.abort();
    mic.textContent='Speak';
    speaker?.cancel();
  }
  function sound(value){
    enabled=value&&!audio.disabled;
    audio.setAttribute('aria-pressed',String(enabled));
    audio.textContent=enabled?'Mute replies':'Read replies';
    if(!enabled) speaker?.cancel();
  }
  function read(){
    if(!last||audio.disabled) return;
    speaker.cancel();
    const utterance=new host.SpeechSynthesisUtterance(last);
    utterance.lang=lang.value||'en-IN';
    utterance.onerror=e=>{
      if(!['canceled','interrupted'].includes(e.error)) status.textContent='Audio unavailable. The reply is shown below.';
    };
    speaker.speak(utterance);
  }
  replay.onclick=read;
  audio.onclick=()=>{sound(!enabled);if(enabled) read();};
  mic.onclick=()=>{
    if(active){stop();status.textContent=help;return;}
    if(!Recognition) return;
    try{
      speaker?.cancel();
      const r=active=new Recognition();
      r.lang=lang.value;r.interimResults=false;r.continuous=false;
      r.onresult=e=>{
        if(active!==r) return;
        const text=e.results[0][0].transcript.trim();
        if(!text||text.length>500){status.textContent='Try a shorter request.';return;}
        input.value=text;input.focus();status.textContent='Check what I heard, then press Send.';
      };
      r.onerror=()=>{if(active===r) status.textContent='Could not hear you. Check microphone access or type instead.';};
      r.onend=()=>{if(active===r){active=null;mic.textContent='Speak';if(status.textContent==='Listening…') status.textContent=help;}};
      mic.textContent='Stop';status.textContent='Listening…';r.start();
    }catch{stop();status.textContent='Microphone unavailable. You can type instead.';}
  };
  return {stop,respond(text,quote){
    if(!text) return;
    const detail=quote?quote.lines.map(l=>l.quantity+' times '+l.name).join(', ')+'. Total '+quote.total_paise/100+' rupees. ':'';
    last=detail+text;
    replay.disabled=audio.disabled;
    if(enabled) read();
  },reset(){stop();sound(false);last='';replay.disabled=true;status.textContent=help;}};
}
