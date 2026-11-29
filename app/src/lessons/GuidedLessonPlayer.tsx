import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { Box, useValue, type Editor, type TLPageId } from 'tldraw'
import { LESSONS, type LessonId } from './definitions'
import { ensureDemoPages, LESSON_TARGETS, resolveLessonPage, lessonSourceIds } from './pages'
import { prepareLessonModel, warmLessonPage } from './models'
import { playPreparedNarration } from './narration'
import { GuidedCursor } from './cursor'
import { capturePageContext } from '../notebook/layers/context'
import { LayerDrawing, type LayerMark } from '../notebook/layers/annotations'
import { LAYER_COLORS, pageLayers, selectLayer, appendLayerTurn } from '../notebook/layers/sessions'
import { captureSelection, collectDiagramShapes } from '../worlds/selection'
import type { DiagramSelection } from '../worlds/contracts'
import './lessons.css'
const center=(b:{x:number;y:number;w:number;h:number})=>({x:b.x+b.w/2,y:b.y+b.h/2})
export async function waitForLesson<T>(get:()=>T|undefined|null|false,signal:AbortSignal,message:string,ms=25000):Promise<T> {
 const started=performance.now()
 return new Promise((resolve,reject)=>{
  let frame=0
  const finish=(error?:unknown,value?:T)=>{cancelAnimationFrame(frame);clearTimeout(timer);signal.removeEventListener('abort',abort);error?reject(error):resolve(value!)}
  const abort=()=>finish(signal.reason||new DOMException('Lesson canceled','AbortError'))
  const timer=setTimeout(()=>finish(new Error(message)),ms)
  const tick=()=>{if(signal.aborted)return abort();try{const value=get();if(value)return finish(undefined,value)}catch(error){return finish(error)}if(performance.now()-started>ms)return finish(new Error(message));frame=requestAnimationFrame(tick)}
  signal.addEventListener('abort',abort,{once:true});tick()
 })
}
const ui=(selector:string,signal:AbortSignal)=>waitForLesson(()=>document.querySelector<HTMLElement>(selector),signal,'A lesson control was not ready. Your notes and model are safe.')
/** Use the input's native setter so React's existing validated onChange owns the actual edit. */
async function changeInput(input:HTMLInputElement,value:number,cursor:GuidedCursor,signal:AbortSignal) {
 await cursor.element(input)
 const initial=Number(input.value),duration=matchMedia('(prefers-reduced-motion: reduce)').matches?1:700,start=performance.now()
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
 await new Promise<void>((resolve,reject)=>{
  let frame=0,last=0
  const abort=()=>{cancelAnimationFrame(frame);signal.removeEventListener('abort',abort);reject(signal.reason||new DOMException('Canceled','AbortError'))}
  signal.addEventListener('abort',abort,{once:true})
  const tick=(now:number)=>{
   if(signal.aborted)return abort()
   const t=Math.min(1,(now-start)/duration)
   if(now-last>45||t===1){const step=Number(input.step)||.01;const next=t===1?value:Math.round((initial+(value-initial)*t)/step)*step;setter.call(input,String(next));input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));last=now}
   if(t<1)frame=requestAnimationFrame(tick);else{signal.removeEventListener('abort',abort);resolve()}
  };frame=requestAnimationFrame(tick)
 })
}
function follow(editor:Editor,b:{x:number;y:number;w:number;h:number}) {
 editor.getContainer().dispatchEvent(new CustomEvent('markr-follow-lesson',{detail:{pageId:editor.getCurrentPageId(),point:center(b)}}))
}
export function GuidedLessonPlayer({editor,onSelection}:{editor:Editor;onSelection:(selection:DiagramSelection)=>void}) {
 const pageId=useValue('guided lesson page',()=>editor.getCurrentPageId(),[editor])
 const source=useValue('guided lesson source',()=>resolveLessonPage(editor,pageId),[editor,pageId])
 const [request,setRequest]=useState<{id:LessonId;pageId:TLPageId;token:number}|null>(null)
 const [running,setRunning]=useState(false),[caption,setCaption]=useState(''),[phase,setPhase]=useState(''),[mode,setMode]=useState(''),[error,setError]=useState(''),[done,setDone]=useState(false),[advance,setAdvance]=useState(false)
 const controller=useRef<AbortController|null>(null),next=useRef<(()=>void)|null>(null),selectRef=useRef(onSelection);selectRef.current=onSelection
 const cancel=()=>{controller.current?.abort(new DOMException('Lesson canceled','AbortError'));controller.current=null;next.current?.();next.current=null;setRunning(false);setAdvance(false)}
 const start=()=>{
  cancel();setError('');setDone(false)
  const current=resolveLessonPage(editor,editor.getCurrentPageId())
  if(!current)return
  if(!current.valid){setError('This page has been edited. Open an original prepared page, or use normal tutoring for your changes.');return}
  setRequest({id:current.id,pageId:editor.getCurrentPageId(),token:Date.now()})
 }
 const startRef=useRef(start);startRef.current=start
 useEffect(()=>{warmLessonPage(editor,pageId)},[editor,pageId])
 useEffect(()=>{const begin=()=>startRef.current();window.addEventListener('markr-start-guided-lesson',begin);return()=>window.removeEventListener('markr-start-guided-lesson',begin)},[])
 useEffect(()=>{
  if(!request)return
  const owner=new AbortController(),signal=owner.signal;controller.current=owner
  const lesson=LESSONS[request.id],layer=selectLayer(editor,request.pageId,pageLayers(editor,request.pageId).active),color=LAYER_COLORS.find(c=>c.id===layer.color)!.hex
  const pen=new LayerDrawing(editor,request.pageId,layer),cursor=new GuidedCursor(editor,signal,color)
  const cancelRun=()=>{if(!signal.aborted)owner.abort(new DOMException('Lesson interrupted','AbortError'))}
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape')cancelRun()}
  const manual=(e:PointerEvent)=>{if(e.isTrusted&&!(e.target as Element)?.closest('.guided-lesson-controls'))cancelRun()}
  const wheel=(event:WheelEvent)=>{if(event.isTrusted)cancelRun()}
  const hidden=()=>{if(document.hidden)cancelRun()}
  window.addEventListener('keydown',key,true);window.addEventListener('pointerdown',manual,true);window.addEventListener('wheel',wheel,{capture:true,passive:true});document.addEventListener('visibilitychange',hidden)
  const unsubscribe=editor.store.listen(({changes})=>{
   if(editor.getCurrentPageId()!==request.pageId)return cancelRun()
   const shapes=[...Object.values(changes.added),...Object.values(changes.removed),...Object.values(changes.updated).flat()]
   if(shapes.some(s=>s.typeName==='shape'&&!s.meta.ai&&!['attachment','widget','chalk-mark'].includes(s.type))&&!resolveLessonPage(editor,request.pageId)?.valid)cancelRun()
  },{scope:'all'})
  signal.addEventListener('abort',()=>{pen.cancel();cursor.dispose();next.current?.();setRunning(false);setAdvance(false);if(document.querySelector('[data-lesson-action="explore"][aria-pressed="true"]'))document.querySelector<HTMLButtonElement>('button[aria-label="Pen"]')?.click()},{once:true})
  setRunning(true);setCaption('');setError('');setDone(false)
  window.dispatchEvent(new Event('markr-guided-active'))
  appendLayerTurn(editor,request.pageId,layer.id,{role:'user',text:'Start the prepared guided lesson.'})
  const narrate=async(segmentId:string,text:string,onProgress:(progress:number)=>void=()=>{})=>playPreparedNarration(request.id,segmentId,text,{signal,onProgress,onCaption:setCaption,onMode:setMode,waitCaptionAdvance:()=>new Promise<void>(resolve=>{setAdvance(true);next.current=()=>{setAdvance(false);next.current=null;resolve()}})})
  void(async()=>{
   const close=document.querySelector<HTMLElement>('.expanded-viewer button[aria-label="Close 3D panel"], .expanded-viewer button[aria-label="Close viewer"], .expanded-viewer button[aria-label="Close graph workshop"]')
   if(close){await cursor.click(close);await waitForLesson(()=>!document.querySelector('.viewer-backdrop'),signal,'Return to the notebook before restarting this lesson.')}
   const model=prepareLessonModel(request.id)
   const{snapshot}=await capturePageContext(editor,request.pageId)
   const targets=LESSON_TARGETS[request.id],grounded=new Map(Object.entries(targets).map(([key,b])=>[key,new Box(b.x,b.y,b.w,b.h)]))
   for(const segment of lesson.segments){
    signal.throwIfAborted();setPhase(segment.id==='launch'?'Opening experiment':`Explaining ${lesson.title}`)
    let ink=Promise.resolve(),launched=new Set<number>()
    const runActions=(fraction:number)=>{segment.actions.forEach((action,index)=>{
     if(fraction<action.at||launched.has(index))return;launched.add(index)
     ink=ink.then(async()=>{
      signal.throwIfAborted();const target=targets[action.target];if(!target)throw new Error(`Unknown prepared target ${action.target}`)
      follow(editor,target);await cursor.page(center(target))
      const mark:LayerMark={kind:action.kind,target:action.target,text:action.text,toTarget:action.toTarget,points:action.points,strokes:action.strokes}
      const result=await pen.drawPrepared({marks:[mark],grounded,snapshot},'explain',undefined,p=>{void cursor.page(p).catch(()=>{})})
      if(result.response.errors instanceof Array&&result.response.errors.length)throw new Error(String(result.response.errors[0]))
     })
     // Observe immediately while audio is still playing; errors propagate at the segment boundary.
     void ink.catch(()=>{})
    })}
    await narrate(segment.id,segment.text,runActions);runActions(1);await ink
    appendLayerTurn(editor,request.pageId,layer.id,{role:'ai',text:`[Prepared lesson] ${segment.text}`})
   }
   await model;signal.throwIfAborted()
   const explore=await ui('[data-lesson-action="explore"]',signal);await cursor.click(explore)
   const diagram=targets.diagram;follow(editor,diagram)
   const points=await cursor.lasso(diagram)
   const shapeIds=collectDiagramShapes(editor,points)
   const selection=await captureSelection(editor,{shapeIds,bounds:diagram,imageDataUrl:''})
   signal.throwIfAborted();selectRef.current(selection)
   const action=request.id==='piston'||request.id==='engine'?'3d':'simulate'
   await cursor.click(await ui(`[data-lesson-action="${action}"]`,signal))
   const attachment=await waitForLesson(()=>editor.getCurrentPageShapes().find(s=>s.type==='attachment'&&s.meta.preparedLesson===request.id),signal,'The prepared attachment could not be placed.')
   const bounds=editor.getShapePageBounds(attachment)!
   follow(editor,bounds)
   await cursor.click(await ui(`[data-lesson-attachment="${attachment.id}"]`,signal))
   await ui(`[data-lesson-workspace][data-ready="true"]`,signal)
   setPhase('Running a local experiment')
   if(request.id==='pendulum'||request.id==='gears'){
    await cursor.click(await ui('button[aria-label="Parameters"]',signal))
    if(request.id==='pendulum'){const input=await ui('[data-parameter-id="length-rod-1"] input',signal) as HTMLInputElement;if(Number(input.value)!==1)await changeInput(input,1,cursor,signal);await changeInput(input,4,cursor,signal)}
    else{
     const teeth=await ui('[data-parameter-id="driven-teeth"] input',signal) as HTMLInputElement
     if(Number(teeth.value)!==40)await changeInput(teeth,40,cursor,signal)
     await changeInput(await ui('[data-parameter-id="input-rpm"] input',signal) as HTMLInputElement,120,cursor,signal)
     await changeInput(await ui('[data-parameter-id="driven-teeth"] input',signal) as HTMLInputElement,60,cursor,signal)
    }
   }else if(request.id==='dijkstra'){
    await changeInput(await ui('[data-lesson-control="edge-b-d"]',signal) as HTMLInputElement,20,cursor,signal)
    await cursor.click(await ui('[data-lesson-control="graph-run"]',signal))
   }else if(request.id==='piston'){
    await cursor.click(await ui('[data-pearce-mode="explode"]',signal))
    const input=await ui('[data-lesson-control="cad-explode"]',signal) as HTMLInputElement
    await changeInput(input,0,cursor,signal);await changeInput(input,.75,cursor,signal)
    await cursor.click(await ui('[data-lesson-control="cad-parts"]',signal))
    await cursor.click(await ui('[data-part-name="Wrist pin"]',signal))
   }else{
    await cursor.click(await ui('[data-pearce-mode="section"]',signal))
    await changeInput(await ui('[data-lesson-control="cad-section"]',signal) as HTMLInputElement,.42,cursor,signal)
   }
   await waitForLesson(()=>{
    if(request.id==='pendulum'||request.id==='gears'){
     const record=editor.getShape(attachment.id) as {props:{scene:string}}|undefined
     if(!record?.props.scene)return false
     const scene=JSON.parse(record.props.scene)
     return request.id==='pendulum'?scene.parameters.some((p:{id:string;value:number})=>p.id==='length-rod-1'&&p.value===4):scene.parameters.some((p:{id:string;value:number})=>p.id==='input-rpm'&&p.value===120)&&scene.parameters.some((p:{id:string;value:number})=>p.id==='driven-teeth'&&p.value===60)
    }
    if(request.id==='dijkstra')return document.querySelector('[data-lesson-result]')?.textContent?.includes('total cost 12')
    const cad=document.querySelector<HTMLElement>('[data-lesson-workspace="cad"]')
    return request.id==='piston'?Number(cad?.dataset.explodeAmount)===.75:Math.abs(Number(cad?.dataset.sectionAmount)-.42)<.01
   },signal,'The experiment did not reach its expected local state. Adjust it manually or restart.')
   await narrate('result',lesson.result)
   appendLayerTurn(editor,request.pageId,layer.id,{role:'ai',text:`[Local experiment result] ${lesson.result}`})
   signal.throwIfAborted();setPhase('Your turn');setDone(true);setRunning(false);cursor.dispose()
  })().catch(e=>{if(e?.name!=='AbortError'){setError(e instanceof Error?e.message:'The prepared lesson could not complete.');setRunning(false)}cursor.dispose();pen.cancel()})
  return()=>{owner.abort(new DOMException('Lesson stopped','AbortError'));unsubscribe();cursor.dispose();pen.cancel();window.removeEventListener('keydown',key,true);window.removeEventListener('pointerdown',manual,true);window.removeEventListener('wheel',wheel,true);document.removeEventListener('visibilitychange',hidden)}
 },[request,editor])
 useEffect(()=>{if(request&&request.pageId!==pageId){cancel();setDone(false);setCaption('')}},[pageId])
 useEffect(()=>()=>controller.current?.abort(),[])
 if(!source&&!running&&!done)return null
 return createPortal(<div className="guided-lesson-controls" data-lesson-state={running?'playing':done?'complete':error?'error':'ready'}>
  {!running&&!done&&<button data-lesson-action="start" onClick={start}>Guided Lesson</button>}
  {(running||done)&&<><span className="guided-lesson-label">Prepared guided lesson · {phase}</span><span className="guided-narration-mode">{mode==='prepared-audio'?'Gemini audio · saved locally':mode==='device-speech'?'Local device speech':'Captions · local fallback'}</span><button onClick={start}>Restart</button><button onClick={()=>{cancel();setDone(false);setCaption('')}}>{done?'Dismiss':'Cancel'}</button></>}
  {advance&&<button data-lesson-action="continue" onClick={()=>next.current?.()}>Continue without audio</button>}
  {error&&<div role="alert">{error}{source&&!source.valid&&<button onClick={()=>{cancel();const[first]=ensureDemoPages(editor,{only:source.id,force:true});editor.setCurrentPage(first);setError('');setRequest({id:source.id,pageId:first,token:Date.now()})}}>Open original prepared lesson</button>}</div>}
  {caption&&(running||done)&&<p className="guided-caption" aria-live="polite">{caption}</p>}
 </div>, document.body)
}
