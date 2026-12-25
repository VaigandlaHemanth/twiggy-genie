export function groupControls({$,api,el,row,modal,button,run,money,displayName,renderReceipt}){
  let active,interval,generation=0,link;
  function stop(){
    generation++;
    active=null;link=null;clearInterval(interval);
  }
  function invite(token){return location.origin+'/#group/'+token;}
  function render(data){
    active=data;
    const title=displayName(data.restaurant,data.restaurant_id);
    const top=el('div',undefined,'checks');
    top.append(el('strong',title),el('span',(data.host?'Host':'Member')+' · '+data.count+' joined · Shared cart only'));
    const lines=el('section'),controls=el('div',undefined,'stack');
    const path='groups/'+data.id+'/';
    const v={version:data.version};
    const edit=async(id,n)=>{
      const result=await api(path+'edit',{...v,dish_id:id,quantity:n});
      if(active?.id===data.id) render(result);
    };
    for(const item of data.lines){
      const desc=el('div',item.quantity+' × '+item.name);
      desc.append(el('div','Yours · '+item.mine,'note'));
      const actions=el('div',undefined,'actions');
      if(item.mine) actions.append(button('−',()=>edit(item.id,item.mine-1)));
      actions.append(el('span',money(item.unit*item.quantity)));
      lines.append(row(desc,actions));
    }
    if(!data.lines.length) lines.append(el('p','Pick a dish to get started.','note'));
    else if(data.conflict) lines.append(el('p','Preferences or availability changed. Remove incompatible items to continue.','note'));
    else lines.append(row(el('strong','Shared total'),el('strong',money(data.total_paise))));
    const select=el('select');select.setAttribute('aria-label','Choose a group dish');
    for(const dish of data.menu){
      const option=el('option',dish.name+' · '+money(dish.price_paise));option.value=dish.id;
      select.append(option);
    }
    if(select.options.length){
      const add=button('Add mine',()=>edit(select.value,(data.lines.find(l=>l.id===select.value)?.mine??0)+1),'dark');
      controls.append(row(select,add));
    }
    if(data.host){
      if(data.total_paise>0) controls.append(button('Review group order',async()=>{
        const result=await api(path+'review',v);
        if(active?.id!==data.id) return;
        stop();renderReceipt(result.preview_id,result.quote,false,data.id);
      },'primary'));
      if(link){
        const share=el('input');share.readOnly=true;share.value=link;share.setAttribute('aria-label','Invitation link');
        share.onfocus=()=>share.select();
        const copy=button('Copy link',async()=>{
          try{await navigator.clipboard.writeText(share.value);copy.textContent='Copied';}
          catch{share.focus();share.select();copy.textContent='Select & copy';}
        });
        controls.append(row(share,copy));
      }
      controls.append(button(link?'Replace invite link':'Get new invite link',async()=>{
        const result=await api(path+'invite',v);
        if(active?.id===data.id) await open(data.id,result.invite);
      }),el('p','Links expire with this group after two hours. A new link disables the old one. Only you can check out.','note'),
      button('Close group',async()=>{
        if(!confirm('Close this group and discard the shared cart?')) return;
        await api(path+'revoke',v);stop();$('modal').close();
      }));
    }else controls.append(el('p','Only the host can check out. Open Group orders to return to this cart.','note'));
    modal('Group order',top,lines,controls);
  }
  async function refresh(){
    const current=active,token=generation;
    if(!current||!$('modal').open||document.hidden) return;
    try{
      const data=await api('groups/'+current.id+'/view');
      if(token===generation&&active===current&&data.version!==current.version) render(data);
    }catch(e){
      if(token!==generation) return;
      if(e.message==='GROUP_UNAVAILABLE'){
        stop();modal('Group ended',el('p','This group was closed, checked out or expired.'));
      }
    }
  }
  async function open(id,secret){
    stop();
    const token=generation;
    const data=await api('groups/'+id+'/view');
    if(token!==generation) return;
    if(secret) link=invite(secret);
    render(data);
    interval=setInterval(refresh,5000);
  }
  window.addEventListener('focus',refresh);
  $('modal').addEventListener('close',()=>{if(!$('modal').open) stop();});
  $('groups').onclick=()=>run($('groups'),async()=>{
    const {groups}=await api('groups');
    modal('Group orders',el('p','Start a group from a restaurant menu. Share the link with friends in your city.','note'),
      ...groups.map(g=>button(displayName(g.restaurant,g.restaurant_id)+(g.host?' · Host':' · Member'),()=>open(g.id))));
  });
  return {stop,async create(restaurant_id){
    const result=await api('groups',{restaurant_id});await open(result.id,result.invite);
  },offer(secret){
    modal('Join group order',el('p','Your dishes and the shared total will be visible to the group. Your personal cart stays separate.'),
      button('Join group',async()=>{const result=await api('groups/join',{invite:secret});await open(result.id);},'primary'));
  }};
}
