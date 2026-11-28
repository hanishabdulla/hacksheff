/** Keep the transport grammar small: nested array limits exceed Flash serving states.
 * Local validation enforces all tuple lengths, counts, ranges and physical constraints. */
const string = { type: 'string' }
const number = { type: 'number' }
const boolean = { type: 'boolean' }
const vector = { type: 'array', items: number }
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: 'object', properties, required, additionalProperties: false })
const identified = { id: string, position: vector, label: string }
const link = { id: string, from: string, to: string }
export const scientificSceneSchema = object({
  version: { type: 'integer', enum: [2] },
  family: { type: 'string', enum: ['pendulum', 'gears', 'spring'] },
  id: string,
  title: string,
  gravity: number,
  objects: {
    type: 'array',
    items: {
      anyOf: [
        object(
          {
            ...identified,
            kind: { type: 'string', enum: ['anchor'] },
            color: string,
          },
          ['id', 'kind', 'position'],
        ),
        object(
          {
            ...identified,
            kind: { type: 'string', enum: ['bob'] },
            mass: number,
            radius: number,
            color: string,
          },
          ['id', 'kind', 'position', 'mass', 'radius', 'color'],
        ),
        object(
          {
            ...identified,
            kind: { type: 'string', enum: ['gear'] },
            radius: number,
            teeth: { type: 'integer' },
            thickness: number,
            color: string,
            driver: boolean,
            rpm: number,
            driveEnabled: boolean,
          },
          [
            'id',
            'kind',
            'position',
            'radius',
            'teeth',
            'thickness',
            'color',
            'driver',
            'rpm',
          ],
        ),
        object(
          {
            ...identified,
            kind: { type: 'string', enum: ['block'] },
            mass: number,
            size: vector,
            color: string,
          },
          ['id', 'kind', 'position', 'mass', 'size', 'color'],
        ),
      ],
    },
  },
  connections: {
    type: 'array',
    items: {
      anyOf: [
        object({
          ...link,
          kind: { type: 'string', enum: ['rod', 'rope'] },
          length: number,
        }),
        object({ ...link, kind: { type: 'string', enum: ['mesh'] } }),
        object({
          ...link,
          kind: { type: 'string', enum: ['spring'] },
          stiffness: number,
          damping: number,
          restLength: number,
        }),
      ],
    },
  },
  parameters: {
    type: 'array',
    items: object(
      {
        id: string,
        label: string,
        description: string,
        targetId: string,
        property: string,
        control: {
          type: 'string',
          enum: ['slider', 'number', 'toggle', 'select'],
        },
        unit: string,
        value: { anyOf: [number, boolean, string] },
        min: number,
        max: number,
        step: number,
        options: {
          type: 'array',
          items: object({ label: string, value: string }),
        },
      },
      ['id', 'label', 'property', 'control', 'value'],
    ),
  },
  measurements: {
    type: 'array',
    items: object(
      {
        id: string,
        label: string,
        property: string,
        targetId: string,
        unit: string,
      },
      ['id', 'label', 'property', 'unit'],
    ),
  },
  annotations: {
    type: 'array',
    items: {
      ...object(
        {
          id: string,
          targetId: string,
          position: vector,
          title: string,
          text: string,
          offset: vector,
          priority: number,
          measurementId: string,
        },
        ['id', 'title', 'text', 'offset', 'priority'],
      ),
      anyOf: [{ required: ['targetId'] }, { required: ['position'] }],
    },
  },
  assumptions: { type: 'array', items: string },
})
