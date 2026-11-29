import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'
import { boot,outlines,lasso,save,dir,chrome } from './stabilisation-browser-helpers.mjs'
const base=process.env.CHALK_URL||'http://localhost:5187'
const sessionResponse=await fetch(base+'/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(process.env.CHALK_DEMO_CODE?{code:process.env.CHALK_DEMO_CODE}:{})})
const session=await sessionResponse.json(),cookie=sessionResponse.headers.get('set-cookie')?.split(';')[0]
assert(session.authenticated,'Live input speech needs configured demo access')
const speech='Please explain my derivative mistake in the second term.'
const started=performance.now(),response=await fetch(base+'/api/tts',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,'X-Chalk-CSRF':session.csrfToken},body:JSON.stringify({text:speech})}),audio=await response.json()
assert.equal(response.status,200);assert(audio.audio_base64)
writeFileSync(dir+'/question.mp3',Buffer.from(audio.audio_base64,'base64'))
execFileSync(process.env.FFMPEG||'/opt/homebrew/bin/ffmpeg',['-y','-loglevel','error','-i',dir+'/question.mp3','-af','apad=pad_dur=3','-ac','1','-ar','44100','-c:a','pcm_s16le',dir+'/question.wav'])
const result={syntheticInputSpeechMs:Math.round(performance.now()-started),providerMocks:false,physicalMicrophone:false}
const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+dir+'/question.wav']})
const context=await browser.newContext({viewport:{width:1440,height:1000},permissions:['microphone']})
await context.addInitScript(()=>{if(window.top!==window)return;window.voiceMicCalls=0;const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=(...args)=>{window.voiceMicCalls++;return get(...args)}})
const page=await context.newPage(),events=[],errors=[];page.setDefaultTimeout(25000)
page.on('pageerror',e=>errors.push(e.message))
page.on('request',r=>{if(r.url().endsWith('/api/gemini')&&r.method()==='POST'){const body=r.postDataJSON();events.push({kind:'request',parts:body.contents?.[0]?.parts?.map(p=>({mime:p.inlineData?.mimeType||'text',base64Characters:p.inlineData?.data?.length||0}))})}})
page.on('response',async r=>{try{if(r.url().endsWith('/api/gemini')&&r.request().method()==='POST'){const body=await r.json();const text=body.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('');let interpretation;try{interpretation=JSON.parse(text)}catch{}events.push({kind:'interpretation',status:r.status(),interpretation})}if(r.url().endsWith('/api/tts')){const body=await r.json();events.push({kind:'speech',status:r.status(),audioBytes:body.audio_base64?Buffer.from(body.audio_base64,'base64').length:0,alignedCharacters:body.alignment?.characters?.length||0})}}catch{}})
try{
 await page.goto(base,{waitUntil:'networkidle'});await boot(page)
 await outlines(page,'f(x) = x^3 + 7x^2',110,260);await outlines(page,"f'(x) = 3x^2 + 7x",110,350)
 await lasso(page,{x:90,y:190,w:600,h:210})
 result.micBefore=await page.evaluate(()=>window.voiceMicCalls)
 assert.equal(result.micBefore,0)
 const begin=performance.now();await page.getByRole('button',{name:'Record a question',exact:true}).click()
 await page.getByRole('button',{name:'Stop recording',exact:true}).waitFor();await page.getByRole('button',{name:'Stop recording',exact:true}).waitFor({state:'hidden',timeout:35000})
 result.autoStopMs=Math.round(performance.now()-begin);result.micAfter=await page.evaluate(()=>window.voiceMicCalls);assert.equal(result.micAfter,1)
 const deadline=Date.now()+110000
 while(Date.now()<deadline&&!events.some(e=>e.kind==='speech'&&e.status===200))await page.waitForTimeout(250)
 const understood=events.find(e=>e.kind==='interpretation'&&e.interpretation?.message)
 assert(understood,'No live spoken interpretation');assert.match(understood.interpretation.message,/14\s*\*?\s*x|fourteen/i)
 assert(events.some(e=>e.kind==='request'&&e.parts.some(p=>p.mime==='audio/wav')&&e.parts.some(p=>p.mime==='image/png')))
 assert(events.some(e=>e.kind==='speech'&&e.audioBytes>100&&e.alignedCharacters>0))
 result.events=events;result.errors=errors;save('voice-summary',result)
 try{await page.screenshot({path:dir+'/voice-response.png',timeout:8000})}catch{save('screenshot-warning',{message:'Optional software-render screenshot timed out; execution assertions passed.'})}
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({micBefore:result.micBefore,micAfter:result.micAfter,autoStopMs:result.autoStopMs,providerMocks:false,errors}))
}catch(error){save('voice-interrupted',{message:error.message,result,events,errors});throw error}finally{await browser.close()}
