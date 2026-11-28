import { GoogleGenAI, ThinkingLevel } from '@google/genai'
import {
  Box,
  createShapeId,
  toRichText,
  type Editor,
  type TLShapeId,
} from 'tldraw'
import { arrayBufferToBase64 } from './audioEngine'
import { addSpatialAttachment } from '../notebook/attachments'
import {
  catalogTitleFor,
  normalizeSpatialPreset,
  type SpatialWidgetPreset,
} from '../pearce/spatialPresets'

export interface CanvasSnapshot {
  bounds: Box
  jpegBase64: string
  mimeType?: string
  isEmpty: boolean
}

export interface ToolCallInput {
  name: string
  args: Record<string, unknown>
}

function createBlankWhiteJpegBase64(width = 768, height = 512): string {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
  }
  return c.toDataURL('image/jpeg', 0.8).split(',')[1]
}

export async function captureViewportSnapshot(editor: Editor): Promise<CanvasSnapshot> {
  const vb = editor.getViewportPageBounds().clone()
  const ids = [...editor.getCurrentPageShapeIds()]

  if (ids.length === 0) {
    return {
      bounds: vb,
      jpegBase64: createBlankWhiteJpegBase64(),
      isEmpty: true,
    }
  }

  try {
    const maxDim = Math.max(vb.w, vb.h, 1)
    const scale = Math.min(1.5, 1024 / maxDim)
    const result = await editor.toImage(ids, {
      format: 'jpeg',
      bounds: vb,
      padding: 0,
      background: true,
      scale,
      quality: 0.85,
    })
    const buf = await result.blob.arrayBuffer()
    return {
      bounds: vb,
      jpegBase64: arrayBufferToBase64(buf),
      isEmpty: false,
    }
  } catch {
    return {
      bounds: vb,
      jpegBase64: createBlankWhiteJpegBase64(),
      isEmpty: true,
    }
  }
}

export async function groundTarget(
  ai: GoogleGenAI,
  flashModel: string,
  editor: Editor,
  snap: CanvasSnapshot,
  target: string,
  signal?: AbortSignal,
): Promise<Box> {
  signal?.throwIfAborted()
  const fallbackBox = new Box(
    snap.bounds.midX - 90,
    snap.bounds.midY - 50,
    180,
    100
  )

  if (snap.isEmpty || !target || target.toLowerCase() === 'center') {
    return fallbackBox
  }

  try {
    const res = await ai.models.generateContent({
      model: flashModel,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: snap.mimeType || 'image/jpeg',
                data: snap.jpegBase64,
              },
            },
            {
              text: `Locate this exact element in the whiteboard image: "${target}".
Return ONLY a JSON object with a single key "box_2d" as [ymin, xmin, ymax, xmax] with integers from 0 to 1000 tightly enclosing the target.`,
            },
          ],
        },
      ],
      config: {
        abortSignal: signal,
        responseMimeType: 'application/json',
        temperature: 0,
        thinkingConfig: { thinkingBudget: 0 },
      },
    })

    const raw = res.text?.trim() || ''
    signal?.throwIfAborted()
    const parsed = JSON.parse(raw) as { box_2d?: number[] }
    const b2d = parsed.box_2d
    if (!Array.isArray(b2d) || b2d.length !== 4) return fallbackBox

    const [y0, x0, y1, x1] = b2d.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)))
    const w = Math.max(24, ((x1 - x0) / 1000) * snap.bounds.w)
    const h = Math.max(24, ((y1 - y0) / 1000) * snap.bounds.h)
    const box = new Box(
      snap.bounds.x + (x0 / 1000) * snap.bounds.w,
      snap.bounds.y + (y0 / 1000) * snap.bounds.h,
      w,
      h
    )

    // Snap to nearest non-AI student ink shapes
    const padded = box.clone().expandBy(Math.max(10, box.w * 0.12))
    const hits = editor
      .getCurrentPageShapes()
      .filter((s) => !(s.meta as Record<string, unknown>)?.ai)
      .map((s) => editor.getShapePageBounds(s))
      .filter((sb): sb is Box => Boolean(sb && sb.collides(padded)))

    if (hits.length > 0) {
      const union = Box.Common(hits)
      const unionArea = union.w * union.h
      const boxArea = box.w * box.h
      if (unionArea < boxArea * 2.6 && unionArea > 16) {
        return union.clone().expandBy(12)
      }
    }

    return box.expandBy(8)
  } catch {
    signal?.throwIfAborted()
    return fallbackBox
  }
}

