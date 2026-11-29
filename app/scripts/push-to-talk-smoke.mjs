import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
// Main's Home shell now owns notebook entry; remain compatible with the earlier direct editor shell.
async function enterNotebookFromHome() {
  await page.locator('.tl-container, button[aria-label="Open My science notebook"]').first().waitFor({ state: 'visible' })
  const note = page.getByRole('button', { name: 'Open My science notebook', exact: true })
  if (await note.isVisible()) await note.click()
}

const output=resolve(import.meta.dirname,'../artifacts/guided/ptt');mkdirSync(output,{recursive:true})
const browser=await chromium.launch({headless:true,executablePath:existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined,args:['--use-gl=angle','--use-angle=swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
const context=await browser.newContext({viewport:{width:1180,height:900},permissions:['microphone'],hasTouch:true})
const page=await context.newPage();page.setDefaultTimeout(25000)
const baseUrl=process.env.BASE_URL||'http://localhost:5188/'
const errors=[],connections=[],transcriptions=[],generatingTurns=[]
let tokenDelay=550,transcript='What does pendulum length mean?'
page.on('pageerror',e=>errors.push(e.message))
await context.addInitScript(()=>{
 window.pttProof={micRequests:0,tracks:[],pcm:0,events:[]};document.addEventListener('pointerdown',e=>window.pttProof.events.push({target:e.target.outerHTML?.slice(0,350),x:e.clientX,y:e.clientY}))
 const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
 navigator.mediaDevices.getUserMedia=async(...args)=>{window.pttProof.micRequests++;const stream=await get(...args);window.pttProof.tracks.push(...stream.getTracks());return stream}
 const Worklet=window.AudioWorkletNode
 window.AudioWorkletNode=class extends Worklet{constructor(...args){super(...args);this.port.addEventListener('message',e=>{if(e.data?.type==='pcm')window.pttProof.pcm++})}}
})
await context.route('**/api/session',r=>r.fulfill({json:{authenticated:true,configured:true,requiresCode:false,csrfToken:'ptt-test',gemini:true,live:true}}))
await context.route('**/api/live-token',async r=>{await new Promise(resolve=>setTimeout(resolve,tokenDelay));tokenDelay=0;await r.fulfill({json:{token:'auth_tokens/ptt-test',model:'gemini-2.5-flash-native-audio-latest',apiVersion:'v1alpha'}})})
await context.route('**/api/gemini',r=>{
 const body=r.request().postDataJSON()
 const audio=body.contents?.flatMap(c=>c.parts||[]).find(p=>p.inlineData?.mimeType==='audio/wav')
 if(!audio)return r.fulfill({status:503,json:{error:'Only transcription is mocked by this fixture'}})
 transcriptions.push({text:transcript,wavBytes:Buffer.from(audio.inlineData.data,'base64').byteLength,systemInstruction:body.systemInstruction})
 return r.fulfill({json:{candidates:[{content:{parts:[{text:transcript}]}}]}})
})
const samples=new Int16Array(4800);for(let i=0;i<samples.length;i++)samples[i]=Math.sin(i*.12)*1000
const pcm=Buffer.from(samples.buffer).toString('base64')
// Block only development HMR so unrelated source edits cannot restart an in-flight mic gesture.
await context.routeWebSocket(url=>url.host===new URL(baseUrl).host,socket=>socket.close())
await context.routeWebSocket(/wss:\/\/generativelanguage\.googleapis\.com\//,socket=>{
 const connection={setup:null,audioPackets:0,activityStarts:0,activityEnds:0,closed:false};connections.push(connection)
 socket.onClose(()=>connection.closed=true)
 socket.onMessage(raw=>{
  const msg=JSON.parse(String(raw))
  if(msg.setup){connection.setup=msg.setup;socket.send(JSON.stringify({setupComplete:{}}))}
  const realtime=msg.realtimeInput
  if(realtime?.audio||realtime?.mediaChunks?.some(p=>p.mimeType?.startsWith('audio/')))connection.audioPackets++
  if(realtime?.activityStart)connection.activityStarts++
  if(realtime?.activityEnd)connection.activityEnds++
  if(msg.clientContent?.turnComplete){
   const text=msg.clientContent.turns?.flatMap(t=>t.parts||[]).map(p=>p.text||'').join(' ')||''
   generatingTurns.push(text)
   socket.send(JSON.stringify({serverContent:{modelTurn:{parts:[{inlineData:{data:pcm,mimeType:'audio/pcm;rate=24000'}}]},outputTranscription:{text:'A longer pendulum has a longer period in this ideal model.'},turnComplete:true}}))
  }
 })
})
async function waitUntil(predicate,label){const end=Date.now()+10000;while(!predicate()){if(Date.now()>end)throw new Error('Timed out: '+label);await page.waitForTimeout(40)}}
// The label flips to 'Stop and send' while recording, so locate the button by class.
const mic=()=>page.locator('button.chalk-pill-mic')
const pressed=()=>page.evaluate(()=>document.querySelector('.chalk-pill-mic')?.getAttribute('aria-pressed'))
const tap=async()=>{const b=await mic().boundingBox();const pt={x:b.x+b.width/2,y:b.y+b.height/2};const cdp=await context.newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]});await page.waitForTimeout(40);await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach()}
const metrics=()=>page.evaluate(()=>({micRequests:window.pttProof.micRequests,pcm:window.pttProof.pcm,liveTracks:window.pttProof.tracks.filter(t=>t.readyState==='live').length}))
async function settlePcm(){let last=-1;for(let i=0;i<20;i++){const now=(await metrics()).pcm;if(now===last)return;last=now;await page.waitForTimeout(150)}}
const tracksStopped=()=>page.waitForFunction(()=>window.pttProof.tracks.every(t=>t.readyState==='ended'))
async function hold(){const b=await mic().boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.waitForFunction(()=>window.pttProof.tracks.some(t=>t.readyState==='live'))}
// A real hold lasts longer than the 450ms tap threshold; shorter presses toggle instead.
async function release(){await page.waitForTimeout(500);await page.mouse.up();await tracksStopped()}
const result={provider:'Mocked Gemini token, Live WebSocket, and transcription; actual Chrome microphone device, AudioWorklet, mouse, touch and keyboard events',checks:{}}
try{
 await page.goto(baseUrl,{waitUntil:'networkidle'})
  await enterNotebookFromHome()
 const welcome=page.getByRole('button',{name:'Open sample notebook',exact:true});if(await welcome.count())await welcome.click()
 await page.getByRole('button',{name:'Ask markr',exact:true}).click()
 await mic().waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('.chalk-pill-mic')?.disabled)
 assert.deepEqual(await metrics(),{micRequests:0,pcm:0,liveTracks:0});result.checks.idleNoMicrophone=true
 assert.equal(await mic().getAttribute('aria-label'),'Tap to talk about the page')
 // iPad: tap to start (while the delayed token/socket is still connecting), keep recording after the
 // finger lifts, survive an iOS-style pointercancel, then tap again to stop and send.
 await tap();await page.waitForFunction(()=>window.pttProof.pcm>=5);assert.equal(await pressed(),'true')
 await mic().dispatchEvent('pointercancel',{pointerId:1,isPrimary:true,pointerType:'touch'});await page.waitForTimeout(250)
 assert.equal((await metrics()).liveTracks,1,'pointercancel must not stop a tapped recording');assert.equal(await mic().getAttribute('aria-label'),'Stop and send')
 await tap();await tracksStopped();await page.waitForFunction(()=>document.querySelector('.chalk-layer-caption')?.textContent?.includes('A longer pendulum'))
 await waitUntil(()=>transcriptions.length===1&&generatingTurns.length===1,'touch toggle transcription');result.checks.touchTapToggle=true;result.checks.touchSurvivesPointerCancel=true
 // Mouse quick click also toggles: recording stays on after mouse-up until the next click.
 {const b=await mic().boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.up()}
 await page.waitForFunction(before=>window.pttProof.pcm>=before+5,(await metrics()).pcm);assert.equal((await metrics()).liveTracks,1)
 await page.mouse.down();await page.mouse.up();await tracksStopped();await waitUntil(()=>transcriptions.length===2&&generatingTurns.length===2,'click toggle transcription');await page.waitForFunction(()=>document.querySelector('.chalk-layer-caption')?.textContent?.includes('A longer pendulum'));result.checks.mouseClickToggle=true
 transcriptions.length=0;generatingTurns.length=0
 await hold();await page.waitForFunction(()=>window.pttProof.pcm>=5);const recording=await metrics();assert.equal(recording.liveTracks,1)
 await release();await page.waitForFunction(()=>document.querySelector('.chalk-layer-caption')?.textContent?.includes('A longer pendulum'))
 // The capture worklet flushes one final tail buffer when recording stops (the app ignores it once
 // capture has ended). Let that settle, then require complete silence while idle.
 await settlePcm()
 const afterRelease=await metrics();await page.waitForTimeout(300);assert.deepEqual(await metrics(),afterRelease);assert.equal(transcriptions.length,1)
 assert(generatingTurns.some(t=>t==='What does pendulum length mean?'));result.checks.pointerHoldRelease=true;result.checks.noIdlePcm=true
 // Escape cancels a recording without sending it.
 await tap();await page.waitForFunction(()=>window.pttProof.tracks.some(t=>t.readyState==='live'));await page.waitForTimeout(250);await page.keyboard.press('Escape');await tracksStopped();await page.waitForTimeout(150)
 assert.equal(transcriptions.length,1);assert.equal(await mic().count(),1,'first Escape must not close Ask markr');result.checks.escapeCancels=true
 const keyboardPcm=(await metrics()).pcm
 await mic().focus();await page.keyboard.down('Space');await page.waitForFunction(()=>document.querySelector('.chalk-pill-mic')?.getAttribute('aria-pressed')==='true');await page.waitForFunction(before=>window.pttProof.pcm>=before+5,keyboardPcm);await page.waitForTimeout(500);await page.keyboard.up('Space');await tracksStopped()
 await page.waitForFunction(()=>document.querySelector('.chalk-layer-caption')?.textContent?.includes('A longer pendulum'))
 await waitUntil(()=>transcriptions.length===2&&generatingTurns.length===2,'keyboard utterance response');assert.equal(transcriptions.length,2);result.checks.keyboardHoldSpace=true
 transcript='Explain this page to me'
 const priorTurns=generatingTurns.length
 const activationPcm=(await metrics()).pcm
 await hold();await page.waitForFunction(before=>window.pttProof.pcm>=before+5,activationPcm);await release()
 await page.locator('.guided-lesson-controls[data-lesson-state="playing"]').waitFor({state:'visible'})
 await page.waitForFunction(()=>document.querySelector('.guided-narration-mode')?.textContent?.includes('Audio explanation'),null,{timeout:20000})
 assert.equal(generatingTurns.length,priorTurns,'Consumed activation must never generate an overlapping Live answer')
 assert(connections.every(c=>c.audioPackets===0),'Notebook speech must be intercepted before Live receives audio')
 result.checks.activationIntercepted=true;result.checks.preparedNarrationStarted=true
 await page.screenshot({path:resolve(output,'guided-activation.png')})
 await page.getByRole('button',{name:'Cancel',exact:true}).click();await tracksStopped()
 assert.equal(await page.locator('.guided-lesson-controls[data-lesson-state="playing"]').count(),0);result.checks.guidedCancel=true
 assert(connections.every(c=>c.setup?.realtimeInputConfig?.automaticActivityDetection?.disabled===true),'Live server VAD must be disabled for every PTT connection')
 assert(transcriptions.every(t=>JSON.stringify(t.systemInstruction).includes('LANGUAGE POLICY')))
 assert.deepEqual(errors,[])
 Object.assign(result,{metrics:await metrics(),connections:connections.map(({setup,...state})=>({...state,serverVadDisabled:setup?.realtimeInputConfig?.automaticActivityDetection?.disabled,englishPolicy:JSON.stringify(setup?.systemInstruction).includes('LANGUAGE POLICY')})),transcriptions:transcriptions.map(({text,wavBytes})=>({text,wavBytes})),generatingTurns,errors})
 writeFileSync(resolve(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2))
}catch(error){await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});writeFileSync(resolve(output,'failure.json'),JSON.stringify({error:error.message,errors,connections,transcriptions,generatingTurns,metrics:await metrics().catch(()=>null),events:await page.evaluate(()=>window.pttProof.events).catch(()=>null)},null,2));throw error}finally{await browser.close()}
