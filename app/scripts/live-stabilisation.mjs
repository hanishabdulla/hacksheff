// Real provider tests: fresh profile, same-origin server credentials only. Real interpretation; Live read-aloud disabled in this source-edit probe.
import assert from 'node:assert/strict'
import { launch,boot,editor,lasso,ask,outlines,shapes,save,dir } from './stabilisation-browser-helpers.mjs'
const {browser,page,context,errors}=await launch()
await context.route('**/api/live-token',r=>r.fulfill({status:503,json:{error:'Voice tested separately; source-edit run retains written answers.'}}))
const results=[],cloud=[],diagnostics=[]
await page.exposeFunction('recordAuditStage',e=>diagnostics.push(e))
await page.addInitScript(()=>window.addEventListener('chalk-diagnostic',e=>window.recordAuditStage(e.detail)))
await page.evaluate(()=>window.addEventListener('chalk-diagnostic',e=>window.recordAuditStage(e.detail)))
const starts=new Map()
page.on('request',r=>{if(r.url().endsWith('/api/gemini')&&r.method()==='POST')starts.set(r,performance.now())})
page.on('response',async r=>{if(!starts.has(r.request()))return;try{const body=await r.json();const text=body.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('');let parsed;try{parsed=JSON.parse(text)}catch{}cloud.push({status:r.status(),ms:Math.round(performance.now()-starts.get(r.request())),interpretation:parsed});save('cloud-responses',cloud)}catch{}})
async function add(family){return page.evaluate(async family=>{
 const {createShapeId}=await import('/scripts/browser-test-tools.ts'),ed=window.auditEditor,ids={}
 const line=(name,x,y,dx,dy)=>{const id=createShapeId();ed.createShape({id,type:'line',x,y,props:{color:'black',size:'s',points:{a:{id:'a',index:'a1',x:0,y:0},b:{id:'b',index:'a2',x:dx,y:dy}}}});ids[name]=id}
 const circle=(name,x,y,d,color)=>{const id=createShapeId();ed.createShape({id,type:'geo',x,y,props:{geo:'ellipse',w:d,h:d,color,fill:'solid',size:'s'}});ids[name]=id}
 ed.run(()=>{if(family==='pendulum'){line('ceiling',100,200,220,0);line('rod',195,200,45,200);circle('bob',222,382,36,'red')}else{circle('driver',490,295,90,'red');circle('driven',580,250,180,'blue')}})
 return ids
 },family)}
