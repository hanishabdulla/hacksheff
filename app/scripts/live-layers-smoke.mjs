import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const output=resolve(import.meta.dirname,'../artifacts/layers/live');mkdirSync(output,{recursive:true})
const wav=resolve(process.env.LIVE_WAV_PATH||resolve(output,'student.wav'))
if(!existsSync(wav))throw Error('Set LIVE_WAV_PATH to a mono 16kHz WAV with a spoken page question and trailing silence.')
const browser=await chromium.launch({headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',`--use-file-for-fake-audio-capture=${wav}`],executablePath:existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined})
const context=await browser.newContext({viewport:{width:1180,height:820},permissions:['microphone']});const page=await context.newPage()
const result={providerMocks:false,input:'Recorded synthetic student speech through real AudioWorklet/Live recognition',userTranscripts:[],tokenStatus:[],audioPackets:0,audioTurnComplete:false,transcripts:[],toolCalls:0,tools:[],toolResponses:[],grounding:[],pageErrors:[]}
page.on('pageerror',e=>result.pageErrors.push(e.message))
page.on('response',r=>{if(r.url().endsWith('/api/live-token'))result.tokenStatus.push(r.status());if(r.url().endsWith('/api/gemini'))result.grounding.push(r.status())})
page.on('websocket',ws=>{ws.on('framesent',({payload})=>{try{const m=JSON.parse(payload.toString());if(m.toolResponse)result.toolResponses.push(m.toolResponse)}catch{}});ws.on('framereceived',({payload})=>{try{const m=JSON.parse(payload.toString());if(m.serverContent?.inputTranscription?.text)result.userTranscripts.push(m.serverContent.inputTranscription.text);if(m.serverContent?.turnComplete&&result.audioPackets>0)result.audioTurnComplete=true;for(const p of m.serverContent?.modelTurn?.parts||[])if(p.inlineData?.mimeType?.startsWith('audio/'))result.audioPackets++;if(m.serverContent?.outputTranscription?.text)result.transcripts.push(m.serverContent.outputTranscription.text);if(m.toolCall?.functionCalls)result.toolCalls+=m.toolCall.functionCalls.length; if(m.toolCall?.functionCalls)result.tools.push(...m.toolCall.functionCalls)}catch{}})})
try{
 await page.goto(process.env.BASE_URL||'http://localhost:5188/',{waitUntil:'networkidle'})
 await page.getByRole('button',{name:'Start with a blank page',exact:true}).click()
 await page.waitForFunction(()=>{let f=document.querySelector('.tl-container');if(!f)return false;f=f[Object.keys(f).find(k=>k.startsWith('__reactFiber'))];for(;f;f=f.return)for(const e of[f.memoizedProps?.editor,f.memoizedProps?.value,f.memoizedProps?.value?.editor])if(e?.getCurrentPageShapes){window.layerEditor=e;return true}return false})
 await page.evaluate(async()=>{const{createShapeId,toRichText}=await import('/scripts/browser-test-tools.ts');window.layerEditor.createShape({id:createShapeId(),type:'text',x:120,y:220,props:{richText:toRichText('Newton’s second law\nF = m a\nm = 2 kg, a = 3 m/s²\nF = 6 N'),size:'l'}})})
 await page.getByRole('button',{name:'Ask Chalk',exact:true}).click()
 await page.waitForFunction(()=>!document.querySelector('.chalk-pill-mic')?.disabled)
 await page.getByRole('button',{name:'Start page microphone',exact:true}).click()
 await page.waitForFunction(()=>document.querySelector('.chalk-layer-caption')?.textContent?.includes('You:')===false,undefined,{timeout:60000})
 await page.waitForFunction(()=>window.layerEditor.getCurrentPageShapes().some(s=>s.type==='chalk-mark'&&s.props.progress===1),undefined,{timeout:60000})
 for(let i=0;i<80&&!result.audioTurnComplete;i++)await page.waitForTimeout(250)
 result.completedMarks=await page.evaluate(()=>window.layerEditor.getCurrentPageShapes().filter(s=>s.type==='chalk-mark').map(s=>({kind:s.meta.markKind,color:s.props.color,progress:s.props.progress})))
 await page.screenshot({path:resolve(output,'real-live-annotation.png')})
 await page.getByRole('button',{name:'Ask Chalk',exact:true}).click()
 result.ok=result.userTranscripts.length>0&&result.audioTurnComplete&&result.audioPackets>0&&result.transcripts.length>0&&result.completedMarks.length>0&&result.pageErrors.length===0
 if(!result.ok)throw Error('Live response did not meet the audio/transcript/annotation checks')
 console.log('[live-layers] Real ephemeral token, native PCM, transcript and grounded progressive annotation passed')
}catch(error){result.error=error.message;result.ui=await page.locator('.ask-chalk').innerText().catch(()=>'');console.log('[live-layers] '+error.message);process.exitCode=1}finally{writeFileSync(resolve(output,'result.json'),JSON.stringify(result,null,2));await browser.close()}
