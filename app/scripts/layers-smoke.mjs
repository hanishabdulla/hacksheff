import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const output = resolve(import.meta.dirname, '../artifacts/layers'); mkdirSync(output, { recursive: true })
const browser = await chromium.launch({headless:true,executablePath:existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined,args:['--use-gl=angle','--use-angle=swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
const context = await browser.newContext({viewport:{width:1180,height:820},permissions:['microphone']})
const page = await context.newPage();page.setDefaultTimeout(25000)
const errors=[], requests=[], connections=[], toolResults=[]
let pendingQuestion = null
page.on('pageerror',e=>errors.push(e.message))
page.on('request',r=>requests.push(new URL(r.url()).pathname))
await context.addInitScript(()=>{window.micRequests=0;window.liveTracks=[];const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async(...args)=>{window.micRequests++;const stream=await get(...args);window.liveTracks.push(...stream.getTracks());return stream}})
await context.route('**/api/session',route=>route.fulfill({json:{authenticated:true,configured:true,requiresCode:false,csrfToken:'layers-test',gemini:true,live:true}}))
await context.route('**/api/live-token',route=>route.fulfill({json:{token:'auth_tokens/layers-test',model:'gemini-2.5-flash-native-audio-latest',apiVersion:'v1alpha'}}))
await context.route('**/api/gemini',route=>{
 const body=route.request().postDataJSON(); const text=body.contents[0].parts.find(p=>p.text)?.text||''
 if(text.startsWith('Locate each requested target')){
  const targets=JSON.parse(text.split('image: ')[1].split('. Treat image')[0])
  return route.fulfill({json:{candidates:[{content:{parts:[{text:JSON.stringify({targets:targets.map(t=>({id:t.id,found:true,box_2d:t.target.includes('bottom')?[780,140,820,430]:[120,130,165,470]}))})}]}}]}})
 }
 return route.fulfill({status:503,json:{error:'Structured interpretation not part of this fixture'}})
})
const samples=new Int16Array(4800);for(let i=0;i<samples.length;i++)samples[i]=Math.sin(i*.12)*1000
const pcm=Buffer.from(samples.buffer).toString('base64')
await context.routeWebSocket(/wss:\/\/generativelanguage\.googleapis\.com\//,socket=>{
 const connection={setup:null,frames:0,texts:[],closed:false};connections.push(connection)
 socket.onClose(()=>connection.closed=true)
 let turn=0
 const respond = text => {
   turn++
   connection.texts.push(text)
   socket.send(JSON.stringify({serverContent:{inputTranscription:{text}}}))
   socket.send(JSON.stringify({serverContent:{modelTurn:{parts:[{inlineData:{data:pcm,mimeType:'audio/pcm;rate=24000'}}]},outputTranscription:{text:turn>1?'Let’s look at the next step.':'Let’s connect the top idea to the bottom equation.'},turnComplete:true}}))
   if(!text.includes('no marks'))socket.send(JSON.stringify({toolCall:{functionCalls:[{id:`mark-${connections.length}-${turn}`,name:'annotate_page',args:{marks:text.includes('something new')?[{kind:'box',target:'bottom equation',spokenCue:'top idea'}]:[{kind:'circle',target:turn>1?'bottom equation':'top equation',spokenCue:turn>1?'next step':'top idea'},{kind:'note',target:turn>1?'bottom equation':'top equation',spokenCue:turn>1?'next step':'top idea',text:turn>1?'Which rule applies?':'Force = mass x acceleration'}]}}]}}))
 }
 socket.onMessage(raw=>{
  const msg=JSON.parse(String(raw))
  if(msg.setup){connection.setup=msg.setup;socket.send(JSON.stringify({setupComplete:{}}))}
  if(msg.realtimeInput?.video || msg.realtimeInput?.mediaChunks?.some(p=>p.mimeType?.startsWith('image/')))connection.frames++
  if(msg.toolResponse){toolResults.push(msg.toolResponse);return}
  if(pendingQuestion && (msg.realtimeInput?.audio || msg.realtimeInput?.mediaChunks?.some(p=>p.mimeType?.startsWith('audio/')))){
    const text=pendingQuestion;pendingQuestion=null;respond(text)
  }
 })
})
async function editor(){await page.waitForFunction(()=>{let f=document.querySelector('.tl-container');if(!f)return false;f=f[Object.keys(f).find(k=>k.startsWith('__reactFiber'))];for(;f;f=f.return)for(const e of[f.memoizedProps?.editor,f.memoizedProps?.value,f.memoizedProps?.value?.editor])if(e?.getCurrentPageShapes){window.layerEditor=e;return true}return false})}
const marks=()=>page.evaluate(()=>window.layerEditor.getCurrentPageShapes().filter(s=>s.type==='chalk-mark'))
async function send(text){
 pendingQuestion=text
 const start=page.getByRole('button',{name:'Start page microphone',exact:true})
 if(await start.count())await start.click()
 for(let i=0;i<100&&pendingQuestion;i++)await page.waitForTimeout(100)
 assert.equal(pendingQuestion,null,'Microphone PCM should deliver the spoken fixture turn')
}
async function waitCompleted(n){await page.waitForFunction(n=>window.layerEditor.getCurrentPageShapes().filter(s=>s.type==='chalk-mark'&&s.props.progress===1).length>=n,n,{timeout:45000})}
try{
 await page.goto(process.env.BASE_URL||'http://localhost:5188/',{waitUntil:'networkidle'})
 await page.getByRole('button',{name:'Start with a blank page',exact:true}).click();await editor()
 const firstPage=await page.evaluate(async()=>{const {createShapeId,toRichText}=await import('/scripts/browser-test-tools.ts');for(const[y,text]of[[170,'F = m a — top equation'],[1040,'a = F / m — bottom equation']])window.layerEditor.createShape({id:createShapeId(),type:'text',x:130,y,props:{richText:toRichText(text),size:'m',color:'orange'}});return window.layerEditor.getCurrentPageId()})
 await page.getByRole('button',{name:'Ask Chalk',exact:true}).click();await page.getByRole('button',{name:'Start page microphone',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('.chalk-pill-mic')?.disabled)
 assert.equal(await page.evaluate(()=>window.micRequests),0)
 assert.equal(await page.locator('.ask-chalk input').count(),0)
 assert.equal(await page.locator('.ask-chalk button').count(),5,'Only four colours and the microphone appear initially')
 const pill=await page.locator('.chalk-voice-pill').boundingBox();const trigger=await page.locator('#ask-chalk-trigger').boundingBox();assert.ok(pill.width<280&&pill.y>trigger.y+trigger.height&&pill.y<trigger.y+trigger.height+20)
 await send('Explain the entire page')
 await page.waitForFunction(()=>window.layerEditor.getCurrentPageShapes().some(s=>s.type==='chalk-mark'&&s.props.progress>0&&s.props.progress<1))
 const partial=await marks();assert.ok(partial.some(s=>s.props.progress<1),'Actual stroke progress must be observable')
 await waitCompleted(2)
 assert.ok((await marks()).every(s=>s.props.color==='#c87838'))
 assert.equal(await page.evaluate(()=>window.micRequests),1,'Only explicit mic tap opens the microphone')
 assert.equal(await page.getByRole('button',{name:'Hide orange annotations',exact:true}).count(),1)
 assert.equal(await page.getByRole('button',{name:'Hide blue annotations',exact:true}).count(),0,'Unused colours have no visibility control')
 assert.ok(connections[0].frames>0,'Entire page image was sent')
 const initial=JSON.stringify(connections[0].setup);assert.ok(initial.includes('bottom equation'),'Offscreen page text is included')
 await send('Follow up on the bottom equation');await waitCompleted(4)
 const orange=await marks();const orangeSession=orange[0].meta.chalkLayer.sessionId
 await page.getByRole('button',{name:'Blue conversation',exact:true}).click();await send('Find a mistake on this page');await waitCompleted(6)
 const all=await marks();assert.equal(new Set(all.map(s=>s.meta.chalkLayer.sessionId)).size,2)
 assert.ok(all.filter(s=>s.meta.chalkLayer.sessionId!==orangeSession).every(s=>s.props.color==='#436a9d'))
 assert.ok(!JSON.stringify(connections[1].setup).includes('Follow up on the bottom equation'),'Blue has independent history')
 await page.getByRole('button',{name:'Hide orange annotations',exact:true}).click()
 const hidden=await page.evaluate(()=>{const e=window.layerEditor;return e.getCurrentPageShapes().map(s=>({type:s.type,hidden:e.isShapeHidden(s),session:s.meta.chalkLayer?.sessionId}))})
 assert.ok(hidden.filter(s=>s.session===orangeSession).every(s=>s.hidden))
 assert.ok(hidden.filter(s=>s.type==='text').every(s=>!s.hidden),'Same-colour student writing stays visible')
 await page.getByRole('button',{name:'Show orange annotations',exact:true}).click()
 await page.getByRole('button',{name:'Orange conversation',exact:true}).click()
 await send('Continue, no marks');await page.waitForTimeout(300)
 assert.ok(JSON.stringify(connections[2].setup).includes('Follow up on the bottom equation'),'Resuming orange restores history')
 await page.getByRole('button',{name:'Stop page conversation',exact:true}).click()
 await page.waitForFunction(()=>window.liveTracks.every(t=>t.readyState==='ended'))
 await send('Draw something new near the bottom')
 await page.waitForFunction(()=>window.layerEditor.getCurrentPageShapes().some(s=>s.type==='chalk-mark'&&s.props.progress<1))
 await page.getByRole('button',{name:'Blue conversation',exact:true}).click()
 await page.waitForTimeout(300)
 assert.ok((await marks()).every(s=>s.props.progress===1),'Canceled strokes leave no incomplete artifacts')
 await page.getByRole('button',{name:'Add page',exact:true}).first().click();await page.waitForTimeout(300)
 assert.equal((await marks()).length,0)
 await page.evaluate(id=>{window.layerEditor.setCurrentPage(id)},firstPage)
 await page.waitForTimeout(600)
 if(!await page.locator('.ask-chalk').count())await page.getByRole('button',{name:'Ask Chalk',exact:true}).click()
 const before=await marks();assert.equal(before.length,6)
 await page.waitForFunction(()=>!document.querySelector('.chalk-pill-mic')?.disabled)
 await page.screenshot({path:resolve(output,'layers-landscape.png')})
 await page.setViewportSize({width:820,height:1180});await page.screenshot({path:resolve(output,'layers-portrait.png')})
 await page.waitForTimeout(1400);await page.reload({waitUntil:'networkidle'});await editor()
 await page.getByRole('button',{name:'Ask Chalk',exact:true}).click();await page.getByRole('button',{name:'Start page microphone',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('.chalk-pill-mic')?.disabled)
 assert.equal((await marks()).length,6,'Layer marks persisted after reload')
 const sessions=await page.evaluate(()=>window.layerEditor.getCurrentPage().meta.chalkLayers)
 assert.equal(Object.keys(sessions.sessions).length,2);assert.ok(sessions.sessions.orange.history.length>=4)
 await context.setOffline(true);await page.getByRole('button',{name:'Hide orange annotations',exact:true}).click();await page.getByRole('button',{name:'Show orange annotations',exact:true}).click()
 page.once('dialog',dialog=>dialog.dismiss())
 await page.getByRole('button',{name:'Blue conversation',exact:true}).click({button:'right'})
 assert.equal((await marks()).length,6)
 page.once('dialog',dialog=>dialog.accept())
 await page.getByRole('button',{name:'Blue conversation',exact:true}).click({button:'right'})
 assert.equal((await marks()).length,4,'Only active blue marks were cleared')
 assert.equal(await page.evaluate(()=>window.layerEditor.getCurrentPageShapes().filter(s=>s.type==='text').length),2)
 assert.ok(!requests.some(p=>p.includes('/api/tts')))
 assert.deepEqual(errors,[])
 writeFileSync(resolve(output,'result.json'),JSON.stringify({provider:'Mocked Gemini Live WebSocket and grounding; real browser/audio/persistence/pointer APIs',sessions:2,marks:6,entirePage:true,progressive:true,microphoneRequests:await page.evaluate(()=>window.micRequests),cleanup:true,errors,toolResults,connections:connections.map(c=>({frames:c.frames,texts:c.texts.length,closed:c.closed}))},null,2))
 console.log('[layers] Page-wide context, independent colours/history, real stroke progression, visibility, same-colour student ink, mic opt-in/cleanup, cancellation, page/reload persistence and offline controls passed')
}catch(error){await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});writeFileSync(resolve(output,'failure.json'),JSON.stringify({error:error.message,errors,connections,toolResults},null,2));throw error}finally{await browser.close()}
