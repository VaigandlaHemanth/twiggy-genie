// Keep every catalogue ID selectable, even when variants share a name.
export function dishFamily(name){
  return name.replace(/\s*\((Regular|Combo|Special|Large)\)$/i,'').trim();
}
export function families(dishes){
  const map=new Map();
  for(const dish of dishes){
    const key=dishFamily(dish.name);
    if(!map.has(key)) map.set(key,[]);
    map.get(key).push(dish);
  }
  return map;
}

export function menuControls({$,button,el,row,money,list,label,rating,quantityFor,modal,displayName,icon,quantities}){
  function dishLine(d,variant){
    const amount=money(d.price_paise);
    const info=el('div'),name=el('strong',variant?amount:d.name);
    const kind=d.veg_type==='nonveg'?'Non-veg':label(d.veg_type);
    const marker=el('span',undefined,'dietDot '+d.veg_type);
    marker.title=kind;marker.setAttribute('aria-label',kind);
    name.prepend(marker);if(d.rating!=null) name.append(rating(d.rating));
    info.append(name,el('div',(variant?'':amount+' · ')+(d.eta_minutes?d.eta_minutes+' min ETA':d.prep_minutes+' min prep')+' · '+kind,'note'),
      el('small','Listed allergens · '+(list(d.allergens)||'None')));
    const line=row(info,quantityFor(d));
    line.classList.add('dishLine');
    return line;
  }
  function familyCard(name,options,selections){
    const group=el('section',undefined,'dishFamily');
    group.tabIndex=-1;group.dataset.family=name;
    const tabs=el('div',undefined,'variants'),details=el('div',undefined,'selectedDish');
    tabs.setAttribute('role','group');tabs.setAttribute('aria-label',name+' options');
    const selected=options.find(o=>o.id===selections.get(name))??options.find(o=>quantities()[o.id])??options[0];
    function select(d){
      selections.set(name,d.id);
      for(const b of tabs.children) b.setAttribute('aria-pressed',String(b.dataset.dish===d.id));
      details.replaceChildren(dishLine(d,options.length>1));
    }
    if(options.length>1){
      for(const d of options){
        const variant=d.name.slice(name.length).replace(/[()]/g,'').trim()||'Original';
        const same=options.filter(o=>o.name===d.name);
        let text=variant;
        if(same.length>1){
          const eta=o=>o.eta_minutes??o.prep_minutes;
          const sameTime=same.filter(o=>eta(o)===eta(d));
          text+=' · '+eta(d)+(d.eta_minutes?' min':' min prep');
          if(sameTime.length>1){
            text+=' · '+money(d.price_paise);
            const equal=sameTime.filter(o=>o.price_paise===d.price_paise);
            if(equal.length>1) text+=' '+String.fromCharCode(65+equal.indexOf(d));
          }
        }
        const b=button(text,()=>select(d),'variant');
        b.dataset.dish=d.id;
        b.title=d.name+' · '+money(d.price_paise)+' · '+d.prep_minutes+' min prep';
        const badge=el('span',undefined,'variantCount');
        badge.refresh=()=>{const n=quantities()[d.id];badge.textContent=n||'';badge.hidden=!n;};
        badge.refresh();b.append(badge);tabs.append(b);
      }
      group.append(el('h4',name),tabs);
    }
    group.append(details);select(selected);
    return group;
  }
  function menuList(r,count){
    const find=el('input',undefined,'menuFind');
    find.type='search';find.placeholder='Search this menu';find.setAttribute('aria-label',find.placeholder);
    const lines=el('div',undefined,'menuLines');
    const sections=families(r.dishes),selections=new Map();
    const fill=()=>{
      const term=find.value.trim().toLowerCase();
      lines.replaceChildren();
      for(const [name,dishes] of sections){
        const visible=dishes.filter(d=>d.name.toLowerCase().includes(term));
        if(!visible.length) continue;
        lines.append(familyCard(name,visible,selections));
      }
      const total=lines.childElementCount;
      count.textContent=total+(total===1?' dish':' dishes');
      if(!total) lines.append(el('p','No matches on this menu.','note'),button('Show all dishes',()=>{find.value='';fill();},'filter'));
    };
    find.oninput=fill;fill();
    $('menuIndex').hidden=!sections.size;
    $('menuIndex').onclick=()=>{
      const choose=name=>{
        $('modal').close();
        find.value='';fill();
        const section=Array.from(lines.children).find(n=>n.dataset.family===name);
        const target=section??find;
        target.focus({preventScroll:true});target.scrollIntoView({block:'start'});
      };
      const index=el('div',undefined,'profileLinks');
      for(const [name,dishes] of [['All dishes',r.dishes],...sections]){
        const b=button(name,()=>choose(name),'actionLink');
        const n=name==='All dishes'?sections.size:dishes.length;
        const units=name==='All dishes'?' dishes':n===1?' option':' options';
        b.append(el('span',n+units,'sectionCount'),icon('next'));index.append(b);
      }
      modal('Menu',el('p',displayName(r.name,r.id)+' · '+r.cuisine,'note'),index);
    };
    return [find,lines];
  }
  return {familyCard,menuList};
}
