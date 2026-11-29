import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Live3DTutorSession,
  PEARCE_LIVE_TOOLS,
  WORKSHOP_LIVE_TOOLS,
  type Live3DStatus,
} from '../ai/live3dSession'

test('PEARCE_LIVE_TOOLS and WORKSHOP_LIVE_TOOLS declare complete bidirectional 3D controls', () => {
  const pearceNames = PEARCE_LIVE_TOOLS.map((t) => t.name)
  assert.deepEqual(pearceNames, [
    'focus_part',
    'set_explode',
    'set_section',
    'set_render_mode',
    'set_camera_view',
    'reset_view',
    'disassemble_part',
    'reassemble_part',
    'start_reassembly_challenge',
    'get_assembly_status',
  ])

  const workshopNames = WORKSHOP_LIVE_TOOLS.map((t) => t.name)
  assert.deepEqual(workshopNames, [
    'set_parameter',
    'set_playback',
    'set_camera_view',
    'reset_simulation',
    'get_live_measurements',
  ])

  for (const tool of [...PEARCE_LIVE_TOOLS, ...WORKSHOP_LIVE_TOOLS]) {
    assert.ok(tool.name && tool.description, `Tool ${tool.name} needs name and description`)
    assert.ok(tool.parameters, `Tool ${tool.name} needs parameters schema`)
  }
})

test('Live3DTutorSession fails gracefully with a calm status when no key or server token is available', async () => {
  const statuses: Array<{ status: Live3DStatus; detail?: string }> = []
  const session = new Live3DTutorSession({
    apiKey: '   ',
    tutorStyle: 'explain',
    workspaceKind: 'pearce',
    getContextSummary: () => 'Model: Simple pendulum',
    captureFrameJpeg: () => null,
    tools: PEARCE_LIVE_TOOLS,
    onToolCall: () => ({ response: { ok: true } }),
    callbacks: {
      onStatus: (status, detail) => statuses.push({ status, detail }),
      onCaption: () => {},
      onAction: () => {},
      onLevels: () => {},
    },
  })

  const ok = await session.start()
  assert.equal(ok, false)
  assert.equal(session.isConnected, false)
  assert.equal(statuses.at(-1)?.status, 'error')
  assert.ok((statuses.at(-1)?.detail || '').length > 0)

  // Calling interaction/mute/text/disconnect on an inactive session must never throw.
  session.notifyInteraction('orbited')
  session.setMuted(true)
  session.sendTextMessage('hello')
  session.disconnect()
})

test('Live3DTutorSession defaults shareView to false in pearce mode and true in workshop mode', () => {
  let captureCount = 0
  const pearce = new Live3DTutorSession({
    apiKey: '',
    tutorStyle: 'explain',
    workspaceKind: 'pearce',
    getContextSummary: () => '2-Cylinder Engine',
    captureFrameJpeg: () => {
      captureCount++
      return 'fake-jpeg'
    },
    captureFrameJpegAsync: async () => {
      captureCount++
      return 'fake-jpeg'
    },
    tools: PEARCE_LIVE_TOOLS,
    onToolCall: () => ({ response: { ok: true } }),
    callbacks: {
      onStatus: () => {},
      onCaption: () => {},
      onAction: () => {},
      onLevels: () => {},
    },
  })
  assert.equal(pearce.isSharingView, false)
  pearce.notifyInteraction('orbited')
  pearce.setShareView(false)
  assert.equal(captureCount, 0, 'Pearce mode must never capture viewport frames when shareView is false')

  const workshop = new Live3DTutorSession({
    apiKey: '',
    tutorStyle: 'explain',
    workspaceKind: 'workshop',
    getContextSummary: () => 'Simple pendulum',
    captureFrameJpeg: () => 'fake-jpeg',
    tools: WORKSHOP_LIVE_TOOLS,
    onToolCall: () => ({ response: { ok: true } }),
    callbacks: {
      onStatus: () => {},
      onCaption: () => {},
      onAction: () => {},
      onLevels: () => {},
    },
  })
  assert.equal(workshop.isSharingView, true)
})
