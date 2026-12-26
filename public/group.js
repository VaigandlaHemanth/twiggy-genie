import {icon,counter} from './controls.js';

export function groupControls({$,api,el,row,modal,button,run,money,restaurants,currentMenu,preferences,displayName,renderReceipt}){
  let active,interval,generation=0,link,busy=false;
  const dialog=$('modal');
  function stop(){
    generation++;active=null;link=null;busy=false;clearInterval(interval);
  }
  function action(name,glyph,fn){
    const b=button(name,fn,'actionLink');
    b.prepend(icon(glyph));b.append(icon('next'));
    return b;
  }
  function joinForm(){
    const input=el('input');
    input.type='url';input.placeholder='Paste a Twiggy invitation link';input.autocomplete='off';
    input.setAttribute('aria-label','Invitation link');
    const join=button('Join group',async()=>{
      let url;
      try{url=new URL(input.value.trim());}catch{throw Error('BAD_INVITE');}
      const token=url.hash.match(/^#group\/([\w-]{43})$/)?.[1];
      if(!token||url.origin!==location.origin||url.pathname!=='/') throw Error('BAD_INVITE');
      await accept(token);
    },'primary');
    input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();join.click();}};
    modal('Join with a link',el('p','Join a shared cart in your city. Members can see the dishes and shared total.','note'),
      input,join,button('Back to group orders',hub,'textAction'));
    input.focus();
  }
  async function hub(){
    stop();
    const token=generation;
    const {groups}=await api('groups');
    if(token!==generation) return;
    const controls=el('section',undefined,'groupHub');
    const start=button('Start group order',chooseRestaurant,'primary');
    start.prepend(icon('plus'));
    controls.append(el('strong','One restaurant, one shared cart'),
      el('p','Invite friends to add their dishes. Only the host can place the order.','note'),start,
      action('Join with a link','link',joinForm));
    const nodes=[controls];
    if(groups.length){
      const entries=el('section',undefined,'profileLinks');
      for(const g of groups){
        const name=el('span',displayName(g.restaurant,g.restaurant_id));
        const detail=[g.cuisine,g.host?'Host':'Member',g.members?g.members+' joined':'',
          g.expires_at?'Until '+new Date(g.expires_at).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit'}):''];
        name.append(el('small',detail.filter(Boolean).join(' · ')));
        const resume=button('',()=>open(g.id),'actionLink');
        resume.append(icon('group'),name,icon('next'));entries.append(resume);
      }
      nodes.push(el('h3','Active groups'),entries);
    }
    modal('Group orders',...nodes);
  }
  function chooseRestaurant(){
    const query=el('input');query.type='search';query.placeholder='Search restaurants or cuisines';
    query.setAttribute('aria-label','Find a group restaurant');
    const pick=el('div',undefined,'profileLinks restaurantPicker');
    const options=[...restaurants()].sort((a,b)=>Number(b.id===currentMenu()?.id)-Number(a.id===currentMenu()?.id));
    const fill=()=>{
      const term=query.value.trim().toLowerCase();
      const shown=options.filter(r=>[displayName(r.name,r.id),r.cuisine].some(x=>x.toLowerCase().includes(term)));
      pick.replaceChildren();
      for(const r of shown){
        const item=button('',()=>create(r.id),'actionLink');
        const title=el('span',displayName(r.name,r.id));
        title.append(el('small',r.cuisine+' · '+r.dishes[0].eta_minutes+' min · ★ '+r.rating.toFixed(1)));
        item.append(title,icon('next'));pick.append(item);
      }
      if(!shown.length) pick.append(el('p',options.length?'No matches. Try another name or cuisine.':'No restaurants meet your current preferences.','note'));
      if(!options.length) pick.append(button('Edit preferences',preferences));
    };
    query.oninput=fill;fill();
    modal('Choose a restaurant',query,pick,button('Back to group orders',hub,'textAction'));
  }
  async function create(restaurant_id){
    if(busy) return;
    const token=generation;busy=true;
    try{
      const result=await api('groups',{restaurant_id});
      if(token===generation) await open(result.id,result.invite);
    }finally{busy=false;}
  }
  async function accept(invite){
    const token=generation;
    const result=await api('groups/join',{invite});
    if(token===generation) await open(result.id);
  }
  function sharing(data,rotate){
    const sharing=el('section',undefined,'sharing');
    if(link){
      const share=el('input');share.readOnly=true;share.value=link;share.setAttribute('aria-label','Invitation link');
      share.onfocus=()=>share.select();
      const copy=button('Copy link',async()=>{
        try{await navigator.clipboard.writeText(share.value);copy.textContent='Copied';}
        catch{share.focus();share.select();copy.textContent='Select & copy';}
      },'dark');
      sharing.append(row(share,copy));
      if(['localhost','127.0.0.1'].includes(location.hostname)){
        sharing.append(el('p','Local demo · Open this link in a private window on this computer and sign in with a second account.','note'));
      }
    }
    sharing.append(button(link?'Replace invite link':'Get new invite link',rotate,'textAction'),
      el('p','The group lasts two hours. Replacing a link keeps current members and disables the old link.','note'));
    return sharing;
  }
  function participants(data){
    const list=el('section',undefined,'participants');
    list.append(el('h3','People'));
    let number=0;
    for(const [participant,p] of data.participants.entries()){
      const guest=p.host?'Host':'Guest '+(++number);
      const line=el('div',undefined,'member');
      const avatar=el('span',p.host?'H':'G'+number,'miniAvatar');
      const detail=el('div');
      detail.append(el('strong',p.me?guest+' · You':guest),el('small',p.quantity===1?'1 item':p.quantity+' items'));
      line.append(avatar,detail,el('strong',money(p.subtotal_paise)));
      if(data.host&&!p.host){
        const remove=button('Remove',()=>mutate(data,async()=>{
          if(!confirm('Remove '+guest+' and their dishes? This also disables the current invitation link.')) return;
          const result=await api('groups/'+data.id+'/remove',{version:data.version,participant});
          link=null;
          if(active===data) render(result);
        }),'textAction');
        remove.setAttribute('aria-label','Remove '+guest);
        line.append(remove);
      }
      list.append(line);
    }
    return list;
  }
  function render(data){
    const previous=active?.id===data.id?$('groupDish')?.value:null;
    active=data;
    const path='groups/'+data.id+'/',version={version:data.version};
    const top=el('div',undefined,'checks');
    top.append(el('strong',displayName(data.restaurant,data.restaurant_id)),
      el('span',[data.cuisine,data.host?'Host':'Member',data.count+' joined'].filter(Boolean).join(' · ')));
    const lines=el('section',undefined,'groupLines'),controls=el('div',undefined,'stack');
    const edit=(id,n)=>mutate(data,async()=>{
      const result=await api(path+'edit',{...version,dish_id:id,quantity:n});
      if(active===data) render(result);
    });
    const available=new Set(data.menu.map(d=>d.id));
    for(const item of data.lines){
      const desc=el('div',item.quantity+' × '+item.name);
      const share=!item.mine?'Added by others':item.mine===item.quantity?'Yours':item.mine+' of '+item.quantity+' yours';
      desc.append(el('div',money(item.unit*item.quantity)+' · '+share,'note'));
      const actions=item.mine?counter(button,item.name,item.mine,delta=>edit(item.id,item.mine+delta),
        {max:available.has(item.id)?10:item.mine}):el('span','');
      lines.append(row(desc,actions));
    }
    if(!data.lines.length) lines.append(el('p','The shared cart is empty.','note'));
    if(data.conflict) lines.append(el('p','The group’s preferences or availability changed. Check your items before continuing.','note'));
    else if(data.lines.length) lines.append(row(el('strong','Shared total'),el('strong',money(data.total_paise))));
    if(data.menu.length&&!data.conflict){
      const select=el('select');select.id='groupDish';select.setAttribute('aria-label','Choose a group dish');
      const info=el('small'),price=el('strong');
      for(const d of data.menu){
        const repeated=data.menu.some(item=>item.name===d.name&&item.id!==d.id);
        const option=el('option',repeated?d.name+' · '+money(d.price_paise)+' · '+d.prep_minutes+' min':d.name);
        option.value=d.id;select.append(option);
      }
      if(previous&&available.has(previous)) select.value=previous;
      select.onchange=()=>{
        const dish=data.menu[select.selectedIndex];
        price.textContent=money(dish.price_paise);
        info.textContent=dish.prep_minutes+' min prep · ★ '+dish.rating.toFixed(1)+' · Listed allergens · '+
          (dish.allergens.join(', ').replaceAll('_',' ')||'None');
      };
      select.onchange();
      const add=button('Add mine',()=>edit(select.value,(data.lines.find(l=>l.id===select.value)?.mine??0)+1),'dark');
      const picker=el('div',undefined,'groupPicker');
      picker.append(row(el('strong','Your dish'),price),select,info,add);
      if(data.count>1) picker.append(el('small','Your menu follows your preferences. Each addition must also fit the group’s limits.'));
      controls.append(picker);
    }else if(!data.conflict){
      controls.append(el('p','No more dishes fit the preferences, budget or quantity limits. Remove an item or try another group.','note'));
    }
    if(data.host){
      if(data.total_paise>0&&!data.conflict) controls.append(button('Review group order',()=>mutate(data,async()=>{
        const result=await api(path+'review',version);
        if(active!==data) return;
        stop();renderReceipt(result.preview_id,result.quote,false,data.id);
      }),'primary'));
      controls.append(sharing(data,()=>mutate(data,async()=>{
        const result=await api(path+'invite',version);
        if(active===data) await open(data.id,result.invite);
      })));
    }else controls.append(el('p','Only the host can check out. Your personal cart is separate.','note'));
    controls.append(button('All group orders',hub,'textAction'));
    if(data.host||data.can_leave) controls.append(button(data.host?'Close group':'Leave group',()=>mutate(data,async()=>{
      if(data.host){
        if(!confirm('Close this group and discard the shared cart?')) return;
        await api(path+'revoke',version);
      }else{
        // An invite rotation can bump the version before the next scheduled refresh.
        const latest=await api(path+'view');
        if(active!==data) return;
        const mine=latest.lines.filter(l=>l.mine).map(l=>l.mine+' × '+l.name);
        const prompt=mine.length?'Leave this group and remove '+mine.join(', ')+'?':'Leave this group?';
        if(!confirm(prompt)){render(latest);return;}
        await api(path+'leave',{version:latest.version});
      }
      if(active===data) await hub();
    }),'signOut'));
    const basket=el('section',undefined,'sharedBasket');
    basket.append(el('h3','Shared cart'),lines);
    const people=data.participants?participants(data):el('div');
    modal('Group order',top,basket,people,controls);
  }
  async function mutate(data,work){
    if(busy||active!==data) return;
    busy=true;
    try{await work();}
    catch(e){
      if(active===data&&['CART_CONFLICT','GROUP_CONFLICT','GROUP_UNAVAILABLE'].includes(e.message)){
        await refresh(true);
        if(!active) return;
      }
      throw e;
    }finally{busy=false;}
  }
  async function refresh(force=false){
    const current=active,token=generation;
    if(!current||!dialog.open||(!force&&(document.hidden||busy))) return;
    try{
      const data=await api('groups/'+current.id+'/view');
      if(token!==generation||active!==current||(!force&&busy)) return;
      // Profile edits can change availability without changing the draft revision.
      if(force||JSON.stringify(data)!==JSON.stringify(current)) render(data);
    }catch(e){
      if(token!==generation) return;
      if(e.message==='GROUP_UNAVAILABLE'){
        stop();modal('Group ended',el('p','This group closed, expired or is no longer shared with you.'),button('Group orders',hub,'primary'));
      }
    }
  }
  async function open(id,secret){
    stop();
    const token=generation;
    const data=await api('groups/'+id+'/view');
    if(token!==generation) return;
    if(secret) link=location.origin+'/#group/'+secret;
    render(data);interval=setInterval(()=>refresh(),4000);
  }
  window.addEventListener('focus',()=>refresh());
  dialog.addEventListener('close',()=>{if(!dialog.open) stop();});
  $('groups').onclick=()=>run($('groups'),hub);
  return {stop,create,hub,open,offer(secret){
    stop();
    modal('Join group order',el('p','Join a shared cart in your city. Your personal cart stays separate.'),
      button('Join group',()=>accept(secret),'primary'));
  }};
}
