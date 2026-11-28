import { createPendulumScene } from '../worlds/examples'
import type { ScientificScene } from './contracts'
import { normalizeScene, validateScientificScene } from './validation'
/** Explicit local references for tests and offline demonstrations; never recognition fallbacks. */
export function createPendulumReference(double = false): ScientificScene {
  return normalizeScene(createPendulumScene(double))
}
export function createGearScene(count: 2 | 3 = 2): ScientificScene {
  const objects: ScientificScene['objects'] = [
    {
      id: 'driver',
      kind: 'gear',
      position: [-1.5, 0, 0],
      radius: 0.5,
      teeth: 20,
      thickness: 0.16,
      color: '#a6adb8',
      driver: true,
      rpm: 30,
    },
    {
      id: 'driven',
      kind: 'gear',
      position: [0, 0, 0],
      radius: 1,
      teeth: 40,
      thickness: 0.16,
      color: '#7e8795',
      driver: false,
      rpm: 0,
    },
  ]
  const connections: ScientificScene['connections'] = [
    { id: 'mesh-1', kind: 'mesh', from: 'driver', to: 'driven' },
  ]
  if (count === 3) {
    objects.push({
      id: 'idler-output',
      kind: 'gear',
      position: [1.5, 0, 0],
      radius: 0.5,
      teeth: 20,
      thickness: 0.16,
      color: '#a6adb8',
      driver: false,
      rpm: 0,
    })
    connections.push({ id: 'mesh-2', kind: 'mesh', from: 'driven', to: 'idler-output' })
  }
  return validateScientificScene({
    version: 2,
    family: 'gears',
    id: 'gear-reference',
    title: 'Reference spur gears · not AI recognition',
    gravity: 9.81,
    objects,
    connections,
    parameters: [
      {
        id: 'input-rpm',
        label: 'Input speed',
        targetId: 'driver',
        property: 'rpm',
        control: 'slider',
        unit: 'rpm',
        value: 30,
        min: -120,
        max: 120,
        step: 1,
      },
      {
        id: 'drive-enabled',
        label: 'Drive enabled',
        targetId: 'driver',
        property: 'driveEnabled',
        control: 'toggle',
        value: true,
      },
      {
        id: 'driver-teeth',
        label: 'Driver teeth',
        targetId: 'driver',
        property: 'teeth',
        control: 'number',
        unit: 'teeth',
        value: 20,
        min: 6,
        max: 120,
        step: 1,
      },
    ],
    measurements: [
      {
        id: 'driver-speed',
        label: 'Input speed',
        targetId: 'driver',
        property: 'rpm',
        unit: 'rpm',
      },
      {
        id: 'output-speed',
        label: 'Driven speed',
        targetId: 'driven',
        property: 'rpm',
        unit: 'rpm',
      },
      {
        id: 'ratio',
        label: 'Signed reduction ratio',
        targetId: 'driven',
        property: 'ratio',
        unit: '',
      },
    ],
    annotations: [
      {
        id: 'input',
        targetId: 'driver',
        title: 'Driver',
        text: 'The input gear sets the speed of this ideal train.',
        offset: [-0.5, 0.7, 0],
        priority: 4,
        measurementId: 'driver-speed',
      },
      {
        id: 'output',
        targetId: 'driven',
        title: 'Twice the teeth, half the speed',
        text: 'Meshing external gears rotate in opposite directions.',
        offset: [1, 1, 0],
        priority: 4,
        measurementId: 'output-speed',
      },
      {
        id: 'ratio-note',
        targetId: 'mesh-1',
        title: 'Tooth-count ratio',
        text: 'Equal pitch-line speed fixes the rotational speed ratio.',
        offset: [0, -1, 0],
        priority: 3,
        measurementId: 'ratio',
      },
    ],
    assumptions: [
      'Coplanar, externally meshing spur gears with a shared tooth module.',
      'Ideal no-slip prescribed-speed kinematics; no contact forces, elasticity or inertia model.',
    ],
  })
}
export function createSpringScene(): ScientificScene {
  return validateScientificScene({
    version: 2,
    family: 'spring',
    id: 'spring-reference',
    title: 'Reference spring–mass · not AI recognition',
    gravity: 9.81,
    objects: [
      { id: 'support', kind: 'anchor', position: [0, 1.5, 0] },
      {
        id: 'mass',
        kind: 'block',
        position: [0, -0.3, 0],
        mass: 1,
        size: [0.42, 0.35, 0.32],
        color: '#b2bbc9',
      },
    ],
    connections: [
      {
        id: 'spring',
        kind: 'spring',
        from: 'support',
        to: 'mass',
        stiffness: 20,
        damping: 0.2,
        restLength: 1,
      },
    ],
    parameters: [
      {
        id: 'stiffness',
        label: 'Spring stiffness',
        targetId: 'spring',
        property: 'stiffness',
        control: 'slider',
        unit: 'N/m',
        value: 20,
        min: 5,
        max: 100,
        step: 1,
      },
      {
        id: 'damping',
        label: 'Damping',
        targetId: 'spring',
        property: 'damping',
        control: 'slider',
        unit: 'N·s/m',
        value: 0.2,
        min: 0,
        max: 5,
        step: 0.1,
      },
      {
        id: 'mass',
        label: 'Mass',
        targetId: 'mass',
        property: 'mass',
        control: 'number',
        unit: 'kg',
        value: 1,
        min: 0.1,
        max: 10,
        step: 0.1,
      },
    ],
    measurements: [
      {
        id: 'displacement',
        label: 'From equilibrium',
        targetId: 'mass',
        property: 'displacement',
        unit: 'm',
      },
      { id: 'energy', label: 'Oscillation energy', property: 'totalEnergy', unit: 'J' },
      { id: 'period', label: 'Undamped natural period', property: 'period', unit: 's' },
    ],
    annotations: [
      {
        id: 'hooke',
        targetId: 'spring',
        title: 'Hooke’s law',
        text: 'Restoring force is proportional to spring extension.',
        offset: [0.8, 0.3, 0],
        priority: 4,
      },
      {
        id: 'mass-note',
        targetId: 'mass',
        title: 'Oscillating mass',
        text: 'A heavier mass responds more slowly to the same spring.',
        offset: [-0.8, 0, 0],
        priority: 3,
        measurementId: 'displacement',
      },
      {
        id: 'losses',
        targetId: 'spring',
        title: 'Damping',
        text: 'Viscous damping dissipates mechanical energy.',
        offset: [0.9, -0.6, 0],
        priority: 2,
        measurementId: 'energy',
      },
    ],
    assumptions: [
      'Vertical linear spring with Hooke-law stiffness and linear viscous damping.',
      'Gravity shifts static equilibrium. Energy is reported relative to equilibrium; there are no collisions.',
    ],
  })
}
