import { Behavior, Type, type FunctionDeclaration } from '@google/genai'

export const CANVAS_TOOLS: FunctionDeclaration[] = [
  {
    name: 'spawn_widget',
    description:
      'Create a safe declarative educational visual beside the selected notebook content: polynomial graphs/tangents, sine waves, exact binomial probability, polygon transforms, bubble-sort steps, or ideal RC charging. Trusted local code supplies interactions; do not request arbitrary HTML, JavaScript, URLs or unsupported physics. Scientific pendulum/gears/spring simulations use the dedicated validated scene pipeline. Ask for clarification when no supported visual matches.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short title for the interactive simulation header (2-5 words).',
        },
        spec: {
          type: Type.STRING,
          description:
            'Plain-English description of a supported visual including the exact source equation, values and relevant controls. No HTML, code, executable expressions or external resources.',
        },
        near_target: {
          type: Type.STRING,
          description: 'Optional visual description of what to place the simulation next to.',
        },
        size: {
          type: Type.STRING,
          enum: ['small', 'medium', 'large'],
          description:
            'Size of the simulation card. Default to "large" so controls and visuals look great on iPad.',
        },
      },
      required: ['title', 'spec'],
    },
  },
  {
    name: 'spawn_spatial_widget',
    description:
      'Spawn an interactive local 3D CAD / spatial inspection workspace (Pearce) beside the student notes. Use whenever the student asks to inspect a 3D mechanical assembly, explode parts, slice a cross-section, measure dimensions, or convert their 2D sketch/diagram into a 3D solid (extrude, revolve, or relief). Works 100% locally with zero-camera hand tracking.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short title for the 3D spatial attachment (2-5 words).',
        },
        source: {
          type: Type.STRING,
          enum: ['catalog', 'diagram'],
          description:
            'Use "catalog" to load one of the bundled local STEP/IGES/GLB CAD assemblies, or "diagram" to convert the student sketch on the board into a 3D solid.',
        },
        catalog_id: {
          type: Type.STRING,
          enum: [
            'gearbox-assy',
            'mechanical-assembly-step',
            '2cylinder-engine',
            'ball-bearing-iges',
            'link-rods-step',
          ],
          description: 'Bundled local CAD assembly ID when source is "catalog".',
        },
        interaction_mode: {
          type: Type.STRING,
          enum: ['VIEW', 'SECTION', 'INSPECT'],
          description:
            'Initial Pearce inspection mode: VIEW (orbit), SECTION (live cutaway plane), or INSPECT (isolate & pull parts).',
        },
        render_mode: {
          type: Type.STRING,
          enum: ['paper', 'machined', 'blueprint', 'xray'],
          description: 'Initial Pearce visual style. Default "paper" matches Chalk.',
        },
        exploded: {
          type: Type.BOOLEAN,
          description:
            'Set true to open the assembly already exploded so internal parts are visible.',
        },
        convert_mode: {
          type: Type.STRING,
          enum: ['extrude', 'revolve', 'relief'],
          description: '2D-to-3D conversion mode when source is "diagram".',
        },
        near_target: {
          type: Type.STRING,
          description: 'Optional visual description of what to place the 3D card next to.',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'spawn_diagram',
    description:
      'Generate a static labelled technical illustration from safe line, arrow, circle, rectangle and text primitives. Use when the student asks for an illustration rather than interactive controls. No arbitrary SVG markup, photo claim, executable code or external image URLs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short title for the diagram header (2-5 words).',
        },
        prompt: {
          type: Type.STRING,
          description:
            'Plain-English description of the clean labelled technical diagram and source quantities to preserve. No code, HTML, raw SVG or URLs.',
        },
        near_target: {
          type: Type.STRING,
          description: 'Optional visual description of what to place the diagram next to.',
        },
      },
      required: ['title', 'prompt'],
    },
  },
  {
    name: 'highlight',
    description:
      'Circle, box, or underline a specific part of the student drawing on the whiteboard. ALWAYS use when pointing out something on the board.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target: {
          type: Type.STRING,
          description:
            'Precise visual description of the exact part of the board to mark (e.g. "the -3x term on the second line", "the root node labeled 10").',
        },
        style: {
          type: Type.STRING,
          enum: ['circle', 'box', 'underline'],
          description: 'Visual style of the mark.',
        },
        tone: {
          type: Type.STRING,
          enum: ['mistake', 'focus', 'correct'],
          description: 'Color tone: mistake=red, focus=violet, correct=green.',
        },
      },
      required: ['target', 'style'],
    },
  },
  {
    name: 'draw_arrow',
    description:
      'Draw a hand-drawn arrow connecting one part of the board to another, with an optional short label.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        from_target: {
          type: Type.STRING,
          description: 'Visual description of where the arrow starts.',
        },
        to_target: {
          type: Type.STRING,
          description: 'Visual description of where the arrow points.',
        },
        label: {
          type: Type.STRING,
          description: 'Optional short label on the arrow (max 4 words).',
        },
      },
      required: ['from_target', 'to_target'],
    },
  },
  {
    name: 'add_note',
    description:
      'Place a short handwritten note (<= 8 words) directly beside a target on the board.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        near_target: {
          type: Type.STRING,
          description:
            'Visual description of what to place the note next to (or "center" if board is empty).',
        },
        text: {
          type: Type.STRING,
          description: 'Short handwritten annotation, max 8 words.',
        },
      },
      required: ['near_target', 'text'],
    },
  },
  {
    name: 'clear_my_marks',
    description:
      'Remove AI annotation marks from the current notebook page only; preserve student ink, educational widgets, models and other pages.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
]

