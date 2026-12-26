// Isolated browser contexts, real HTTP, no production data or live providers.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {makeApp} from '../dist/src/app.js';
import {openDb,migrate} from '../dist/src/db.js';
import {seedCatalogue} from '../dist/src/catalogue.js';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const db=await openDb();
let browser,server;
const errors=[];
const click=(page,name)=>page.getByRole('button',{name,exact:true}).first().click();
const heading=(page,name)=>page.getByRole('heading',{name,exact:true}).waitFor();
async function shot(page,name){
  if(process.env.SCREEN_DIR) await page.screenshot({path:process.env.SCREEN_DIR+'/'+name+'.png',animations:'disabled'});
}
async function fresh(url){
  const context=await browser.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();page.setDefaultTimeout(10000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(()=>{
    window.SpeechRecognition=class {
      start(){this.onresult({results:[[{transcript:'order a veg dum biryani'}]]});this.onend();}
      abort(){}
    };
    Object.defineProperty(window,'speechSynthesis',{value:{
      cancel(){},speak(utterance){window.lastSpoken=utterance.text;}
    }});
  });
  await page.goto(url);
  await click(page,'Create account');
  await page.locator('#join [name=email]').fill(randomUUID()+'@example.test');
  await page.locator('#join [name=password]').fill(randomUUID());
  await click(page,'Continue');
  await page.locator('#join [name=budget]').fill('3000');
  await click(page,'Create account & browse');
  await page.locator('#account').waitFor();
  return page;
}
try{
  await migrate(db);await seedCatalogue(db,process.env.TWIGGY_DATA_DIR??'data/twiggy_genie_v1');
  server=makeApp(db,undefined,undefined,undefined,undefined,{groups:true,voice:true,weather:false}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const root='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({channel:'chrome',headless:true});
  const host=await fresh(root);
  await host.locator('#location').click();
  assert(await host.locator('#editForm [name=city]').evaluate(e=>document.activeElement===e));
  await shot(host,'delivery');await click(host,'Close');
  await click(host,'Edit preferences');
  await host.locator('#editForm [name=budget]').fill('₹2.6k');
  await host.locator('#editForm [value=peanut]').check();
  await click(host,'Save preferences');
  await host.locator('#summary').getByText('Peanut').waitFor();
  assert.match(await host.locator('#dietSummary').innerText(),/₹2,600/);
  await click(host,'✦ Picks for you');await host.locator('#body .add').first().waitFor();
  const pick=host.locator('#body .quantity').first();
  await pick.locator('.add').click();await pick.getByText('1',{exact:true}).waitFor();
  await pick.locator('button').first().click();await pick.locator('.add').waitFor();
  await click(host,'Close');
  await host.locator('#findTab').click();
  await host.locator('#search input').fill('Masala Point');
  await host.getByRole('button',{name:/Open Masala Point/}).first().click();
  await click(host,'Start group order');await heading(host,'Group order');
  const invite=await host.getByLabel('Invitation link').inputValue();
  assert(invite.startsWith(root+'/#group/'));
  const friend=await fresh(invite);
  await click(friend,'Join group');await heading(friend,'Group order');
  assert(!friend.url().includes('#group'));
  await click(friend,'Add mine');
  await friend.locator('#body').getByText('Shared total').waitFor();
  assert.equal(await friend.getByRole('button',{name:'Review group order'}).count(),0);
  await click(host,'Review group order');await heading(host,'Group receipt');
  await host.locator('#body .primary').click();await heading(host,'Your order');
  await click(host,'Close');
  await click(host,'Account');await shot(host,'profile');await click(host,'Order history');await heading(host,'Order history');
  await click(host,'View');await heading(host,'Your order');await click(host,'Close');
  await click(host,'Back to restaurants');
  await host.locator('#askTab').click();
  await host.locator('#voicePanel summary').click();await click(host,'Read replies');await click(host,'Speak');
  assert.equal(await host.locator('#chat input').inputValue(),'order a veg dum biryani');
  assert.equal(await host.locator('#count').innerText(),'0 items');
  await click(host,'Send');await heading(host,'Review your order');
  assert.match(await host.evaluate(()=>window.lastSpoken),/biryani.+rupees/i);
  await click(host,'Close');await click(host,'Clear chat');
  await host.locator('#trace').getByText(/Chat cleared/).waitFor();
  await host.locator('#cart .actions button').first().click();
  await host.locator('#cart .empty').waitFor();
  await host.locator('#chat input').fill('Order veg dum biryani (combo) and paneer biryani (large) from Masala Point');
  await click(host,'Send');await heading(host,'Review your order');
  const receipt=await host.locator('#body').innerText();
  assert.match(receipt,/Veg Dum Biryani \(Combo\)/i);
  assert.match(receipt,/Paneer Biryani \(Large\)/i);
  assert.match(receipt,/₹514/);
  await click(host,'Close');
  for(const width of [320,390,768,1280]){
    await host.setViewportSize({width,height:844});
    assert(await host.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Overflow at '+width);
  }
  // The header-independent hub must work even with dishes in the personal cart.
  await host.setViewportSize({width:390,height:844});
  await host.locator('#findTab').click();
  await click(host,'Group orders');await heading(host,'Group orders');
  await shot(host,'hub');
  await click(host,'Start group order');await heading(host,'Choose a restaurant');
  await host.getByLabel('Find a group restaurant').fill('Tiffin Express');
  const options=host.locator('.restaurantPicker .actionLink');
  assert.equal(await options.count(),2);
  await options.filter({hasText:'Biryani'}).click();await heading(host,'Group order');
  const secondInvite=await host.getByLabel('Invitation link').inputValue();
  await click(host,'Add mine');await host.locator('.groupLines .quantity span').getByText('1',{exact:true}).waitFor();
  await host.locator('.groupLines .quantity button').last().click();
  await host.locator('.groupLines .quantity span').getByText('2',{exact:true}).waitFor();
  await host.locator('.groupLines .quantity button').first().click();
  await host.locator('.groupLines .quantity span').getByText('1',{exact:true}).waitFor();
  const member=await fresh(root);
  await member.setViewportSize({width:320,height:720});
  await click(member,'Account');await member.locator('#body').getByText('Group orders',{exact:true}).click();
  await click(member,'Join with a link');
  const input=member.getByLabel('Invitation link');
  await input.fill('https://example.invalid/#group/test');await click(member,'Join group');
  await member.locator('#dialogError').getByText(/full invitation link/).waitFor();
  await input.fill(secondInvite);await click(member,'Join group');await heading(member,'Group order');
  await click(member,'Add mine');await member.locator('.groupLines .quantity span').getByText('1',{exact:true}).waitFor();
  await member.locator('.groupLines').getByText(/1 of 2 yours/).waitFor();
  assert(await member.locator('#modal').evaluate(e=>e.scrollWidth<=e.clientWidth),'Member dialog overflow');
  await shot(member,'guest');
  await host.locator('.checks').getByText(/2 joined/).waitFor();
  await host.locator('.groupLines').getByText(/2 ×/).waitFor();
  assert.equal(await host.locator('.participants .member').count(),2);
  assert.deepEqual(await host.locator('.participants .member>strong').allTextContents(),['₹228','₹228']);
  await click(host,'Close');await click(host,'Group orders');
  await host.locator('#body .profileLinks button').filter({hasText:'Tiffin Express'}).click();
  await heading(host,'Group order');await shot(host,'resumed');
  await host.setViewportSize({width:1280,height:844});
  await shot(host,'desktopGroup');
  assert(await host.locator('#modal').evaluate(e=>e.scrollWidth<=e.clientWidth),'Host dialog overflow');
  await host.setViewportSize({width:390,height:844});
  await click(host,'Get new invite link');
  const rotated=await host.getByLabel('Invitation link').inputValue();
  assert.notEqual(rotated,secondInvite);
  await click(host,'Replace invite link');
  await host.waitForFunction(old=>document.querySelector('.sharing input')?.value!==old,rotated);
  assert(await host.getByLabel('Invitation link').inputValue());
  member.once('dialog',d=>d.accept());await click(member,'Leave group');await heading(member,'Group orders');
  assert.equal(await member.locator('#body .profileLinks button').count(),0);
  await host.locator('.checks').getByText(/1 joined/).waitFor();
  await host.locator('.groupLines').getByText(/1 ×/).waitFor();
  const rejoin=await host.getByLabel('Invitation link').inputValue();
  await click(member,'Join with a link');await member.getByLabel('Invitation link').fill(rejoin);
  await click(member,'Join group');await heading(member,'Group order');
  const remove=host.getByRole('button',{name:'Remove Guest 1'});
  await remove.waitFor();host.once('dialog',d=>d.accept());await remove.click();
  await host.locator('.checks').getByText(/1 joined/).waitFor();
  await host.locator('.groupLines').getByText(/1 ×/).waitFor();
  assert.equal(await host.getByLabel('Invitation link').count(),0);
  await heading(member,'Group ended');
  await member.locator('#body').getByRole('button',{name:'Group orders',exact:true}).click();
  await heading(member,'Group orders');
  assert.equal(await member.locator('#body .profileLinks button').count(),0);
  host.once('dialog',d=>d.accept());await click(host,'Close group');await heading(host,'Group orders');
  assert.equal(await host.locator('#body .profileLinks button').count(),0);
  assert.equal(await host.locator('#count').innerText(),'2 items');
  // Walk every eligible listing, including repeated display names with different menus.
  const listed=await member.locator('#results .openMenu').count();
  assert(listed>0);
  for(let i=0;i<listed;i++){
    await click(member,'Start group order');await heading(member,'Choose a restaurant');
    const choices=member.locator('.restaurantPicker .actionLink');
    assert.equal(await choices.count(),listed);
    const entry=choices.nth(i);
    const name=await entry.locator('span').evaluate(n=>n.firstChild.textContent);
    const cuisine=(await entry.locator('small').innerText()).split(' · ')[0];
    await entry.click();await heading(member,'Group order');
    assert.equal(await member.locator('.checks strong').innerText(),name);
    assert((await member.locator('.checks span').innerText()).startsWith(cuisine+' · '));
    const selection=(await member.locator('#groupDish option:checked').innerText()).split(' · ')[0];
    await click(member,'Add mine');await member.locator('.groupLines .quantity span').getByText('1',{exact:true}).waitFor();
    assert((await member.locator('.groupLines').innerText()).includes(selection));
    assert(await member.locator('#modal').evaluate(e=>e.scrollWidth<=e.clientWidth),'Group layout at '+name);
    await member.locator('.groupLines .quantity button').first().click();
    await member.locator('.groupLines').getByText(/shared cart is empty/).waitFor();
    member.once('dialog',d=>d.accept());await click(member,'Close group');await heading(member,'Group orders');
  }
  console.log('Group cart add and remove passed for all '+listed+' eligible Hyderabad listings.');
  assert.equal((await db.query('SELECT id FROM orders')).length,1);
  assert.deepEqual(errors,[]);
  console.log('Passed location, profile, picks, group hub, restaurant picker, invitation validation, resume, shared quantities, leave, close, two-account invite, host-only order, history, two-item order, simulated voice I/O, clear and layout.');
}finally{
  await browser?.close();server?.close();server?.closeAllConnections();await db.close();
}