export async function animateLaserTo(
  editor: Editor,
  toPt: { x: number; y: number },
  durationMs = 240,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  try {
    const vb = editor.getViewportPageBounds()
    const fromPt = { x: vb.maxX - 70, y: vb.maxY - 70 }
    const scribble = editor.scribbles.addScribble({
      color: 'laser',
      size: 10,
      taper: true,
      opacity: 0.9,
      shrink: 0.14,
    })

    const steps = 10
    for (let i = 0; i <= steps; i++) {
      if (signal?.aborted) { editor.scribbles.stop(scribble.id); return }
      const t = i / steps
      const ease = 1 - Math.pow(1 - t, 3)
      const arcY = Math.sin(t * Math.PI) * -40
      const x = fromPt.x + (toPt.x - fromPt.x) * ease
      const y = fromPt.y + (toPt.y - fromPt.y) * ease + arcY
      editor.scribbles.addPoint(scribble.id, x, y)
      await new Promise((r) => setTimeout(r, durationMs / steps))
    }
    editor.scribbles.stop(scribble.id)
  } catch {
    // non-fatal
  }
}

function stripCodeFences(text: string): string {
  const trimmed = text.trim()
  const match = trimmed.match(/^```(?:html)?\s*([\s\S]*?)```$/i)
  return match ? match[1].trim() : trimmed
}

export async function generateDiagramImage(
  ai: GoogleGenAI,
  imageModel: string,
  title: string,
  prompt: string
): Promise<string> {
  const fullPrompt = `Create a crisp, clean, museum-grade educational technical diagram / cutaway illustration on a pure white background with legible, neat English labels and callout lines.
Subject: ${title}
Details: ${prompt}
Style: Modern vector textbook infographic (like Kurzgesagt / DK Eyewitness / Apple technical illustration), high contrast, clean whitespace so a student can annotate on top with an Apple Pencil.`

  const res = await ai.models.generateContent({
    model: imageModel,
    contents: fullPrompt,
    config: {
      responseModalities: ['IMAGE', 'TEXT'],
    },
  })

  const parts = res.candidates?.[0]?.content?.parts || []
  const imgPart = parts.find((p) => p.inlineData?.mimeType?.startsWith('image/'))
  if (!imgPart?.inlineData?.data) {
    throw new Error('Image model did not return an image.')
  }
  return `data:${imgPart.inlineData.mimeType};base64,${imgPart.inlineData.data}`
}

