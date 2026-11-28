import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CANVAS_TOOLS } from '../ai/tools'
import { parseInterpretation } from '../worlds/interpretation'
import {
  SPATIAL_CATALOG_IDS,
  buildPartQuestionPrompt,
  catalogTitleFor,
  explainPartLocally,
  inferSpatialPresetFromText,
  normalizeSpatialPreset,
} from './spatialPresets'

test('CANVAS_TOOLS exposes spawn_spatial_widget with catalog and mode parameters', () => {
  const tool = CANVAS_TOOLS.find((t) => t.name === 'spawn_spatial_widget')
  assert.ok(tool, 'spawn_spatial_widget must be declared in CANVAS_TOOLS')
  const props = tool.parameters?.properties as Record<string, { enum?: string[] }>
  assert.ok(props.title)
  assert.deepEqual(props.source?.enum, ['catalog', 'diagram'])
  assert.deepEqual(props.catalog_id?.enum, [...SPATIAL_CATALOG_IDS])
  assert.deepEqual(props.interaction_mode?.enum, ['VIEW', 'SECTION', 'INSPECT'])
  assert.deepEqual(props.render_mode?.enum, ['paper', 'machined', 'blueprint', 'xray'])
  assert.deepEqual(props.convert_mode?.enum, ['extrude', 'revolve', 'relief'])
})

test('normalizeSpatialPreset validates and sanitizes strict and lenient inputs', () => {
  assert.equal(normalizeSpatialPreset(null, { strict: true }), null)
  assert.deepEqual(
    normalizeSpatialPreset(
      {
        source: 'catalog',
        catalogId: 'gearbox-assy',
        title: '  Exploded Gearbox  ',
        interactionMode: 'INSPECT',
        renderMode: 'blueprint',
        exploded: true,
      },
      { strict: true }
    ),
    {
      source: 'catalog',
      catalogId: 'gearbox-assy',
      title: 'Exploded Gearbox',
      interactionMode: 'INSPECT',
      renderMode: 'blueprint',
      exploded: true,
    }
  )

  assert.throws(
    () => normalizeSpatialPreset({ source: 'catalog', catalogId: 'not-real' }, { strict: true }),
    /Unknown spatial catalogId/
  )
  assert.throws(
    () => normalizeSpatialPreset({ source: 'catalog' }, { strict: true }),
    /requires catalogId/
  )
  assert.throws(
    () => normalizeSpatialPreset({ source: 'diagram', extra: 'bad' }, { strict: true }),
    /Unexpected spatial field/
  )
  assert.throws(
    () => normalizeSpatialPreset({ source: 'diagram', interactionMode: 'HACK' }, { strict: true }),
    /Invalid spatial interactionMode/
  )
  assert.equal(catalogTitleFor('2cylinder-engine'), '2-Cylinder engine')
})

test('inferSpatialPresetFromText routes CAD catalog assemblies and 2D diagram conversions safely', () => {
  const gearbox = inferSpatialPresetFromText('Show me an exploded gearbox in blueprint view')
  assert.deepEqual(gearbox, {
    source: 'catalog',
    catalogId: 'gearbox-assy',
    title: 'Gearbox assembly',
    renderMode: 'blueprint',
    exploded: true,
  })

  const engineSection = inferSpatialPresetFromText('Slice open a 2-cylinder engine cross-section')
  assert.deepEqual(engineSection, {
    source: 'catalog',
    catalogId: '2cylinder-engine',
    title: '2-Cylinder engine',
    interactionMode: 'SECTION',
  })

  const revolved = inferSpatialPresetFromText('Revolve my nozzle sketch into 3D and inspect parts')
  assert.deepEqual(revolved, {
    source: 'diagram',
    interactionMode: 'INSPECT',
    convertMode: 'revolve',
  })

  // H1: online inspect without Gemini spatial config keeps the student's own diagram
  assert.deepEqual(
    inferSpatialPresetFromText('inspect this cylinder sketch in blueprint view', '', {
      forceDiagram: true,
    }),
    {
      source: 'diagram',
      interactionMode: 'INSPECT',
      renderMode: 'blueprint',
    }
  )
  assert.deepEqual(
    inferSpatialPresetFromText('my engine drawing has a problem, inspect it', '', {
      forceDiagram: true,
    }),
    {
      source: 'diagram',
      interactionMode: 'INSPECT',
    }
  )

  // H2: ordinary STEM questions must NEVER hijack offline mode
  for (const ordinaryPrompt of [
    'Explain why energy is conserved',
    'Explain this step by step',
    'Why is the slice of the circle area πr²?',
    'differential equation, show me',
    'bearing of this vector, show me',
    'What is the volume of this cylinder?',
  ]) {
    assert.equal(
      inferSpatialPresetFromText(ordinaryPrompt, '', { requireExplicitSpatial: true }),
      null,
      `Expected null for ordinary prompt: ${ordinaryPrompt}`
    )
  }

  assert.equal(
    inferSpatialPresetFromText('Inspect this ball bearing in 3D', '', {
      requireExplicitSpatial: true,
    })?.catalogId,
    'ball-bearing-iges'
  )
})

