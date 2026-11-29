import assert from 'node:assert/strict'
import test from 'node:test'
import { Box, type Editor, type TLPageId } from 'tldraw'
import { validateMarks, markPaths } from './layers/annotations'
import { handwriting, humanizePaths, pathLength } from './layers/handwriting'
import { clearLayer, layerShapeVisibility, readLayers, selectLayer, appendLayerTurn } from './layers/sessions'

test('layer tool schema rejects colour overrides, unknown commands, nonfinite or unbounded paths', () => {
  const good = { kind: 'circle', target: 'the force equation' }
  assert.equal(validateMarks([good])[0].kind, 'circle')
  for (const raw of [[], Array(7).fill(good), [{ ...good, color: 'red' }], [{ ...good, kind: 'delete' }], [{kind:'note',target:'equation',text:'x'.repeat(181)}], [{kind:'arrow',target:'equation'}], [{kind:'freehand',target:'equation',points:[[0,0],[Infinity,1]]}], [{kind:'freehand',target:'equation',points:[[-1,0],[1,1]]}]]) assert.throws(() => validateMarks(raw))
  assert.ok(markPaths({kind:'circle',target:'x'},new Box(100,200,80,60))[0].length > 40)
  assert.equal(markPaths({kind:'arrow',target:'x',toTarget:'y'},new Box(100,200,80,60),new Box(300,400,50,50)).length,3)
})
test('handwriting supplies real ordered strokes for notes and equations, with line wrapping', () => {
  const paths = handwriting('Force = mass × a\nθ² + π = 3.14',0,0,180)
  assert.ok(paths.length > 25)
  assert.ok(paths.every(p => p.length >= 2 && p.flat().every(Number.isFinite)))
  assert.ok(paths.reduce((n,p)=>n+pathLength(p),0)>200)
  assert.ok(Math.max(...paths.flat().map(p=>p[1]))>20)
  const source: [number, number][][] = [[[0,0],[100,0]]]
  const human = humanizePaths(source, 'stable student pen')
  assert.deepEqual(human, humanizePaths(source, 'stable student pen'))
  assert.deepEqual(human[0][0], [0,0]); assert.deepEqual(human[0].at(-1), [100,0])
  assert.ok(human[0].slice(1,-1).some(point => point[1] !== 0))
})
test('persistent colour ownership isolates history, visibility and clearing from same-colour student ink', () => {
  const id = 'page:test' as TLPageId
  let page = {id,meta:{}}
  const shapes = new Map<string,any>()
  const editor = {
    getCurrentPageId:()=>id,getPage:()=>page,
    updatePage:(update:any)=>{page={...page,...update}},
    getPageShapeIds:()=>new Set(shapes.keys()),getShape:(id:string)=>shapes.get(id),
    run:(fn:()=>void)=>fn(),deleteShapes:(ids:string[])=>ids.forEach(id=>shapes.delete(id)),
  } as unknown as Editor
  const orange=selectLayer(editor,id,'orange');appendLayerTurn(editor,id,orange.id,{role:'user',text:'Explain this'})
  const blue=selectLayer(editor,id,'blue')
  shapes.set('student',{id:'student',type:'draw',props:{color:'orange'},meta:{}})
  shapes.set('orange',{id:'orange',type:'chalk-mark',meta:{ai:true,chalkLayer:{pageId:id,sessionId:orange.id}}})
  shapes.set('blue',{id:'blue',type:'chalk-mark',meta:{ai:true,chalkLayer:{pageId:id,sessionId:blue.id}}})
  const restored=readLayers(JSON.parse(JSON.stringify((page.meta as any).chalkLayers)))
  assert.equal(restored.sessions.orange?.history.length,1);assert.equal(restored.sessions.blue?.history.length,0)
  restored.sessions.orange!.visible=false;(page.meta as any).chalkLayers=restored
  assert.equal(layerShapeVisibility(shapes.get('orange'),editor),'hidden')
  assert.equal(layerShapeVisibility(shapes.get('student'),editor),'inherit')
  clearLayer(editor,id,orange.id)
  assert.deepEqual([...shapes.keys()],['student','blue'])
  assert.ok((page.meta as any).chalkLayers.sessions.blue)
})
