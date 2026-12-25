// Two isolated browser contexts, real HTTP, no production data or live providers.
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
  await click(host,'Edit preferences');
  await host.locator('#editForm [name=budget]').fill('2600');
  await host.locator('#editForm [value=peanut]').check();
  await click(host,'Save preferences');
  await host.locator('#summary').getByText('Peanut').waitFor();
  await click(host,'✦ Picks for you');await host.locator('#body .add').first().waitFor();
  await click(host,'Close');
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
  await click(host,'Account');await click(host,'Order history');await heading(host,'Order history');
  await click(host,'View');await heading(host,'Your order');await click(host,'Close');
  await host.locator('#askTab').click();
  await click(host,'Read replies');await click(host,'Speak');
  assert.equal(await host.locator('#chat input').inputValue(),'order a veg dum biryani');
  assert.equal(await host.locator('#count').innerText(),'0 items');
  await click(host,'Send');await heading(host,'Constraint Receipt');
  assert.match(await host.evaluate(()=>window.lastSpoken),/biryani.+rupees/i);
  await click(host,'Close');await click(host,'Clear chat');
  await host.locator('#trace').getByText(/Chat cleared/).waitFor();
  await host.locator('#cart .actions button').first().click();
  await host.locator('#cart .empty').waitFor();
  await host.locator('#chat input').fill('Order veg dum biryani (combo) and paneer biryani (large) from Masala Point');
  await click(host,'Send');await heading(host,'Constraint Receipt');
  const receipt=await host.locator('#body').innerText();
  assert.match(receipt,/Veg Dum Biryani \(Combo\)/i);
  assert.match(receipt,/Paneer Biryani \(Large\)/i);
  assert.match(receipt,/₹514/);
  await click(host,'Close');
  for(const width of [320,390,768,1280]){
    await host.setViewportSize({width,height:844});
    assert(await host.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Overflow at '+width);
  }
  assert.equal((await db.query('SELECT id FROM orders')).length,1);
  assert.deepEqual(errors,[]);
  console.log('Passed profile, picks, two-account invite, host-only order, history, two-item order, simulated voice I/O, clear and layout.');
}finally{
  await browser?.close();server?.close();server?.closeAllConnections();await db.close();
}
