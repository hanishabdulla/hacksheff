import { Type, type FunctionDeclaration } from '@google/genai'

export const CANVAS_TOOLS: FunctionDeclaration[] = [
  {
    name: 'spawn_widget',
    description:
      'PRIMARY VISUAL TOOL: Spawn a live, 60fps interactive HTML5 simulation, animated physics/engineering sandbox, manipulable math graph, or interactive CS visualizer directly onto the whiteboard with touch sliders, draggable elements, mode toggles, and real-time telemetry. ALWAYS prefer this whenever the user asks for a visual, simulation, explainer, graph, physics demo, algorithm, or interactive model (including engineering/aerospace like an F-35 stealth/VTOL simulator, circuits, waves, orbits, calculus, sorting, neural nets).',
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
            '2-4 sentence plain-English blueprint of the interactive simulation: what animates at 60fps, what the user can directly drag/tap on the canvas, what 2-3 sliders/toggles control it, and what live numeric metrics appear. NEVER write HTML or code here.',
        },
        near_target: {
          type: Type.STRING,
          description: 'Optional visual description of what to place the simulation next to.',
        },
        size: {
          type: Type.STRING,
          enum: ['small', 'medium', 'large'],
          description: 'Size of the simulation card. Default to "large" so controls and visuals look great on iPad.',
        },
      },
      required: ['title', 'spec'],
    },
  },
  {
    name: 'spawn_diagram',
    description:
      'Generate a static labeled technical illustration/cutaway image on the whiteboard (students can draw on top). Use ONLY if the user specifically asks for a static picture, photo, or cutaway diagram rather than an interactive simulation.',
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
            '1-2 sentence plain-English image prompt describing the clean labeled cutaway/diagram on a crisp white background. NEVER put code or HTML here.',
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
          description: 'Visual description of what to place the note next to (or "center" if board is empty).',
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
    description: 'Remove all previous AI annotations and visuals from the board, keeping the student ink untouched.',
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
- If they made a mistake on the board, circle it with \`highlight\` (tone="mistake") and ask ONE sharp guiding question.`
      : `You are a warm, brilliant visual whiteboard explainer sitting right next to a university student with an iPad and Apple Pencil.
- Explain clearly and concisely, spawning live interactive simulations directly onto the whiteboard so concepts click immediately.`

  return `${pedagogy}

STRICT RULES FOR EVERY TURN:
1. ALWAYS speak and respond in ENGLISH ONLY (unless the user explicitly asks for another language). Ignore faint background noise.
2. Keep spoken responses super crisp: MAX 2 short sentences per turn. Sound like a friendly, sharp human tutor, never a textbook.
3. INTERACTIVE SIMULATIONS FIRST:
   - Whenever the user asks to see, visualize, simulate, or learn about ANY concept, system, math function, physics phenomenon, algorithm, or machine (e.g. pendulum, sine wave, gravity orbits, sorting, neural network, circuit, F-35 stealth/VTOL, calculus derivative) -> call \`spawn_widget\` with size="large" and a crisp 2-4 sentence plain-English simulation spec (NEVER write HTML/code in the tool argument!).
   - Only call \`spawn_diagram\` if they explicitly ask for a static cutaway picture or labeled photo.
4. ALWAYS call \`highlight\`, \`draw_arrow\`, or \`add_note\` when pointing out or annotating something drawn on the board.
5. NEVER say pixel coordinates or tool names aloud.`
}