async function attachments(){return page.evaluate(()=>window.auditEditor.getCurrentPageShapes().filter(s=>s.type==='attachment').map(s=>({id:s.id,x:s.x,y:s.y,props:{scene:s.props.scene,pinned:s.props.pinned,title:s.props.title},meta:{chalkSync:s.meta.chalkSync}})))}
async function screenshot(name){try{await page.screenshot({path:`${dir}/${name}`,timeout:8000})}catch(error){save('screenshot-warning',{name,message:error.message.slice(0,180)})}}
async function generated(family,bounds){await lasso(page,bounds);await screenshot(family+'-source.png');await ask(page,`Simulate this ${family} from exactly the selected drawing. Preserve labelled quantities, colours and physical object counts; choose useful controls.`);console.log('Submitted initial '+family);const deadline=Date.now()+120000;let a;for(let i=0;i<260 && Date.now()<deadline;i++){await page.waitForTimeout(400);a=(await attachments()).filter(s=>s.props.scene).find(s=>JSON.parse(s.props.scene).family===family);if(a)break;if(i%10===0){const message=await page.locator('.context-explore').innerText();console.log('Initial '+family+': '+message.slice(-200));if(/took too long|could not|not configured|demo access/i.test(message))throw new Error(message.slice(-280))}}assert(a,`${family} initial generation failed`);await page.getByRole('button',{name:'Dismiss Explore prompt'}).click();return a}
async function transaction(name,id,edit,check){
 const allBefore=await attachments(),before=allBefore.find(s=>s.id===id),start=performance.now(),index=diagnostics.length,requestIndex=cloud.length
 await edit();let after
 for(let i=0;i<330;i++){await page.waitForTimeout(400);after=(await attachments()).find(s=>s.id===id);if(after?.meta.chalkSync?.status==='error')break;if(after?.props.scene!==before.props.scene&&after?.meta.chalkSync?.status==='idle')break}
 const valid=after?.props.scene!==before.props.scene&&after?.meta.chalkSync?.status==='idle';const scene=JSON.parse(after.props.scene)
 let faithful=false,reason='';try{assert(valid,'no valid applied revision');check(scene);const prior=JSON.parse(before.props.scene),oldIds=new Set(prior.objects.map(o=>o.id)),newIds=new Set(scene.objects.map(o=>o.id));if(newIds.size>=oldIds.size)for(const id of oldIds)assert(newIds.has(id),'unchanged object lost ID');else for(const id of newIds)assert(oldIds.has(id),'remaining object lost ID');assert.equal(after.x,before.x);assert.equal(after.y,before.y);assert.equal(after.props.pinned,before.props.pinned);for(const other of allBefore.filter(s=>s.id!==id))assert.equal((await attachments()).find(s=>s.id===other.id).props.scene,other.props.scene);faithful=true}catch(e){reason=e.message}
 const stages=diagnostics.slice(index),entry={name,valid,faithful,reason,ms:Math.round(performance.now()-start),firstAttempt:stages.some(e=>e.stage==='validation'&&e.outcome==='error')?false:valid,status:after?.meta.chalkSync,scene,stages,cloudRequests:cloud.length-requestIndex}
 results.push(entry);save('edit-transactions',results);console.log(JSON.stringify({name,valid,faithful,firstAttempt:entry.firstAttempt,ms:entry.ms,reason}));assert(faithful,`${name}: ${reason}`)
}
let p,g,pi,gi,pLabel,pMass,gRpm,added=[]
try{
 await boot(page);await editor(page)
 assert.equal(await page.evaluate(()=>localStorage.getItem('chalk_gemini_api_key')),null)
 pi=await add('pendulum');pLabel=await outlines(page,'L = 1.25 m',260,300,23);pMass=await outlines(page,'m = 0.8 kg',150,460,23)
 p=await generated('pendulum',{x:85,y:170,w:300,h:335})
 gi=await add('gears');await outlines(page,'20 teeth',470,465,23);await outlines(page,'40 teeth',660,465,23);gRpm=await outlines(page,'input 62 rpm',480,525,23);await outlines(page,'meshing spur gears',465,210,24)
 g=await generated('gears',{x:445,y:170,w:420,h:405})
 save('initial-scenes',[JSON.parse(p.props.scene),JSON.parse(g.props.scene)])
 const bobs=n=>s=>assert.equal(s.objects.filter(o=>o.kind==='bob').length,n)
 const gears=n=>s=>assert.equal(s.objects.filter(o=>o.kind==='gear').length,n)
 await transaction('pendulum-add-second',p.id,async()=>{added=await page.evaluate(async()=>{const{createShapeId}=await import('/scripts/browser-test-tools.ts'),ed=window.auditEditor,a=createShapeId(),b=createShapeId();ed.run(()=>{ed.createShape({id:a,type:'line',x:240,y:400,props:{color:'black',size:'s',points:{a:{id:'a',index:'a1',x:0,y:0},b:{id:'b',index:'a2',x:40,y:150}}}});ed.createShape({id:b,type:'geo',x:265,y:535,props:{geo:'ellipse',w:30,h:30,color:'green',fill:'solid',size:'s'}})});return[a,b]});},bobs(2))
 await transaction('pendulum-remove-second',p.id,()=>page.evaluate(ids=>{window.auditEditor.deleteShapes(ids)},added),bobs(1))
 await transaction('pendulum-length-label',p.id,async()=>{await page.evaluate(ids=>{window.auditEditor.deleteShapes(ids)},pLabel);pLabel=await outlines(page,'L = 1.6 m',260,300,23)},s=>assert(Math.abs(s.connections[0].length-1.6)<0.015))
 await transaction('pendulum-blue-bob',p.id,()=>page.evaluate(id=>{window.auditEditor.updateShape({id,type:'geo',props:{color:'blue'}})},pi.bob),s=>{const c=s.objects.find(o=>o.kind==='bob').color;assert(parseInt(c.slice(5,7),16)>parseInt(c.slice(1,3),16),c)})
 await page.waitForTimeout(1200);await page.reload({waitUntil:'networkidle'});await editor(page);await page.evaluate(()=>document.fonts.ready.then(()=>true));await page.waitForTimeout(1200)
 await transaction('pendulum-mass-after-reload',p.id,async()=>{await page.evaluate(ids=>{window.auditEditor.deleteShapes(ids)},pMass);pMass=await outlines(page,'m = 1.1 kg',150,460,23)},s=>assert.equal(s.objects.find(o=>o.kind==='bob').mass,1.1))
 await transaction('gear-add-third',g.id,async()=>{added=await page.evaluate(async()=>{const{createShapeId}=await import('/scripts/browser-test-tools.ts'),id=createShapeId();window.auditEditor.createShape({id,type:'geo',x:760,y:295,props:{geo:'ellipse',w:90,h:90,color:'green',fill:'solid',size:'s'}});return[id]})},gears(3))
 await transaction('gear-remove-third',g.id,()=>page.evaluate(ids=>{window.auditEditor.deleteShapes(ids)},added),s=>{gears(2)(s);assert.equal(s.connections.length,1)})
 await transaction('gear-green-driver',g.id,()=>page.evaluate(id=>{window.auditEditor.updateShape({id,type:'geo',props:{color:'green'}})},gi.driver),s=>{const c=s.objects.find(o=>o.driver).color;assert(parseInt(c.slice(3,5),16)>parseInt(c.slice(1,3),16),c)})
 await transaction('gear-rpm-label',g.id,async()=>{await page.evaluate(ids=>{window.auditEditor.deleteShapes(ids)},gRpm);gRpm=await outlines(page,'input 84 rpm',480,525,23)},s=>assert.equal(s.objects.find(o=>o.driver).rpm,84))
 await page.waitForTimeout(1200);await page.reload({waitUntil:'networkidle'});await editor(page);await page.evaluate(()=>document.fonts.ready.then(()=>true));await page.waitForTimeout(1200)
 await transaction('gear-blue-driven-after-reload',g.id,()=>page.evaluate(id=>{window.auditEditor.updateShape({id,type:'geo',props:{color:'violet'}})},gi.driven),s=>{const c=s.objects.find(o=>o.kind==='gear'&&!o.driver).color;assert.notEqual(c,'#0000ff');assert.notEqual(c,'#3b82f6')})
 await screenshot('live-complete.png')
 save('summary',{transactions:results.length,firstAttempt:results.filter(r=>r.firstAttempt&&r.faithful).length,recovered:results.filter(r=>!r.firstAttempt&&r.faithful).length,failures:results.filter(r=>!r.faithful).length,errors})
}catch(error){save('interrupted',{message:error.message,results,errors});await screenshot('interrupted.png');throw error}finally{await browser.close()}