export function buildSystemPrompt(mode: 'tutor' | 'explain'): string {
  const pedagogy =
    mode === 'tutor'
      ? `You are a warm, brilliant Socratic whiteboard tutor sitting right next to a university student with an iPad and Apple Pencil.
- Guide them to discover the answer instead of dumping full solutions.
- If they made a mistake on the board, circle it with \`highlight\` (tone="focus") and ask ONE sharp guiding question. Do not reveal a corrected expression or final answer in speech, notes or arrow labels.`
      : `You are a warm, brilliant visual whiteboard explainer sitting right next to a university student with an iPad and Apple Pencil.
- Explain clearly and concisely, spawning live interactive simulations directly onto the whiteboard so concepts click immediately.`

  return `${pedagogy}

STRICT RULES FOR EVERY TURN:
1. ALWAYS speak and respond in ENGLISH ONLY (unless the user explicitly asks for another language). Ignore faint background noise.
2. Keep spoken responses super crisp: MAX 2 short sentences per turn. Sound like a friendly, sharp human tutor, never a textbook.
3. INTERACTIVE SIMULATIONS & 3D SPATIAL WIDGETS FIRST:
   - Whenever the user asks to inspect a 3D CAD assembly, exploded view, cross-section, gearbox, engine, bearing, linkage, or turn their 2D sketch into a 3D solid -> call \`spawn_spatial_widget\` with the right \`catalog_id\` or \`source="diagram"\`, \`interaction_mode\`, and \`exploded\` state.
   - For supported polynomial/tangent, sine-wave, binomial, polygon transform, bubble-sort and ideal RC visuals, call \`spawn_widget\` with the source values. Never substitute a demonstration for an unsupported mechanism or imply general circuit/rigid-body physics. Generated visuals use a validated descriptor and trusted local runtime, not generated executable code.
   - For a static technical illustration, call \`spawn_diagram\`; it builds safe labelled drawing primitives, not a photo or transferred CAD model.
4. ALWAYS call \`highlight\`, \`draw_arrow\`, or \`add_note\` when pointing out or annotating something drawn on the board.
5. NEVER say pixel coordinates or tool names aloud.`
}

/** Page tutoring tools never expose student-content mutation or model-selected annotation colours. */
export const NOTEBOOK_LIVE_TOOLS: FunctionDeclaration[] = [{
  name: 'annotate_page',
  behavior: Behavior.NON_BLOCKING,
  description: 'Teach visually with varied marks: highlight key terms, write short handwritten notes/equations, and draw small explanatory sketches in nearby whitespace. Circles alone are usually insufficient. Progressively draw 1–6 useful marks grounded in existing student page content. Batch related marks together. Each mark needs spokenCue: the exact short phrase you will say while explaining this target. The tool grounds and queues marks, then returns so you can speak; drawing waits for each phrase in audio playback. Targets are exact visual descriptions, resolved against the whole page image. Notes go in whitespace. No student content can be changed. Colours are controlled exclusively by the active conversation.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      marks: { type: Type.ARRAY, items: {
        type: Type.OBJECT,
        properties: {
          kind: { type: Type.STRING, enum: ['highlight', 'note', 'sketch', 'arrow', 'underline', 'circle', 'box', 'freehand'] },
          target: { type: Type.STRING, description: 'Exact existing student content and its location, without ambiguity.' },
          spokenCue: { type: Type.STRING, description: 'Short phrase you will say verbatim in the sentence explaining this target. Required for timing the pen with speech.' },
          quote: { type: Type.STRING, description: 'For typed/handwritten-font text: exact verbatim expression or words on the page, preserving spacing.' },
          targetId: { type: Type.STRING, description: 'The existing student text shape ID from page context, when known.' },
          toTarget: { type: Type.STRING, description: 'Exact destination content, required for arrows.' },
          text: { type: Type.STRING, description: 'Short handwritten note or equation, max 180 characters. Prefer readable words and standard mathematical symbols.' },
          strokes: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } } }, description: 'For sketch: 1–12 pen strokes, each 2–64 [x,y] pairs in 0..1000 coordinates inside a blank 220x140 area beside the grounded target. Draw a meaningful small teaching diagram such as a force arrow, curve or simple mechanism; no decorative scribbles.' },
          points: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } }, description: 'For freehand: 2–100 [x,y] pairs, each 0..1000 in a blank 220x140 sketch area beside the target. Never draw over student content or use viewport coordinates.' },
        }, required: ['kind', 'target', 'spokenCue'],
      } },
    }, required: ['marks'],
  },
}, {
  name: 'point_to',
  behavior: Behavior.NON_BLOCKING,
  description: 'Guide the glowing tutor cursor to an exact existing page target while explaining it, without adding ink. Prepare before saying spokenCue. Use between teaching marks to follow the relevant concepts.',
  parameters: { type: Type.OBJECT, properties: {
    target: { type: Type.STRING, description: 'Exact existing content and its location.' },
    spokenCue: { type: Type.STRING, description: 'Short phrase you will say verbatim when explaining this target.' },
    quote: { type: Type.STRING, description: 'Exact verbatim notebook text when available.' },
    targetId: { type: Type.STRING, description: 'Existing student text shape ID from page context, when known.' },
  }, required: ['target', 'spokenCue'] },
}]
