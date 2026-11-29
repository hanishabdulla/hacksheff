import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
const skipping=process.env.SKIP_TO_SIMULATION==='1'
const base=process.env.BASE_URL||'http://localhost:5188',output=process.env.ARTIFACT_DIR||'artifacts/smoke-notebook/browser'
mkdirSync(output,{recursive:true})
const audio=JSON.parse(readFileSync('public/lessons/audio/manifest.json','utf8'))
const wavs=new Map(Object.values(audio.clips).map(c=>[c.url,readFileSync('public'+c.url)]))
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required']})
const context=await browser.newContext({viewport:{width:1280,height:960},reducedMotion:'reduce'})
const page=await context.newPage();page.setDefaultTimeout(30000)
const errors=[],generation=[];page.on('pageerror',e=>errors.push(e.message))
await context.addInitScript(()=>{const play=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(...a){this.playbackRate=16;return play.apply(this,a)};try{speechSynthesis.getVoices=()=>[]}catch{}})
await page.routeWebSocket(url=>url.host===new URL(base).host,s=>s.close())
await page.route('**/api/**',r=>{const p=new URL(r.request().url()).pathname;if(p==='/api/telemetry/batch')return r.fulfill({json:{ok:true}});if(p==='/api/session')return r.fulfill({json:{authenticated:true,configured:true,requiresCode:false,csrfToken:'smoke',gemini:true,live:true}});if(p==='/api/live-token'&&r.request().method()==='GET')return r.fulfill({json:{configured:true}});generation.push(p);return r.abort()})
// Actual packaged WAV bytes, served by this fixture to avoid filesystem/network timing in a routing test.
await page.route('**/lessons/audio/*.wav',r=>r.fulfill({contentType:'audio/wav',body:wavs.get(new URL(r.request().url()).pathname)}))
async function findEditor(){await page.waitForFunction(()=>{let f=document.querySelector('.tl-container');if(!f)return false;f=f[Object.keys(f).find(k=>k.startsWith('__reactFiber'))];for(;f;f=f.return)for(const e of[f.memoizedProps?.editor,f.memoizedProps?.value,f.memoizedProps?.value?.editor])if(e?.getCurrentPageShapes){window.smokeEditor=e;return true}return false})}
async function noModes(){assert.equal(await page.locator('[data-lesson-action="start"]').count(),0);assert(!/guided lessons?|normal lessons?|prepared visual lesson|prepared guided lesson/i.test(await page.locator('body').innerText()))}
async function home(){await page.getByRole('button',{name:'Back to notes library',exact:true}).click()}
const result={fixture:'Accelerated16×/reduced motion; actual registered Ask markr transcript callback, ink, saved notebook and runtimes. Provider/microphone transcription bypassed. Genuine WAV bytes served locally by fixture.',routes:[]}
try{
 await page.goto(base,{waitUntil:'networkidle'});await noModes()
 await page.getByRole('button',{name:'Open Smoke notebook',exact:true}).click();await findEditor();console.log('Smoke notebook opened')
 const initial=await page.evaluate(()=>({pages:window.smokeEditor.getPages().map(p=>({id:p.id,name:p.name,subject:p.meta.guidedLesson?.id})),key:JSON.parse(localStorage.getItem('markr-library-v1')).notes.find(n=>n.title==='Smoke notebook').persistenceKey}))
 assert.deepEqual(initial.pages.map(p=>p.subject),['pendulum','dijkstra','gears','piston','engine']);assert.equal(initial.key,'markr-smoke-notebook-v1');await noModes()
 await page.getByRole('button',{name:'Show pages',exact:true}).click();await page.locator('.add-page').click()
 const extra=await page.evaluate(()=>({id:window.smokeEditor.getCurrentPageId(),count:window.smokeEditor.getPages().length,shapes:window.smokeEditor.getCurrentPageShapes().length}));assert.equal(extra.count,6);assert.equal(extra.shapes,0)
 const close=page.getByRole('button',{name:'Close pages',exact:true});if(await close.isVisible())await close.click()
 const point=await page.evaluate(()=>window.smokeEditor.pageToScreen({x:300,y:300}));await page.mouse.move(point.x,point.y);await page.mouse.down();await page.mouse.move(point.x+60,point.y+18,{steps:12});await page.mouse.up()
 const ink=await page.evaluate(()=>window.smokeEditor.getCurrentPageShapes().filter(s=>s.type==='draw').map(s=>JSON.stringify(s)));assert(ink.length>0)
 await page.waitForTimeout(1500);await page.reload({waitUntil:'networkidle'});await page.getByRole('button',{name:'Open Smoke notebook',exact:true}).click();await findEditor()
 assert.equal(await page.evaluate(()=>window.smokeEditor.getPages().length),6)
 assert.deepEqual(await page.evaluate(id=>[...window.smokeEditor.getPageShapeIds(id)].map(s=>window.smokeEditor.getShape(s)).filter(s=>s.type==='draw').map(s=>JSON.stringify(s)),extra.id),ink)
 result.persistence={sixPagesAfterReload:true,nativeInkPreserved:true};console.log('Added page and native ink persisted after reload')
 for(const source of initial.pages.filter(p=>!process.env.LESSON_IDS||process.env.LESSON_IDS.split(',').includes(p.subject))){
  await page.evaluate(()=>{window.smokeCaptions=[];new MutationObserver(()=>{const text=document.querySelector('.guided-caption')?.textContent;if(text&&!window.smokeCaptions.includes(text))window.smokeCaptions.push(text)}).observe(document.body,{childList:true,subtree:true,characterData:true})})
  await page.evaluate(id=>{window.smokeEditor.setCurrentPage(id)},source.id)
  await page.getByRole('button',{name:'Ask markr',exact:true}).click();await page.locator('.chalk-pill-mic').waitFor()
  const consumed=await page.evaluate(async()=>{const n=document.querySelector('.chalk-pill-mic');let f=n[Object.keys(n).find(k=>k.startsWith('__reactFiber'))];for(;f;f=f.return)if(f.type?.name==='AskChalk')for(let h=f.memoizedState;h;h=h.next){const o=h.memoizedState?.current;if(o?.workspaceKind==='notebook'&&o.onCompletedUtterance)return await o.onCompletedUtterance('Explain this page to me.')}throw new Error('Actual voice callback missing')});assert.equal(consumed,true)
  if(skipping){
   await page.locator('[data-lesson-action="skip-simulation"]').waitFor()
   if(source.subject==='pendulum'){
    await page.waitForFunction(()=>window.smokeEditor.getCurrentPageShapes().some(s=>s.type==='chalk-mark'&&s.props.progress>0&&s.props.progress<1))
    await page.locator('[data-lesson-action="pause"]').click()
    await page.waitForFunction(()=>document.querySelector('[data-lesson-state]')?.dataset.lessonState==='paused')
   }
   await page.locator('[data-lesson-action="skip-simulation"]').click()
  }
  const began=Date.now();while(Date.now()-began<120000){const state=await page.locator('[data-lesson-state]').getAttribute('data-lesson-state');if(state==='error')throw new Error(await page.locator('.guided-lesson-controls').innerText());if(state==='complete')break;const next=page.locator('[data-lesson-action="continue"]');if(await next.isVisible())await next.click();await page.waitForTimeout(100)}
  const actual=await page.evaluate(()=>{const e=window.smokeEditor,m=e.getCurrentPageShapes().filter(s=>s.type==='chalk-mark'),w=document.querySelector('[data-lesson-workspace]'),a=e.getCurrentPageShapes().find(s=>s.type==='attachment');return{state:document.querySelector('[data-lesson-state]')?.dataset.lessonState,page:e.getCurrentPageId(),count:e.getPages().length,marks:m.length,notes:m.filter(s=>s.meta.markKind==='note').length,ready:w?.dataset.ready,workspace:w?.dataset.lessonWorkspace,explode:w?.dataset.explodeAmount,section:w?.dataset.sectionAmount,graph:document.querySelector('[data-lesson-result]')?.textContent,parameters:a?.props.scene?JSON.parse(a.props.scene).parameters:null}})
  assert.equal(actual.state,'complete');assert.equal(actual.page,source.id);assert.equal(actual.count,6);if(skipping)assert(actual.marks<27);else assert(actual.marks>=27&&actual.notes>=8);assert.equal(actual.ready,'true');await noModes()
  if(source.subject==='pendulum')assert.equal(actual.parameters.find(p=>p.id==='length-rod-1').value,4)
  if(source.subject==='gears')assert.equal(actual.parameters.find(p=>p.id==='driven-teeth').value,60)
  if(source.subject==='dijkstra')assert.match(actual.graph,/total cost 12/)
  if(source.subject==='piston')assert(Math.abs(Number(actual.explode)-.75)<.01)
  if(source.subject==='engine')assert(Math.abs(Number(actual.section)-.42)<.01)
  if(skipping){
   const launchSpoken=await page.evaluate(async id=>{const {LESSONS}=await import('/src/lessons/definitions.ts');const text=LESSONS[id].segments.find(s=>s.id==='launch').beats[0].text;return window.smokeCaptions.includes(text)},source.subject)
   assert(launchSpoken,'Skip must narrate the experiment introduction, not jump silently to the workspace')
  }
  await page.screenshot({path:output+'/'+source.subject+'.png'});result.routes.push({subject:source.subject,skipped:skipping,...actual});console.log(source.subject+': phrase → '+actual.marks+' marks/'+actual.notes+' notes → '+actual.workspace)
  await page.getByRole('button',{name:'Dismiss',exact:true}).click();await page.locator('button[aria-label="Close 3D panel"],button[aria-label="Close viewer"],button[aria-label="Close graph workshop"]').first().click();await page.locator('[data-lesson-workspace]').waitFor({state:'detached'})
 }
 await page.getByRole('button',{name:'Notebook menu',exact:true}).click();await page.locator('.library-popover').getByRole('button',{name:'Smoke notebook',exact:true}).click();assert.equal(await page.evaluate(()=>window.smokeEditor.getPages().length),6)
 await home();await page.getByRole('button',{name:'Open My science notebook',exact:true}).click();await findEditor();assert.equal(await page.evaluate(()=>window.smokeEditor.getPages().length),5)
 await page.getByRole('button',{name:'Notebook menu',exact:true}).click();await page.locator('.library-popover').getByRole('button',{name:'Smoke notebook',exact:true}).click();await findEditor();assert.equal(await page.evaluate(()=>window.smokeEditor.getPages().length),6);await noModes()
 result.switching={menuOpensSmoke:true,otherNotebookIndependent:true};assert.deepEqual(errors,[]);assert.deepEqual(generation,[])
 writeFileSync(output+'/result.json',JSON.stringify({...result,passed:true,errors,generation},null,2));console.log('Smoke notebook checks passed')
}catch(e){writeFileSync(output+'/failure.json',JSON.stringify({...result,error:e.message,errors,generation,body:await page.locator('body').innerText().catch(()=>null)},null,2));await page.screenshot({path:output+'/failure.png'}).catch(()=>{});throw e}finally{await browser.close()}
