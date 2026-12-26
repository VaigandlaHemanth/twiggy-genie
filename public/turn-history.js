// Page-local only. Retain a question after the server's sensitive-input check.
// Never retain tool arguments, raw results, approval links or credentials.
const names={
  search_restaurants:'Search restaurants',
  get_menu:'Open menu',
  add_to_cart:'Add dish',
  add_items:'Add dishes together',
  set_cart_item:'Change quantity',
  view_cart:'Check cart',
  preview_order:'Review total',
  track_order:'Check order status'
};

function outcome(tool,result){
  if(result?.status==='no_match') return 'No matches';
  if(result?.status==='EMPTY_CART') return 'Empty cart';
  if(result?.status!=='ok') return 'Could not complete';
  if(tool==='search_restaurants'&&Array.isArray(result.restaurants)){
    const n=result.restaurants.length;
    return n+' restaurant'+(n===1?'':'s');
  }
  if(tool==='get_menu'&&Array.isArray(result.dishes)){
    const n=result.dishes.length;
    return n+' dish'+(n===1?'':'es');
  }
  return 'Done';
}

export function turnHistory({$,el}){
  const current=$('turnSteps'),past=$('previousTurns'),list=$('replyList');
  let revision=0,started=false,pending,steps,question;
  function clear(){
    revision++;
    started=false;pending=steps=question=undefined;
    current.replaceChildren();list.replaceChildren();$('trace').replaceChildren();
    current.hidden=past.hidden=true;past.open=false;
  }
  function begin(){
    if(started&&$('trace').textContent){
      const old=el('article');
      if(question) old.append(el('p','You · '+question,'pastQuestion'));
      old.append(el('p',$('trace').textContent));
      const details=current.firstElementChild;
      if(details){details.open=false;old.append(details);}
      list.prepend(old);
      while(list.childElementCount>4) list.lastElementChild.remove();
      past.hidden=false;
    }
    started=true;pending=steps=question=undefined;
    current.replaceChildren();current.hidden=true;past.open=false;
  }
  function finish(){
    if(pending) pending.status.textContent='Interrupted';
    pending=undefined;
  }
  function observe(event,prompt){
    if(event.type==='turn_start'&&event.sensitive===false&&!/https?:|\b[DR]\d{3,4}\b|@|[\w-]{30,}/i.test(prompt)){
      question=prompt;
    }
    if(event.type==='tool_start'&&Object.hasOwn(names,event.tool)){
      finish();
      if(!steps){
        const details=el('details',undefined,'stepDetails');
        steps=el('ol');
        details.append(el('summary','Steps used'),steps);
        current.append(details);current.hidden=false;
      }
      const item=el('li'),label=el('span',names[event.tool]);
      const status=el('small','Running…');
      label.append(el('code',event.tool));
      item.append(label,status);steps.append(item);
      steps.previousElementSibling.textContent='Steps used · '+steps.childElementCount;
      pending={tool:event.tool,status};
    }else if(event.type==='tool_result'&&pending&&pending.tool===event.tool){
      pending.status.textContent=outcome(event.tool,event.result);
      pending=undefined;
    }
  }
  return {begin,observe,finish,clear,revision:()=>revision};
}