export async function generateWidgetHtml(
  ai: GoogleGenAI,
  flashModel: string,
  title: string,
  spec: string,
  w: number,
  h: number,
  previousError?: string
): Promise<string> {
  // If the model already sent valid HTML inside spec, use it directly!
  if (spec.trim().toLowerCase().startsWith('<!doctype html') || spec.trim().toLowerCase().startsWith('<html')) {
    return stripCodeFences(spec)
  }

  const retryHint = previousError
    ? `\n\nIMPORTANT: Your previous attempt threw this runtime error: "${previousError}". Fix it cleanly.`
    : ''

  const prompt = `Build a single self-contained HTML5 interactive simulation (Brilliant.org / PhET / Apple Keynote quality) for an iPad whiteboard.
Title: ${title}
Specification: ${spec}
Viewport: ${w}px × ${h - 36}px.

STRICT ENGINEERING RULES:
- Output ONLY raw HTML starting with <!doctype html>. Zero markdown fences, zero commentary.
- 100% self-contained vanilla HTML + CSS + JavaScript (HTML5 Canvas 2D with devicePixelRatio scaling, or crisp SVG). ZERO external CDNs, ZERO fetch calls, ZERO third-party imports.
- Layout:
  * Full-bleed dark studio canvas (#0b1120) with subtle radial glow and crisp anti-aliased graphics (cyan #38bdf8, violet #a78bfa, amber #fbbf24, emerald #34d399, coral #fb7185).
  * Top-left floating compact HUD badge showing 2–3 live numeric telemetry values (e.g. velocity, angle, slope, energy, RCS, FPS/step) updating in real time.
  * Bottom compact frosted-glass control bar (height ~54px, flex wrap, pointer-events:auto) with 2–3 touch-friendly range sliders (with live value labels) and 1–2 action buttons (Play/Pause, Reset, or Mode toggle). All buttons >= 34px tall.
- Direct Manipulation & Physics:
  * Set \`touch-action: none;\` on the canvas so Apple Pencil and finger drags never scroll the page.
  * Use Pointer Events (\`pointerdown\`, \`pointermove\`, \`pointerup\`) so the user can directly drag points, bobs, emitters, sliders, or tap on the canvas to interact!
  * Run a smooth 60fps \`requestAnimationFrame\` loop with clamped \`dt = Math.min(0.033, ...)\` so physics never explodes, with glowing motion trails, vectors, or animated waves/particles.
  * Resize canvas cleanly on \`window.resize\` using \`window.devicePixelRatio || 1\`.
- Keep the code clean, modular, and bug-free (around 160–260 lines). Zero undefined variables, zero NaN math.${retryHint}`

  const res = await ai.models.generateContent({
    model: flashModel,
    contents: prompt,
    config: {
      temperature: 0.35,
      thinkingConfig: { thinkingBudget: 0 },
    },
  })

  return stripCodeFences(res.text || '')
}

const widgetSpecCache = new Map<
  TLShapeId,
  { title: string; spec: string; w: number; h: number; retried: boolean }
>()

export async function retryWidgetIfNeeded(
  editor: Editor,
  ai: GoogleGenAI,
  flashModel: string,
  shapeIdStr: string,
  errorMsg: string
): Promise<void> {
  const shapeId = shapeIdStr as TLShapeId
  const cached = widgetSpecCache.get(shapeId)
  if (!cached || cached.retried) {
    const existing = editor.getShape(shapeId)
    if (existing) {
      editor.updateShape({
        id: shapeId,
        type: 'widget',
        props: { status: 'error', errorText: errorMsg },
      })
    }
    return
  }

  cached.retried = true
  try {
    const html = await generateWidgetHtml(
      ai,
      flashModel,
      cached.title,
      cached.spec,
      cached.w,
      cached.h,
      errorMsg
    )
    editor.updateShape({
      id: shapeId,
      type: 'widget',
      props: { html, status: 'ready', errorText: '' },
    })
  } catch (err) {
    editor.updateShape({
      id: shapeId,
      type: 'widget',
      props: {
        status: 'error',
        errorText: err instanceof Error ? err.message : String(err),
      },
    })
  }
}

async function computeCardPosition(
  editor: Editor,
  ai: GoogleGenAI,
  flashModel: string,
  snap: CanvasSnapshot,
  nearTarget: string,
  dims: { w: number; h: number }
): Promise<{ x: number; y: number }> {
  const vb = editor.getViewportPageBounds()
  let x = vb.midX - dims.w / 2
  let y = vb.midY - dims.h / 2 - 16

  if (nearTarget && !snap.isEmpty) {
    const box = await groundTarget(ai, flashModel, editor, snap, nearTarget)
    x = box.maxX + 28
    y = Math.max(vb.y + 40, box.y - 20)
    if (x + dims.w > vb.maxX - 20) {
      x = Math.max(vb.x + 24, box.x - dims.w - 28)
    }
    if (x < vb.x + 20) {
      x = Math.max(vb.x + 24, vb.midX - dims.w / 2)
      y = Math.min(vb.maxY - dims.h - 100, box.maxY + 24)
    }
  }
  return { x, y }
}

