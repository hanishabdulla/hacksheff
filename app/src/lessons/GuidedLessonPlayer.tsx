import { Pause, Play, RotateCcw, X, SkipForward, ArrowUpRight } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { useValue, type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import { LESSONS, type LessonId } from './definitions'
import { LESSON_REVISION, LESSON_TARGETS, resolveLessonPage, prepareLessonStart } from './pages'
import { launchPreparedModel, prepareLessonModel, warmLessonPage } from './models'
import { playPreparedNarration } from './narration'
import { GuidedCursor } from './cursor'
import { conciseBeats } from './concise'
import { LessonPlayback } from './playback'
import { LayerDrawing, type LayerMark } from '../notebook/layers/annotations'
import { LAYER_COLORS, pageLayers, selectLayer, appendLayerTurn } from '../notebook/layers/sessions'
import { captureSelection, collectDiagramShapes } from '../worlds/selection'
import type { AttachmentShape } from '../notebook/AttachmentShape'
import type { DiagramSelection } from '../worlds/contracts'
import './lessons.css'
const center=(b:{x:number;y:number;w:number;h:number})=>({x:b.x+b.w/2,y:b.y+b.h/2})
export async function waitForLesson<T>(get:()=>T|undefined|null|false,signal:AbortSignal,message:string,ms=20000,playback?:LessonPlayback):Promise<T> {
 const clock=()=>playback?.activeTime()??performance.now(),started=clock()
 return new Promise((resolve,reject)=>{
  let frame=0,done=false
  const finish=(error?:unknown,value?:T)=>{if(done)return;done=true;cancelAnimationFrame(frame);clearInterval(timer);signal.removeEventListener('abort',abort);error?reject(error):resolve(value!)}
  const abort=()=>finish(signal.reason||new DOMException('Explanation canceled','AbortError'))
  const check=()=>{if(signal.aborted)return abort();if(playback?.paused)return;if(clock()-started>ms)return finish(new Error(message));try{const value=get();if(value)return finish(undefined,value)}catch(error){finish(error)}}
  const timer=setInterval(check,200),tick=()=>{check();if(!done)frame=requestAnimationFrame(tick)}
  signal.addEventListener('abort',abort,{once:true});tick()
 })
}
async function changeInput(input:HTMLInputElement,value:number,cursor:GuidedCursor,signal:AbortSignal,playback:LessonPlayback) {
 await playback.wait(signal);await cursor.element(input)
 const initial=Number(input.value),duration=matchMedia('(prefers-reduced-motion: reduce)').matches?1:850,start=playback.activeTime()
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
 await new Promise<void>((resolve,reject)=>{
  let frame=0,last=0
  const abort=()=>{cancelAnimationFrame(frame);signal.removeEventListener('abort',abort);reject(signal.reason||new DOMException('Canceled','AbortError'))}
  signal.addEventListener('abort',abort,{once:true})
  const tick=()=>{
   if(signal.aborted)return abort()
   if(playback.paused){frame=requestAnimationFrame(tick);return}
   const now=playback.activeTime(),t=Math.min(1,(now-start)/duration)
   if(now-last>45||t===1){const step=Number(input.step)||.01;const next=t===1?value:Math.round((initial+(value-initial)*t)/step)*step;setter.call(input,String(next));input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));last=now}
   if(t<1)frame=requestAnimationFrame(tick);else{signal.removeEventListener('abort',abort);resolve()}
  };frame=requestAnimationFrame(tick)
 })
}
function follow(editor:Editor,b:{x:number;y:number;w:number;h:number}) {
 editor.getContainer().dispatchEvent(new CustomEvent('markr-follow-lesson',{detail:{pageId:editor.getCurrentPageId(),point:center(b)}}))
}
export function GuidedLessonPlayer({editor,onSelection,onExplore}:{editor:Editor;onSelection:(selection:DiagramSelection)=>void;onExplore?:()=>void}) {
 const pageId=useValue('explanation page',()=>editor.getCurrentPageId(),[editor])
 const [request,setRequest]=useState<{id:LessonId;pageId:TLPageId;token:number;notice?:string}|null>(null)
 const [running,setRunning]=useState(false),[paused,setPaused]=useState(false),[caption,setCaption]=useState(''),[phase,setPhase]=useState(''),[mode,setMode]=useState(''),[error,setError]=useState(''),[warning,setWarning]=useState(''),[pauseReason,setPauseReason]=useState(''),[done,setDone]=useState(false),[advance,setAdvance]=useState(false),[following,setFollowing]=useState(true),[actionCount,setActionCount]=useState(0),[recoveries,setRecoveries]=useState(0),[canSkip,setCanSkip]=useState(false)
 const skipRequested=useRef(false),segmentController=useRef<AbortController|null>(null)
 const controller=useRef<AbortController|null>(null),playbackRef=useRef<LessonPlayback|null>(null),next=useRef<(()=>void)|null>(null),selectionRef=useRef(onSelection),exploreRef=useRef(onExplore),autoFollow=useRef(true),ownerLayer=useRef<{color:typeof LAYER_COLORS[number]['id'];id:string}|null>(null)
 selectionRef.current=onSelection;exploreRef.current=onExplore
 const cancel=()=>{controller.current?.abort(new DOMException('Explanation canceled','AbortError'));controller.current=null;next.current?.();next.current=null;setRunning(false);setPaused(false);setAdvance(false);setCanSkip(false)}
 const begin=(id?:TLPageId)=>{
  cancel();setError('');setDone(false)
  const current=prepareLessonStart(editor,id||editor.getCurrentPageId())
  if(!current)return
  setRequest({id:current.id,pageId:current.pageId,token:Date.now(),notice:current.copied?'Opened a fresh copy for this explanation. Your original page is unchanged.':undefined})
 }
 const resume=()=>{
  if(!request)return false
  if(!resolveLessonPage(editor,request.pageId)?.valid){setPauseReason('The source was edited. Undo the change, or Cancel and open an updated copy.');return false}
  const layer=ownerLayer.current,current=layer&&pageLayers(editor,request.pageId).sessions[layer.color]
  if(!current||current.id!==layer?.id||!current.visible){setPauseReason('Reveal this annotation colour before resuming. If the session was cleared, Cancel and Restart.');return false}
  editor.setCurrentPage(request.pageId);autoFollow.current=true;setFollowing(true);setPauseReason('');playbackRef.current?.resume();return true
 }
 const skipToSimulation=()=>{
  if(!canSkip||!request)return
  if(!resume())return
  skipRequested.current=true;setCanSkip(false);setAdvance(false)
  segmentController.current?.abort(new DOMException('Jump to simulation','AbortError'))
 }
 const pause=(reason='Paused · resume whenever you are ready')=>{setPauseReason(reason);playbackRef.current?.pause()}
 const startRef=useRef(begin);startRef.current=begin
 useEffect(()=>{warmLessonPage(editor,pageId)},[editor,pageId])
 useEffect(()=>{const start=(event:Event)=>startRef.current((event as CustomEvent<{pageId?:TLPageId}>).detail?.pageId);window.addEventListener('markr-start-guided-lesson',start);return()=>window.removeEventListener('markr-start-guided-lesson',start)},[])
 useEffect(()=>{
  if(!request)return
  const owner=new AbortController(),signal=owner.signal,playback=new LessonPlayback();controller.current=owner;playbackRef.current=playback
  const lesson=LESSONS[request.id],layer=selectLayer(editor,request.pageId,pageLayers(editor,request.pageId).active),color=LAYER_COLORS.find(c=>c.id===layer.color)!.hex
  ownerLayer.current={color:layer.color,id:layer.id}
  const pen=new LayerDrawing(editor,request.pageId,layer),cursor=new GuidedCursor(editor,signal,color,playback)
  const pauseRun=(reason:string)=>{setPauseReason(reason);playback.pause()}
  const warn=(message:string)=>{if(signal.aborted)return;setWarning(message);setRecoveries(n=>n+1)}
  const gate=async()=>{await playback.wait(signal);signal.throwIfAborted()}
  const stop=()=>owner.abort(new DOMException('Explanation canceled','AbortError'))
  const key=(event:KeyboardEvent)=>{if(event.key==='Escape')stop()}
  const viewing=()=>{autoFollow.current=false;setFollowing(false)}
  const manual=(event:PointerEvent)=>{if(event.isTrusted&&(event.target as Element)?.closest('[data-parameter-id] input,[data-lesson-control="cad-explode"],[data-lesson-control="cad-section"],[data-lesson-control^="edge-"]'))pauseRun('Paused for your experiment. Resume when you want the tutor to continue.')}
  const hidden=()=>{if(document.hidden)pauseRun('Playback paused while this notebook was in the background.')}
  window.addEventListener('keydown',key,true);window.addEventListener('pointerdown',manual,true);window.addEventListener('wheel',viewing,{passive:true,capture:true});document.addEventListener('visibilitychange',hidden)
  const unsubscribe=editor.store.listen(({changes})=>{
   if(editor.getCurrentPageId()!==request.pageId){pauseRun('Paused while you view another page. Resume returns to this page.');return}
   const changed=[...Object.values(changes.added),...Object.values(changes.removed),...Object.values(changes.updated).flat()]
   if(changed.some(record=>record.typeName==='shape'&&!record.meta.ai&&!['attachment','widget','chalk-mark'].includes(record.type))&&!resolveLessonPage(editor,request.pageId)?.valid)pauseRun('Your source changed. Undo the edit to resume, or Cancel and start a fresh explanation.')
   const currentLayer=pageLayers(editor,request.pageId).sessions[layer.color]
   if(!currentLayer||currentLayer.id!==layer.id||!currentLayer.visible)pauseRun('This annotation colour was hidden or cleared. Reveal it before resuming, or Cancel and Restart.')
  },{scope:'all'})
  const unsubscribePause=playback.subscribe(value=>setPaused(value))
  signal.addEventListener('abort',()=>{pen.cancel();cursor.dispose();next.current?.();setRunning(false);setPaused(false);setAdvance(false)},{once:true})
  skipRequested.current=false;setCanSkip(true)
  setRunning(true);setMode('');setCaption('');setError('');setWarning(request.notice||'');setDone(false);setPaused(false);setRecoveries(0);setActionCount(0);autoFollow.current=true;setFollowing(true)
  window.dispatchEvent(new Event('markr-guided-active'))
  appendLayerTurn(editor,request.pageId,layer.id,{role:'user',text:'Explain this page to me.'})
  const ui=async(selector:string,ms=12000)=>{await gate();return waitForLesson(()=>{const node=document.querySelector<HTMLElement>(selector),box=node?.getBoundingClientRect();return node&&box&&box.width>0&&box.height>0?node:undefined},signal,'A control is not ready yet.',ms,playback)}
  const narrate=(id:string,text:string,beats?:Array<{text:string;at:number;end:number}>,onBeat?:(index:number)=>void,onBeatEnd?:(index:number)=>Promise<void>,narrationSignal=signal)=>playPreparedNarration(request.id,id,text,{signal:narrationSignal,playback,beats,onBeat,onBeatEnd,onProgress:()=>{},onCaption:setCaption,onMode:setMode,onWarning:warn,waitCaptionAdvance:()=>new Promise<void>(resolve=>{setAdvance(true);next.current=()=>{setAdvance(false);next.current=null;resolve()}})})
  const openModel=(id:TLShapeId)=>{
   const shape=editor.getShape<AttachmentShape>(id);if(!shape||shape.type!=='attachment')throw new Error('Model attachment missing.')
   const bounds=editor.getShapePageBounds(shape)!,point=editor.pageToScreen({x:bounds.x,y:bounds.y}),zoom=editor.getZoomLevel()
   window.dispatchEvent(new CustomEvent('chalk-open-attachment',{detail:{id,bounds:{x:point.x,y:point.y,width:bounds.w*zoom,height:bounds.h*zoom}}}))
  }
  void(async()=>{
   const close=document.querySelector<HTMLElement>('.expanded-viewer button[aria-label="Close 3D panel"],.expanded-viewer button[aria-label="Close viewer"],.expanded-viewer button[aria-label="Close graph workshop"]')
   if(close){await cursor.click(close);await waitForLesson(()=>!document.querySelector('.viewer-backdrop'),signal,'Close the previous viewer to restart.',15000,playback)}
   const readyModel=prepareLessonModel(request.id);void readyModel.catch(()=>{})
   const targets=LESSON_TARGETS[request.id]
   for(const segment of lesson.segments){
    if(skipRequested.current&&segment.id!=='launch')continue
    if(segment.id==='launch')setCanSkip(false)
    await gate()
    if(skipRequested.current&&segment.id!=='launch')continue
    setPhase(segment.id==='launch'?'Preparing the experiment':'Teaching on the page')
    const part=new AbortController(),partSignal=part.signal
    segmentController.current=part
    const stopPart=()=>part.abort(signal.reason)
    signal.addEventListener('abort',stopPart,{once:true})
    let ink=Promise.resolve();const started=new Set<string>()
    const runBeat=(index:number)=>{
     if(partSignal.aborted)return
     for(const action of segment.actions){
      const beat=action.beat??0;if(beat>index||started.has(action.id))continue;started.add(action.id)
      ink=ink.then(async()=>{
       await playback.wait(partSignal);partSignal.throwIfAborted();signal.throwIfAborted()
       const target=targets[action.target]||action.geometry.bounds
       const focus=action.kind==='note'&&action.geometry.noteBox?action.geometry.noteBox:target
       if(autoFollow.current)follow(editor,focus)
       // Rest beside the writing area; the pen animates independently of the pointer.
       await cursor.page(action.kind==='note'?{x:Math.max(18,focus.x-18),y:focus.y+Math.min(28,focus.h/2)}:center(focus))
       partSignal.throwIfAborted()
       setPhase(action.kind==='note'?'Writing the working':'Marking the current concept')
       const mark:LayerMark={kind:action.kind,target:action.target,text:action.text,toTarget:action.toTarget,points:action.points,strokes:action.strokes}
       const result=await pen.drawAuthored(mark,action.geometry,{signal:partSignal,playback,actionId:`v2:${request.id}:${segment.id}:${action.id}`})
       if(result.response.errors.length)warn('One annotation could not be drawn; continuing with the explanation and experiment.')
       else setActionCount(n=>n+Number(result.response.added||0))
      }).catch(error=>{if(signal.aborted||error?.name==='AbortError')throw error;warn('One teaching mark was skipped; the explanation will continue.')})
      void ink.catch(()=>{})
     }
    }
    const brief=conciseBeats(segment)
    try{
     await narrate(segment.id,segment.text,brief,index=>runBeat(brief[index].index),async()=>{await ink;setPhase(segment.id==='launch'?'Preparing the experiment':'Teaching on the page')},partSignal)
     runBeat(Infinity);await ink
     appendLayerTurn(editor,request.pageId,layer.id,{role:'ai',text:segment.text})
    }catch(error){
     if(signal.aborted||!skipRequested.current||segment.id==='launch')throw error
     // Finish cancellation of this pen queue before the launch sentence starts.
     await ink.catch(()=>{})
     next.current?.();next.current=null;setAdvance(false)
    }finally{
     signal.removeEventListener('abort',stopPart)
     if(segmentController.current===part)segmentController.current=null
    }
   }
   setCanSkip(false)
   await gate();await readyModel
   if(!autoFollow.current)pauseRun('The notebook explanation is complete. Resume to follow the tutor into the interactive experiment.')
   await gate();autoFollow.current=true;setFollowing(true);setPhase('Selecting the real diagram')
   try{await cursor.click(await ui('[data-lesson-action="explore"]',3000))}catch(error){signal.throwIfAborted();warn('Opening Explore through its notebook handler.');exploreRef.current?.()}
   const diagram=targets.diagram;follow(editor,diagram)
   await gate();const points=await cursor.lasso(diagram),shapeIds=collectDiagramShapes(editor,points)
   const selection=await captureSelection(editor,{shapeIds,bounds:diagram,imageDataUrl:''});await gate();selectionRef.current(selection)
   const action=request.id==='piston'||request.id==='engine'?'3d':'simulate'
   try{await cursor.click(await ui(`[data-lesson-action="${action}"]`,4000))}catch(error){signal.throwIfAborted();warn('Opening the model through its validated local handler.')}
   let attachment:AttachmentShape|undefined
   try{attachment=await waitForLesson(()=>editor.getCurrentPageShapes().find(s=>s.type==='attachment'&&s.meta.preparedLesson===request.id) as AttachmentShape|undefined,signal,'Model action did not finish.',2200,playback)}catch(error){signal.throwIfAborted();warn('Finishing the local model launch.');await gate();const id=await launchPreparedModel(editor,request.id,selection,()=>!signal.aborted&&!!resolveLessonPage(editor,request.pageId)?.valid);attachment=editor.getShape<AttachmentShape>(id)}
   if(!attachment)throw new Error('The model is unavailable. Your notes and completed ink are saved; restart to retry.')
   follow(editor,editor.getShapePageBounds(attachment)!);await gate();setPhase('Opening the interactive workspace')
   try{await cursor.click(await ui(`[data-lesson-attachment="${attachment.id}"]`,4000))}catch(error){signal.throwIfAborted();warn('Opening the viewer through the attachment handler.');openModel(attachment.id)}
   const family=request.id==='dijkstra'?'dijkstra':request.id==='piston'||request.id==='engine'?'cad':'physics'
   try{await ui(`[data-lesson-workspace="${family}"][data-ready="true"]`,16000)}catch(error){signal.throwIfAborted();warn('Retrying the viewer without regenerating its model.');openModel(attachment.id);await ui(`[data-lesson-workspace="${family}"][data-ready="true"]`,30000)}
   await gate();setPhase('Running a real local experiment')
   if(request.id==='pendulum'||request.id==='gears'){
    if(!document.querySelector('[data-parameter-id] input'))await cursor.click(await ui('button[aria-label="Parameters"]'))
    if(request.id==='pendulum'){const input=await ui('[data-parameter-id="length-rod-1"] input') as HTMLInputElement;if(Number(input.value)!==1)await changeInput(input,1,cursor,signal,playback);await changeInput(input,4,cursor,signal,playback)}
    else{const teeth=await ui('[data-parameter-id="driven-teeth"] input') as HTMLInputElement;if(Number(teeth.value)!==40)await changeInput(teeth,40,cursor,signal,playback);await changeInput(await ui('[data-parameter-id="input-rpm"] input') as HTMLInputElement,120,cursor,signal,playback);await changeInput(teeth,60,cursor,signal,playback)}
   }else if(request.id==='dijkstra'){
    await changeInput(await ui('[data-lesson-control="edge-b-d"]') as HTMLInputElement,20,cursor,signal,playback);await cursor.click(await ui('[data-lesson-control="graph-run"]'))
   }else if(request.id==='piston'){
    await cursor.click(await ui('[data-pearce-mode="explode"]'));const input=await ui('[data-lesson-control="cad-explode"]') as HTMLInputElement
    await changeInput(input,0,cursor,signal,playback);await changeInput(input,.75,cursor,signal,playback)
    await cursor.click(await ui('[data-lesson-control="cad-parts"]'));await cursor.click(await ui('[data-part-name="Wrist pin"]'))
   }else{await cursor.click(await ui('[data-pearce-mode="section"]'));await changeInput(await ui('[data-lesson-control="cad-section"]') as HTMLInputElement,.42,cursor,signal,playback)}
   await waitForLesson(()=>{
    if(request.id==='pendulum'||request.id==='gears'){
     const record=editor.getShape<AttachmentShape>(attachment!.id);if(!record?.props.scene)return false
     const scene=JSON.parse(record.props.scene),parameter=(id:string,value:number)=>scene.parameters.some((p:{id:string;value:number})=>p.id===id&&p.value===value)
     return request.id==='pendulum'?parameter('length-rod-1',4):parameter('input-rpm',120)&&parameter('driven-teeth',60)
    }
    if(request.id==='dijkstra')return document.querySelector('[data-lesson-result]')?.textContent?.includes('total cost 12')
    const cad=document.querySelector<HTMLElement>('[data-lesson-workspace="cad"]');return request.id==='piston'?Math.abs(Number(cad?.dataset.explodeAmount)-.75)<.01:Math.abs(Number(cad?.dataset.sectionAmount)-.42)<.01
   },signal,'The experiment did not reach its expected local state. Restart to retry the saved model.',15000,playback)
   await gate();setPhase('Explaining the computed result');await narrate('result',lesson.result)
   appendLayerTurn(editor,request.pageId,layer.id,{role:'ai',text:`${lesson.result}`})
   signal.throwIfAborted();setPhase('Your turn');setDone(true);setRunning(false);setPaused(false);cursor.dispose()
  })().catch(error=>{setCanSkip(false);if(!signal.aborted){setError(error instanceof Error?error.message:'The explanation could not complete. Restart uses the same saved model.');setRunning(false)}cursor.dispose();pen.cancel()})
  return()=>{owner.abort(new DOMException('Explanation stopped','AbortError'));unsubscribe();unsubscribePause();cursor.dispose();pen.cancel();window.removeEventListener('keydown',key,true);window.removeEventListener('pointerdown',manual,true);window.removeEventListener('wheel',viewing,true);document.removeEventListener('visibilitychange',hidden)}
 },[request,editor])
 useEffect(()=>()=>controller.current?.abort(),[])
 if(!running&&!done&&!error)return null
 return createPortal(<div className="guided-lesson-controls" data-lesson-state={running?paused?'paused':'playing':done?'complete':error?'error':'ready'} data-lesson-revision={LESSON_REVISION} data-lesson-actions={actionCount} data-lesson-recoveries={recoveries}>
  {(running||done)&&<div className="explanation-toolbar" role="toolbar" aria-label="Explanation controls">
   <span className="explanation-brand"><i className={paused||done?'':'active'} />markr</span>
   <span className="guided-lesson-label" hidden>{paused?'Paused':phase}</span><span className="guided-narration-mode" hidden>{mode==='prepared-audio'?'Audio explanation':mode==='device-speech'?'Device voice':'Text explanation'}</span>
   <span className="explanation-divider" />
   {running&&<button className="explanation-icon" data-lesson-action={paused?'resume':'pause'} aria-label={paused?'Resume':'Pause'} title={paused?'Resume':'Pause'} onClick={()=>paused?resume():pause()}>{paused?<Play size={16}/>:<Pause size={16}/>}</button>}
   {running&&canSkip&&<button className="explanation-skip" data-lesson-action="skip-simulation" onClick={skipToSimulation}><SkipForward size={15}/>Skip to simulation</button>}
   {running&&!following&&<button className="explanation-icon" aria-label="Follow tutor" title="Follow tutor" onClick={()=>{autoFollow.current=true;setFollowing(true);if(request)editor.setCurrentPage(request.pageId)}}><ArrowUpRight size={16}/></button>}
   <button className="explanation-icon" aria-label="Restart" title="Restart" onClick={()=>{if(request){editor.setCurrentPage(request.pageId);begin(request.pageId)}else begin()}}><RotateCcw size={15}/></button>
   <button className="explanation-icon" aria-label={done?'Dismiss':'Cancel'} title={done?'Dismiss':'Cancel'} onClick={()=>{cancel();setDone(false);setCaption('');setError('');setWarning('')}}><X size={17}/></button>
  </div>}
  {paused&&pauseReason&&!pauseReason.startsWith('Paused · resume')&&<span className="guided-pause-reason" role="status">{pauseReason}</span>}
  {advance&&<button data-lesson-action="continue" disabled={paused} onClick={()=>next.current?.()}>Continue</button>}
  {warning&&<span className="guided-recovery" role="status">{warning}</span>}
  {error&&<div role="alert">{error}<button onClick={()=>begin(request?.pageId)}>Try again</button></div>}
  {caption&&(running||done)&&<p className="guided-caption" aria-live="polite">{caption}</p>}
 </div>,document.body)
}