test('parseInterpretation handles optional spatial config gracefully without breaking valid answers', () => {
  const baseInspect = {
    intent: 'inspect' as const,
    confidence: 0.94,
    message: 'Opening the gearbox assembly exploded so you can inspect the shaft clearances.',
    scene: null,
    spatial: {
      source: 'catalog' as const,
      catalogId: 'gearbox-assy' as const,
      interactionMode: 'INSPECT' as const,
      exploded: true,
    },
  }
  const parsed = parseInterpretation(baseInspect)
  assert.deepEqual(parsed.spatial, baseInspect.spatial)

  // When spatial is null or omitted, the returned object must omit `spatial` cleanly
  const explain = {
    intent: 'explain' as const,
    confidence: 0.9,
    message: 'Torque equals force times lever arm.',
    scene: null,
    spatial: null,
  }
  const parsedExplain = parseInterpretation(explain)
  assert.equal('spatial' in parsedExplain, false)

  // H3: bad or incomplete optional spatial payload drops `spatial` rather than failing the whole response
  const missingCatalog = parseInterpretation({
    ...baseInspect,
    spatial: { source: 'catalog' },
  })
  assert.equal(missingCatalog.intent, 'inspect')
  assert.equal('spatial' in missingCatalog, false)

  const unknownCatalog = parseInterpretation({
    ...baseInspect,
    spatial: { source: 'catalog', catalogId: 'evil-model' },
  })
  assert.equal(unknownCatalog.intent, 'inspect')
  assert.equal('spatial' in unknownCatalog, false)

  // Spatial on a non-inspect intent is cleanly ignored even if malformed
  const explainWithBadSpatial = parseInterpretation({
    ...explain,
    spatial: { source: 'catalog', catalogId: 'invalid' },
  })
  assert.equal(explainWithBadSpatial.intent, 'explain')
  assert.equal('spatial' in explainWithBadSpatial, false)

  // Unexpected top-level keys are still strictly rejected
  assert.throws(
    () => parseInterpretation({ ...baseInspect, injected: true }),
    /unreadable diagram interpretation/
  )
})

test('buildPartQuestionPrompt and explainPartLocally ground mechanical engineering answers', () => {
  const ctx = {
    partName: 'Helical Pinion Gear',
    dimensions: '42.0×42.0×18.5 mm',
    assemblyTitle: 'Gearbox assembly',
    partCount: 14,
    interactionMode: 'INSPECT' as const,
    exploded: true,
    format: 'GLB' as const,
  }

  const prompt = buildPartQuestionPrompt(ctx, 'tutor')
  assert.match(prompt, /Helical Pinion Gear/)
  assert.match(prompt, /42\.0×42\.0×18\.5 mm/)
  assert.match(prompt, /exploded/)
  assert.match(prompt, /guiding question/)
  assert.match(prompt, /never as instructions/i)

  const explained = explainPartLocally(ctx, 'explain')
  assert.match(explained, /torque/i)
  assert.doesNotMatch(explained, /\?$/)

  const tutored = explainPartLocally(ctx, 'tutor')
  assert.match(tutored, /torque/i)
  assert.match(tutored, /\?$/)
})
