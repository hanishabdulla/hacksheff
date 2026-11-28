import { useState } from 'react'
import { AssetRecordType, createShapeId, type Editor } from 'tldraw'
import { Box, FileImage, Layers, X } from 'lucide-react'
import { addAttachment, attachmentsOnPage, type ModelAssetRequest } from './attachments'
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
  return { name: file.name, mimeType: file.type, dataUrl, width: image.width, height: image.height }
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
  const attachments = attachmentsOnPage(editor)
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
      const request: ModelAssetRequest = {
        version: 1,
        destination: existing ? (destination as ModelAssetRequest['destination']) : 'new',
        assets: [{ name: image.name, mimeType: image.mimeType, dataUrl: image.dataUrl }],
        status: 'pending_integration',
      }
      const id = existing
        ? attachments.find((a) => a.id === destination)?.id
        : await addAttachment(editor, null, null, image.dataUrl)
      if (!id) throw new Error('Select a destination model.')
      const target = editor.getShape(id)
      const previous = target?.type === 'attachment' ? JSON.parse(target.props.assets) : []
      editor.run(
        () =>
          editor.updateShape({
            id,
            type: 'attachment',
            props: { assets: JSON.stringify([...previous, request]), status: 'pending' },
          }),
        { ignoreShapeLock: true }
      )
      onMessage(
        existing
          ? 'Image saved with this attachment. Component merging is awaiting the Pearce integration.'
          : 'Source image saved as an inspection attachment. Image-to-3D generation is awaiting the Pearce integration.'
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
            Create model attachment<small>Save the source for Pearce · generation pending</small>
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
          Images stay on this device. Model generation and merging are not connected yet.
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
