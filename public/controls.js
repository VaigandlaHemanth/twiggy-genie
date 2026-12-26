// Small, consistent line icons. Buttons supply the accessible names.
const paths={
  heart:'M20.8 5.9a5.3 5.3 0 0 0-7.5 0L12 7.2l-1.3-1.3a5.3 5.3 0 0 0-7.5 7.5L12 22l8.8-8.6a5.3 5.3 0 0 0 0-7.5Z',
  repeat:'M4 10a8 8 0 1 1 1.7 7.3M4 4v6h6',
  pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1',
  group:'M15 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM5 20v-1a6.5 5 0 0 1 13 0v1M18 5a3 3 0 0 1 0 6M19 14q3 1 3 5M5 5a3 3 0 0 0 0 6M4 14q-3 1-3 5',
  receipt:'M5 3h14v18l-3.5-2L12 21l-3.5-2L5 21ZM9 8h6M9 12h5',
  down:'m7 10 5 5 5-5',next:'m9 6 6 6-6 6',back:'m10 5-7 7 7 7M3 12h18',
  menu:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  edit:'m4 16 12-12 4 4-12 12-5 1Zm10-10 4 4',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  plus:'M5 12h14M12 5v14',link:'M9 15l6-6M7 11l-2 2a4 4 0 0 0 6 6l2-2M17 13l2-2a4 4 0 0 0-6-6l-2 2',
  bag:'M4 7h16l1 14H3ZM9 9V6a3 3 0 0 1 6 0v3',
  leaf:'M4 19C-1 5 13 7 20 3c2 10-1 20-15 16Zm-2 3 12-11',
  check:'m4 12 5 5L20 6'
};
export function icon(name){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('class','icon');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',paths[name]);svg.append(path);
  return svg;
}
export function counter(button,name,count,onChange,{addText='Add',max=10}={}){
  const controls=document.createElement('div');
  controls.className='quantity';
  controls.setAttribute('role','group');
  controls.setAttribute('aria-label','Quantity of '+name);
  if(!count){
    const add=button(addText,()=>onChange(1),'add');
    add.title='Add '+name;add.disabled=max<1;
    controls.append(add);
  }else{
    controls.classList.add('actions');
    const less=button('−',()=>onChange(-1)),more=button('+',()=>onChange(1));
    less.title=count===1?'Remove '+name:'Decrease '+name;
    more.title='Increase '+name;more.disabled=count>=max;
    const value=document.createElement('span');value.textContent=count;
    value.setAttribute('aria-live','polite');
    controls.append(less,value,more);
  }
  return controls;
}
