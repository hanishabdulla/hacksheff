import { LESSON_MODEL_POSITIONS } from './targets'
import { type Editor, type TLPageId, type TLShapeId } from 'tldraw'
import { createPendulumReference, createGearScene } from '../simulation/examples'
import { applyParameter } from '../simulation/parameters'
import { validateScientificScene } from '../simulation/validation'
import { addAttachment } from '../notebook/attachments'
import type { AttachmentShape } from '../notebook/AttachmentShape'
import type { DiagramSelection } from '../worlds/contracts'
import { isNetworkBlocked } from '../notebook/offGrid'
import { resolveLessonPage, LESSON_TARGETS } from './pages'
import { LESSONS, type LessonId } from './definitions'
const prepared = new Map<LessonId, Promise<{scene?: ReturnType<typeof createGearScene>; assets?: unknown[]; preview: string}>>()
export function prepareLessonModel(id: LessonId) {
 let pending=prepared.get(id)
 if (!pending) {
  pending=(async()=>{
   if(id==='pendulum'||id==='gears') {
    let scene=id==='pendulum'?createPendulumReference():createGearScene()
    scene.id=`prepared-${id}`;scene.title=LESSONS[id].title
    if(id==='pendulum') {
     scene=applyParameter(scene,scene.parameters.find(p=>p.id==='length-rod-1')!,1)
     const anchor=scene.objects.find(o=>o.kind==='anchor')!
     scene.objects=scene.objects.map(o=>o.kind==='bob'?{...o,position:[anchor.position[0]+Math.sin(25*Math.PI/180),anchor.position[1]-Math.cos(25*Math.PI/180),0]}:o)
     scene.objects=scene.objects.map(o=>o.kind==='bob'?{...o,color:'#e35b53'}:o)
    } else {
     scene.annotations=scene.annotations.map(annotation=>annotation.id==='output'?{...annotation,title:'Output speed follows tooth ratio'}:annotation)
     scene.parameters.push({id:'driven-teeth',label:'Driven teeth',targetId:'driven',property:'teeth',control:'slider',unit:'teeth',value:40,min:6,max:120,step:1})
    }
    scene=validateScientificScene(scene)
    const{renderPreview}=await import('../notebook/preview')
    return{scene,preview:await renderPreview(scene)}
   }
   if(id==='piston') {
    const{createPistonAssemblySpec}=await import('../pearce/vectorLift'),{buildParametricAssembly}=await import('../pearce/parametric3d')
    const{renderObjectToTransparentPng}=await import('../pearce/load'),{disposeObjectTree}=await import('../simulation/offscreen-renderer')
    const spec=createPistonAssemblySpec(),group=buildParametricAssembly(spec)
    let preview='';try{preview=renderObjectToTransparentPng(group)}finally{disposeObjectTree(group)}
    return{preview,assets:[{version:1,kind:'parametric',destination:'new',parametricSpec:spec,specSource:'recognizer',assetsRevision:1,assets:[],status:'ready'}]}
   }
   if(id==='engine') {
    if(!isNetworkBlocked()) await Promise.all(['/models/2CylinderEngine.glb','/models/2cylinder-engine.parts.json','/models/2cylinder-engine.tour.json'].map(url=>fetch(url,{cache:'force-cache'}).then(r=>{if(!r.ok)throw new Error('Prepared engine asset unavailable.')})))
    return{preview:'/models/lesson-engine-preview.png',assets:[{version:1,kind:'catalog',destination:'new',catalogId:'2cylinder-engine',assets:[],status:'ready'}]}
   }
   // Same five vertices, seven edges and initial weights as the computed graph runtime.
   const { GRAPH_EDGES, INITIAL_WEIGHTS } = await import('./dijkstra')
   const nodes: Record<string,[number,number]> = {A:[70,170],B:[230,60],C:[230,280],D:[390,120],E:[480,270]}
   const edges=GRAPH_EDGES.map(e=>{const a=nodes[e.from],b=nodes[e.to];return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#777" stroke-width="3"/><text x="${(a[0]+b[0])/2+12}" y="${(a[1]+b[1])/2-10}" fill="#436a9d" font-size="22">${INITIAL_WEIGHTS[e.id]}</text>`}).join('')
   const vertices=Object.entries(nodes).map(([id,[x,y]])=>`<circle cx="${x}" cy="${y}" r="24" fill="#f6f4f0" stroke="#436a9d" stroke-width="3"/><text x="${x}" y="${y+8}" text-anchor="middle" fill="#303640" font-size="24">${id}</text>`).join('')
   return{preview:`data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 550 340">${edges}${vertices}</svg>`)}`}
  })()
  prepared.set(id,pending);pending.catch(()=>prepared.delete(id))
 }
 return pending
}
export function matchingPreparedSelection(editor:Editor,selection:DiagramSelection): LessonId|null {
 const page=resolveLessonPage(editor,editor.getCurrentPageId())
 if(!page?.valid)return null
 const target=LESSON_TARGETS[page.id].diagram,b=selection.bounds
 const intersection=Math.max(0,Math.min(b.x+b.w,target.x+target.w)-Math.max(b.x,target.x))*Math.max(0,Math.min(b.y+b.h,target.y+target.h)-Math.max(b.y,target.y))
 return intersection/(target.w*target.h)>.72&&b.w*b.h<target.w*target.h*2.8?page.id:null
}
export async function launchPreparedModel(editor:Editor,id:LessonId,selection:DiagramSelection,isCurrent:()=>boolean=()=>true):Promise<TLShapeId> {
 const pageId=editor.getCurrentPageId(),model=await prepareLessonModel(id)
 if(!isCurrent()||editor.getCurrentPageId()!==pageId)throw new DOMException('Canceled','AbortError')
 const existing=editor.getCurrentPageShapes().find(s=>s.type==='attachment'&&s.meta.preparedLesson===id)
 if(existing)return existing.id
 const area=LESSON_MODEL_POSITIONS[id]
 if(![area.x,area.y,area.w,area.h].every(Number.isFinite)||area.w<=0||area.h<=0||area.x<0||area.y<0||area.x+area.w>960||area.y+area.h>1320)throw new Error('Invalid authored model destination.')
 if(!resolveLessonPage(editor,pageId)?.valid)throw new Error('The prepared source changed. Open the revised lesson page before launching.')
 const shapeId=await addAttachment(editor,null,null,model.preview,isCurrent,true,area)
 if(!shapeId)throw new Error('The prepared model could not be placed.')
 const scene=model.scene?{...model.scene,id:`lesson-${id}-${pageId}`}:undefined
 editor.run(()=>editor.updateShape<AttachmentShape>({id:shapeId,type:'attachment',props:{title:LESSONS[id].title,mode:scene||id==='dijkstra'?'simulation':'inspection',scene:scene?JSON.stringify(scene):'',assets:JSON.stringify(model.assets||[]),sourceIds:JSON.stringify(selection.shapeIds)},meta:{preparedLesson:id,...(id==='dijkstra'?{guidedGraph:true}:{})}}),{history:'ignore'})
 return shapeId
}
export function warmLessonPage(editor:Editor,pageId:TLPageId) {
 const page=resolveLessonPage(editor,pageId)
 if(page?.valid)void prepareLessonModel(page.id).catch(()=>{})
}
