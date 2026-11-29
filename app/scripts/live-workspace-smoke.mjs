import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { existsSync,mkdirSync,writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mockLiveAudio } from './mock-live-audio.mjs'
const output=resolve(import.meta.dirname,'../artifacts/layers');mkdirSync(output,{recursive:true})
const browser=await chromium.launch({headless:true,executablePath:existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined,args:['--use-gl=angle','--use-angle=swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
const context=await browser.newContext({viewport:{width:1180,height:820},permissions:['microphone']})
await mockLiveAudio(context)
const page=await context.newPage();page.setDefaultTimeout(30000)
const errors=[];page.on('pageerror',e=>errors.push(e.message))
await context.addInitScript(()=>{window.liveTracks=[];const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async(...args)=>{const s=await get(...args);window.liveTracks.push(...s.getTracks());return s}})
try{
 await page.goto(process.env.BASE_URL||'http://localhost:5188/',{waitUntil:'networkidle'});await page.getByRole('button',{name:'Start with a blank page',exact:true}).click()
 for(const workspace of ['Workshop','Pearce']){
  await page.getByRole('button',{name:'Notebook library',exact:true}).click()
  await page.getByRole('button',{name:workspace==='Workshop'?/Reference pendulum.*local/:/3D CAD assembly \(STEP\).*local/}).click()
  await page.getByRole('button',{name:'Select',exact:true}).click()
  const card=page.locator('.notebook-attachment').filter({has:page.getByRole('button',{name:workspace==='Workshop'?/^Open Reference pendulum/:/^Open Mechanical assembly/})})
  await card.hover();await card.getByRole('button',{name:/^Open /}).click()
  await page.locator(workspace==='Workshop'?'.world-panel canvas':'.pearce-gl-canvas').waitFor()
  if(workspace==='Pearce')await page.locator('.pearce-loading-scrim').waitFor({state:'hidden'})
  await page.locator('.live3d-trigger-btn').click()
  await page.getByRole('button',{name:'Type to live tutor',exact:true}).waitFor()
  await page.getByRole('button',{name:'Type to live tutor',exact:true}).click()
  await page.getByLabel('Send message to live 3D tutor',{exact:true}).fill('Explain this model briefly')
  await page.getByRole('button',{name:'Send',exact:true}).click()
  await page.getByText('Let’s inspect this together.',{exact:true}).waitFor()
  await page.getByRole('button',{name:workspace==='Workshop'?'Close 3D panel':'Close viewer',exact:true}).click()
  await page.waitForFunction(()=>window.liveTracks.length>0&&window.liveTracks.every(t=>t.readyState==='ended'))
  await page.locator('.expanded-viewer').waitFor({state:'hidden'})
 }
 assert.deepEqual(errors,[])
 writeFileSync(resolve(output,'workspace-voice.json'),JSON.stringify({provider:'Mocked native Live audio; actual Workshop/Pearce, AudioWorklet, microphone and track cleanup',workspaces:['Workshop','Pearce'],errors},null,2))
 console.log('[voice] Workshop and Pearce Live native audio/captions with microphone release on close passed')
}finally{await browser.close()}