export async function executeCanvasTool(
  editor: Editor,
  ai: GoogleGenAI,
  flashModel: string,
  imageModel: string,
  snap: CanvasSnapshot,
  call: ToolCallInput,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  // A selected explanation annotates the existing drawing; generation has a separate owner.
  if (signal && !['highlight', 'draw_arrow', 'add_note', 'clear_my_marks'].includes(call.name)) return 'Use the existing drawing and world for this explanation.'
  const args = call.args || {}

  if (call.name === 'clear_my_marks') {
    const aiIds = editor
      .getCurrentPageShapes()
      .filter((s) => Boolean((s.meta as Record<string, unknown>)?.ai))
      .map((s) => s.id)
    if (aiIds.length > 0) {
      editor.deleteShapes(aiIds)
    }
    return `Cleared ${aiIds.length} AI marks.`
  }

  if (call.name === 'highlight') {
    const target = String(args.target || 'center')
    const style = String(args.style || 'circle')
    const tone = String(args.tone || 'focus')
    const color =
      tone === 'mistake' ? 'red' : tone === 'correct' ? 'green' : 'violet'

    const box = await groundTarget(ai, flashModel, editor, snap, target, signal)
    await animateLaserTo(editor, { x: box.midX, y: box.midY }, 240, signal)
    signal?.throwIfAborted()

    const id = createShapeId()
    if (style === 'underline') {
      editor.createShape({
        id,
        type: 'arrow',
        x: box.x,
        y: box.maxY + 6,
        meta: { ai: true },
        props: {
          color,
          dash: 'draw',
          size: 'm',
          arrowheadStart: 'none',
          arrowheadEnd: 'none',
          start: { x: 0, y: 0 },
          end: { x: Math.max(40, box.w), y: 0 },
        },
      })
    } else {
      editor.createShape({
        id,
        type: 'geo',
        x: box.x,
        y: box.y,
        opacity: 0.1,
        meta: { ai: true },
        props: {
          geo: style === 'box' ? 'rectangle' : 'ellipse',
          w: Math.max(44, box.w),
          h: Math.max(36, box.h),
          color,
          dash: 'draw',
          fill: 'none',
          size: 'm',
        },
      })
      editor.animateShape(
        { id, type: 'geo', opacity: 1 },
        { animation: { duration: 280 } }
      )
    }
    return `Highlighted "${target}" (${style}, ${tone}).`
  }

  if (call.name === 'draw_arrow') {
    const fromDesc = String(args.from_target || 'center')
    const toDesc = String(args.to_target || 'center')
    const label = args.label ? String(args.label).slice(0, 32) : ''

    const [fromBox, toBox] = await Promise.all([
      groundTarget(ai, flashModel, editor, snap, fromDesc, signal),
      groundTarget(ai, flashModel, editor, snap, toDesc, signal),
    ])

    await animateLaserTo(editor, { x: fromBox.midX, y: fromBox.midY }, 200, signal)
    signal?.throwIfAborted()

    const id = createShapeId()
    editor.createShape({
      id,
      type: 'arrow',
      x: fromBox.midX,
      y: fromBox.midY,
      meta: { ai: true },
      props: {
        color: 'violet',
        dash: 'draw',
        size: 'm',
        font: 'draw',
        start: { x: 0, y: 0 },
        end: {
          x: toBox.midX - fromBox.midX,
          y: toBox.midY - fromBox.midY,
        },
        richText: toRichText(label),
      },
    })
    return `Drew arrow from "${fromDesc}" to "${toDesc}".`
  }

  if (call.name === 'add_note') {
    const nearTarget = String(args.near_target || 'center')
    const text = String(args.text || '').trim().slice(0, 80)
    if (!text) return 'Empty note skipped.'

    const box = await groundTarget(ai, flashModel, editor, snap, nearTarget, signal)
    const vb = editor.getViewportPageBounds()

    let x = box.maxX + 20
    let y = box.y
    if (x + 220 > vb.maxX) {
      x = Math.max(vb.x + 24, box.x)
      y = box.maxY + 18
    }

    await animateLaserTo(editor, { x, y }, 200, signal)
    signal?.throwIfAborted()

    const id = createShapeId()
    editor.createShape({
      id,
      type: 'text',
      x,
      y,
      meta: { ai: true },
      props: {
        color: 'violet',
        size: 'm',
        font: 'draw',
        autoSize: true,
        richText: toRichText(text),
      },
    })
    return `Added note "${text}".`
  }

  if (call.name === 'spawn_spatial_widget') {
    const nearTarget = args.near_target ? String(args.near_target) : ''
    const rawPreset = {
      source: args.source ?? (args.catalog_id ? 'catalog' : 'diagram'),
      catalogId: args.catalog_id,
      title: args.title ? String(args.title).slice(0, 64) : undefined,
      interactionMode: args.interaction_mode,
      renderMode: args.render_mode,
      exploded: typeof args.exploded === 'boolean' ? args.exploded : undefined,
      convertMode: args.convert_mode,
    }
    const preset: SpatialWidgetPreset = normalizeSpatialPreset(rawPreset) ?? {
      source: 'catalog',
      catalogId: 'gearbox-assy',
      title: String(args.title || '3D CAD Assembly').slice(0, 64),
    }
    if (!preset.title && preset.catalogId) {
      preset.title = catalogTitleFor(preset.catalogId)
    }

    let anchorBox = snap.bounds
    if (nearTarget && !snap.isEmpty) {
      anchorBox = await groundTarget(ai, flashModel, editor, snap, nearTarget, signal)
    }
    signal?.throwIfAborted()

    let selection: {
      shapeIds: string[]
      bounds: { x: number; y: number; w: number; h: number }
      imageDataUrl: string
    }

    if (preset.source === 'diagram') {
      if (snap.isEmpty) {
        return 'Draw or circle a sketch on the page first so I can convert it to 3D.'
      }
      const candidates = editor
        .getCurrentPageShapes()
        .filter((s) => s.type !== 'attachment' && s.type !== 'widget')
        .map((s) => ({ shape: s, bounds: editor.getShapePageBounds(s) }))
        .filter((entry): entry is { shape: (typeof entry)['shape']; bounds: Box } =>
          Boolean(entry.bounds && entry.bounds.collides(anchorBox))
        )

      if (candidates.length === 0) {
        return 'Draw or circle a sketch on the page first so I can convert it to 3D.'
      }

      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity
      for (const { bounds } of candidates) {
        if (bounds.minX < minX) minX = bounds.minX
        if (bounds.minY < minY) minY = bounds.minY
        if (bounds.maxX > maxX) maxX = bounds.maxX
        if (bounds.maxY > maxY) maxY = bounds.maxY
      }
      const tightBounds = {
        x: Math.max(anchorBox.x, minX),
        y: Math.max(anchorBox.y, minY),
        w: Math.max(24, Math.min(anchorBox.maxX, maxX) - Math.max(anchorBox.x, minX)),
        h: Math.max(24, Math.min(anchorBox.maxY, maxY) - Math.max(anchorBox.y, minY)),
      }
      await animateLaserTo(
        editor,
        { x: tightBounds.x + tightBounds.w / 2, y: tightBounds.y + tightBounds.h / 2 },
        200,
        signal
      )
      signal?.throwIfAborted()
      selection = {
        shapeIds: candidates.map((c) => c.shape.id),
        bounds: tightBounds,
        imageDataUrl: '',
      }
    } else {
      await animateLaserTo(editor, { x: anchorBox.midX, y: anchorBox.midY }, 200, signal)
      signal?.throwIfAborted()
      selection = {
        shapeIds: [],
        bounds: { x: anchorBox.x, y: anchorBox.y, w: anchorBox.w, h: anchorBox.h },
        imageDataUrl: '',
      }
    }

    const createdId = await addSpatialAttachment(editor, selection, preset, () => !signal?.aborted)
    signal?.throwIfAborted()
    if (!createdId) {
      return 'Spatial 3D placement was canceled before the card could be added.'
    }
    const label = preset.title || '3D Spatial Model'
    const modeNote = preset.exploded
      ? ' (exploded)'
      : preset.interactionMode === 'SECTION'
        ? ' (section view)'
        : ''
    return `Placed interactive 3D spatial model "${label}"${modeNote} on the page.`
  }

  if (call.name === 'spawn_diagram') {
    const title = String(args.title || 'Technical Diagram').slice(0, 56)
    const prompt = String(args.prompt || title)
    const nearTarget = args.near_target ? String(args.near_target) : ''
    const dims = { w: 620, h: 440 }

    const { x, y } = await computeCardPosition(editor, ai, flashModel, snap, nearTarget, dims)
    await animateLaserTo(editor, { x: x + dims.w / 2, y: y + dims.h / 2 }, 200)

    const id = createShapeId()
    editor.createShape({
      id,
      type: 'widget',
      x,
      y,
      meta: { ai: true },
      props: {
        w: dims.w,
        h: dims.h,
        title,
        html: '',
        imageUrl: '',
        status: 'loading',
        errorText: '',
      },
    })

    // Generate crisp diagram image asynchronously (~3.7s with gemini-3.1-flash-lite-image!)
    generateDiagramImage(ai, imageModel, title, prompt)
      .then((imageUrl) => {
        editor.updateShape({
          id,
          type: 'widget',
          props: { imageUrl, status: 'ready', errorText: '' },
        })
      })
      .catch((err) => {
        editor.updateShape({
          id,
          type: 'widget',
          props: {
            status: 'error',
            errorText: err instanceof Error ? err.message : String(err),
          },
        })
      })

    return `Generating diagram "${title}".`
  }

  if (call.name === 'spawn_widget') {
    const title = String(args.title || 'Interactive Visual').slice(0, 56)
    const spec = String(args.spec || title)
    const nearTarget = args.near_target ? String(args.near_target) : ''
    const size = String(args.size || 'large')

    const dims =
      size === 'small'
        ? { w: 440, h: 330 }
        : size === 'medium'
          ? { w: 560, h: 420 }
          : { w: 680, h: 480 }

    const { x, y } = await computeCardPosition(editor, ai, flashModel, snap, nearTarget, dims)
    await animateLaserTo(editor, { x: x + dims.w / 2, y: y + dims.h / 2 }, 200)

    const id = createShapeId()
    widgetSpecCache.set(id, { title, spec, w: dims.w, h: dims.h, retried: false })

    editor.createShape({
      id,
      type: 'widget',
      x,
      y,
      meta: { ai: true },
      props: {
        w: dims.w,
        h: dims.h,
        title,
        html: '',
        imageUrl: '',
        status: 'loading',
        errorText: '',
      },
    })

    generateWidgetHtml(ai, flashModel, title, spec, dims.w, dims.h)
      .then((html) => {
        editor.updateShape({
          id,
          type: 'widget',
          props: { html, status: 'ready', errorText: '' },
        })
      })
      .catch((err) => {
        editor.updateShape({
          id,
          type: 'widget',
          props: {
            status: 'error',
            errorText: err instanceof Error ? err.message : String(err),
          },
        })
      })

    return `Spawning interactive graphic "${title}".`
  }

  return `Unknown tool ${call.name}`
}

export function loadDemoSketch(editor: Editor): void {
  const existing = [...editor.getCurrentPageShapeIds()]
  if (existing.length > 0) editor.deleteShapes(existing)

  const vb = editor.getViewportPageBounds()
  const cx = vb.x + Math.min(180, vb.w * 0.14)
  const cy = vb.y + 110

  const lines = [
    { text: 'Find the derivative:', y: 0, color: 'grey' as const },
    { text: 'f(x) = x³ - 3x² + 2x', y: 48, color: 'black' as const },
    { text: "f'(x) = 3x² - 3x + 2", y: 112, color: 'black' as const },
    { text: 'Critical points? Graph it?', y: 184, color: 'blue' as const },
  ]

  for (const item of lines) {
    editor.createShape({
      id: createShapeId(),
      type: 'text',
      x: cx,
      y: cy + item.y,
      props: {
        color: item.color,
        size: 'l',
        font: 'draw',
        autoSize: true,
        richText: toRichText(item.text),
      },
    })
  }
}
