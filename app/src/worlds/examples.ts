import type { WorldScene } from './contracts'

export function createPendulumScene(double = false): WorldScene {
  const length = 1.2
  const angle = Math.PI / 4
  const x = length * Math.sin(angle)
  const y = 1.5 - length * Math.cos(angle)
  const scene: WorldScene = {
    version: 1,
    id: 'pendulum',
    title: double ? 'Double pendulum' : 'Simple pendulum',
    gravity: 9.81,
    objects: [
      { id: 'anchor', kind: 'anchor', position: [0, 1.5, 0] },
      { id: 'bob-1', kind: 'bob', position: [x, y, 0], mass: 1, radius: 0.12, color: '#3977b9' },
    ],
    connections: [{ id: 'rod-1', kind: 'rod', from: 'anchor', to: 'bob-1', length }],
    assumptions: [
      'Motion is confined to a vertical plane with a fixed pivot.',
      'Bobs are point masses. Links are massless and fixed in length. Air drag and joint friction are neglected.',
    ],
  }
  if (double) {
    const secondAngle = -Math.PI / 6
    scene.objects.push({
      id: 'bob-2', kind: 'bob', position: [x + Math.sin(secondAngle), y - Math.cos(secondAngle), 0],
      mass: 1, radius: 0.12, color: '#ce6a43',
    })
    scene.connections.push({ id: 'rod-2', kind: 'rod', from: 'bob-1', to: 'bob-2', length: 1 })
  }
  return scene
}
