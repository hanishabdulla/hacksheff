import { useState } from 'react'
import { AssetRecordType, createShapeId, type Editor } from 'tldraw'
import { Box, FileImage, Layers, X } from 'lucide-react'
import { addAttachment, attachmentsOnPage,
  isCadAttachment,
  appendCadAssetRequest,
  type ModelAssetRequest,
} from './attachments'

export interface UploadedImage {
  name: string
  mimeType: string
  dataUrl: string
  width: number
  height: number
}

export async function readImage(file: File): Promise<UploadedImage> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP image.')
  if (file.size > 8 * 1024 * 1024) throw new Error('Please choose an image smaller than 8 MB.')
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read this image.'))
    reader.readAsDataURL(file)
  })
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  if (image.width * image.height > 40_000_000)
    throw new Error('This image is too large. Resize it to fewer than 40 megapixels.')
  return { name: file.name, mimeType: file.type, dataUrl, width: image.width, height: image.height,
  }
}

export function Upload({
  editor,
  image,
  onClose,
  onMessage,
}: {
  editor: Editor
  image: UploadedImage
  onClose: () => void
  onMessage: (text: string) => void
}) {
  const [destination, setDestination] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const attachments = attachmentsOnPage(editor).filter(isCadAttachment)

  const insert = () => {
    const id = AssetRecordType.createId(),
      w = Math.min(420, image.width),
      h = (w * image.height) / image.width
    const center = editor.getViewportPageBounds().center
    editor.createAssets([
      {
        id,
        typeName: 'asset',
        type: 'image',
        props: {
          name: image.name,
          src: image.dataUrl,
          w: image.width,
          h: image.height,
          mimeType: image.mimeType,
          isAnimated: false,
        },
        meta: {},
      },
    ])
    editor.createShape({
      id: createShapeId(),
      type: 'image',
      x: Math.max(56, Math.min(center.x - w / 2, 900 - w)),
      y: Math.max(160, Math.min(center.y - h / 2, 1250 - h)),
      props: { assetId: id, w, h },
    })
    onClose()
  }

  const model = async (existing = false) => {
    setBusy(true)
    setError('')
    try {
      const cleanName = image.name.replace(/\.[^.]+$/, '') || 'Diagram 3D'
      if (existing && !attachments.some((a) => a.id === destination))
        throw new Error('Select a CAD inspection attachment.')
      let preview3d = image.dataUrl
      let synthNote = ''

      // Convert 2D CAD diagram to a real 3D solid locally & render a transparent 3D preview
      try {
        const { synthesizeDiagramFromDataUrl, renderObjectToTransparentPng } = await import(
          '../pearce/load'
        )
        const { disposeObjectTree } = await import('../simulation/offscreen-renderer')
        const synth = await synthesizeDiagramFromDataUrl(image.dataUrl, cleanName)
        try {
          preview3d = renderObjectToTransparentPng(synth.group)
        } finally {
          disposeObjectTree(synth.group)
        }
        synthNote =
          synth.recommendedMode === 'revolve'
            ? 'Revolved 360° in 3D'
            : `Extruded 3D solid (${synth.holes} holes)`
      } catch (cause) {
        throw new Error(
          cause instanceof Error
            ? cause.message
            : 'This image could not be converted into a 3D component.'
        )
      }

      const request: ModelAssetRequest = {
        version: 1,
        kind: 'diagram2d',
        destination: existing ? (destination as ModelAssetRequest['destination']) : 'new',
        assets: [{ name: cleanName, mimeType: image.mimeType, dataUrl: image.dataUrl }],
        status: 'ready',
      }

      const id = existing
        ? attachments.find((a) => a.id === destination)?.id
        : await addAttachment(editor, null, null, preview3d)
      if (!id) throw new Error('Select a destination model.')

      await appendCadAssetRequest(editor, id, request)
      if (!existing)
        editor.run(
          () =>
            editor.updateShape({
              id,
              type: 'attachment',
              props: { title: cleanName },
            }),
          { ignoreShapeLock: true }
        )
      onMessage(
        existing
          ? `Added "${cleanName}" as a 3D piece — open the model in Pearce to position it with your hands.`
          : synthNote
            ? `${synthNote} on this device. Tap the attachment to inspect in 3D.`
            : 'Saved as a 3D inspection model. Open it in Pearce to adjust extrusion and inspect.'
      )
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not insert image.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dialog-backdrop">
      <section
        className="notebook-dialog upload-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Insert image"
      >
        <header>
          <h2>Bring an image into your notes</h2>
          <button aria-label="Close image upload" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <img className="upload-preview" src={image.dataUrl} alt={image.name} />
        <button className="upload-choice" onClick={insert}>
          <FileImage size={21} />
          <span>
            Insert image<small>Editable, movable notebook image</small>
          </span>
        </button>
        <button className="upload-choice" disabled={busy} onClick={() => void model()}>
          <Box size={21} />
          <span>
            Create model attachment
            <small>Convert 2D diagram into a local 3D piece for Pearce</small>
          </span>
        </button>
        <div className="upload-existing">
          <Layers size={20} />
          <select
            aria-label="Destination attachment"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
          >
            <option value="">Choose an existing model</option>
            {attachments.map((a) => (
              <option key={a.id} value={a.id}>
                {a.props.title}
              </option>
            ))}
          </select>
          <button disabled={!destination || busy} onClick={() => void model(true)}>
            Add image
          </button>
        </div>
        <p className="field-note">
          Everything runs locally on this device. 2D CAD diagrams convert directly into 3D
          solids and merge into existing assemblies inside Pearce.
        </p>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </section>
    </div>
  )
}
