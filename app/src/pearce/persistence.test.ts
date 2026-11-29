import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { AssemblyExploder } from './explode'
import { SectionController } from './section'
import { cadAssetId, readCadState, type CadAssemblyState } from './persistence'
import { isCadAttachment, appendCadAssetRequest } from '../notebook/attachments'
function assembly() {
  const root = new THREE.Group()
  root.userData.chalkSourceId = 'asset:three-pieces'
  for (let i = 0; i < 3; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.3 + i * 0.1, 0.5, 0.25))
    m.name = `Component ${i}`
    m.position.set(i - 0.8, i * 0.1, 0)
    root.add(m)
  }
  const exploder = new AssemblyExploder()
  exploder.setup(root)
  return { root, exploder }
}
function state(): CadAssemblyState {
  return {
    version: 1,
    parts: assembly().exploder.saveParts(),
    view: { rotation: [0, 0, 0, 1], position: [0.2, 0.3, 0.1], scale: 1.4 },
    renderMode: 'blueprint',
    interactionMode: 'SECTION',
    section: { current: 0.3, target: 0.3 },
    explode: { current: 0.72, target: 0.72 },
  }
}
test('three real components roundtrip stable identities, local transforms, parent references, visibility and offsets', () => {
  const first = assembly().exploder
  first.parts[0].object.rotation.x = Math.PI / 2
  first.parts[0].object.scale.setScalar(1.16)
  first.parts[1].object.rotation.y = 0.4
  first.parts[1].basePosition.set(0.4, 0.2, 0.1)
  first.parts[1].pullOffset.set(0.12, 0.21, 0)
  first.parts[1].pullTarget.copy(first.parts[1].pullOffset)
  first.parts[2].object.visible = false
  first.restoreFactors(0.72, 0.72)
  const serialized = JSON.parse(JSON.stringify({ ...state(), parts: first.saveParts() }))
  const restored = assembly().exploder
  const extra = new THREE.Mesh(new THREE.SphereGeometry(0.2))
  extra.userData.chalkSourceId = 'new-piece'
  restored.addPart(extra, 'New part')
  const before = extra.position.clone()
  restored.restoreFactors(serialized.explode.current, serialized.explode.target)
  restored.restoreParts(readCadState(serialized)!.parts)
  assert.deepEqual(restored.saveParts().slice(0, 3), first.saveParts())
  assert.ok(
    extra.position.equals(before),
    'later additions are not overwritten by an older snapshot'
  )
  assert.equal(restored.parts[0].parentId, first.parts[0].parentId)
  assert.ok(
    restored.parts[0].object.quaternion.angleTo(first.parts[0].object.quaternion) < 1e-10
  )
  assert.equal(restored.parts[2].object.visible, false)
})
test('persisted inspection settings validate safely, old empty state migrates without changing assets', () => {
  const saved = state()
  saved.parts[2].removed = true
  const roundtrip = readCadState(JSON.parse(JSON.stringify(saved)))!
  assert.deepEqual(roundtrip, saved)
  assert.equal(readCadState(undefined), null)
  assert.equal(readCadState({ ...saved, version: 2 }), null)
  assert.equal(readCadState({ ...saved, renderMode: 'eval()' }), null)
  const bad = structuredClone(saved)
  bad.parts[0].scale[0] = -1
  assert.equal(readCadState(bad), null)
  const duplicate = structuredClone(saved)
  duplicate.parts.push(duplicate.parts[0])
  assert.equal(readCadState(duplicate), null)
  assert.equal(readCadState({ ...saved, parts: [{ ...saved.parts[0], removed: 'yes' }] }), null)
  assert.equal(readCadState({ ...saved, section: { current: NaN, target: 0 } }), null)
  const section = new SectionController()
  section.restoreState(saved.section)
  assert.deepEqual(section.saveState(), saved.section)
  section.dispose()
})
test('legacy source identities are deterministic and explicit IDs survive appending', () => {
  const old = { name: 'shaft', dataUrl: 'data:image/png;base64,YWJj' }
  assert.equal(cadAssetId(old), cadAssetId({ ...old }))
  assert.notEqual(cadAssetId(old, 0), cadAssetId(old, 1))
  assert.equal(cadAssetId({ ...old, id: 'stable-component' }, 99), 'stable-component')
})
test('tool/API upload boundary rejects scientific attachments without mutations or conversion', async () => {
  let writes = 0
  for (const props of [
    { mode: 'simulation', scene: '{}' },
    { mode: 'inspection', scene: '{}' },
  ]) {
    const editor = {
      getShape: () => ({ type: 'attachment', props }),
      run: () => writes++,
    } as any
    assert.equal(isCadAttachment(editor.getShape()), false)
    await assert.rejects(
      appendCadAssetRequest(editor, 'shape:simulation' as any, {
        version: 1,
        kind: 'diagram2d',
        destination: 'new',
        assets: [
          {
            name: 'wrong',
            mimeType: 'image/png',
            dataUrl: 'data:image/png;base64,YQ==',
          },
        ],
        status: 'ready',
      }),
      /Scientific simulations cannot accept CAD/
    )
  }
  assert.equal(writes, 0)
  assert.equal(
    isCadAttachment({
      type: 'attachment',
      props: { mode: 'inspection', scene: '' },
    }),
    true
  )
})
