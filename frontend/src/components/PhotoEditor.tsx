import { useState, useEffect, useRef, useCallback } from 'react'
import {
  X,
  RotateCcw,
  RotateCw,
  FlipHorizontal2,
  FlipVertical2,
  Sparkles,
  Save,
} from 'lucide-react'
import { Spinner } from './ui'
import { getAuthToken } from '../lib/api'

interface PhotoEditorProps {
  photoId: string
  photoUrl: string
  itemId: string
  onClose: () => void
  onDescribe: (text: string) => void
  onSaved: () => void
}

export default function PhotoEditor({
  photoId,
  photoUrl,
  itemId,
  onClose,
  onDescribe,
  onSaved,
}: PhotoEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  const [rotation, setRotation] = useState(0)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)
  const [imageLoaded, setImageLoaded] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [describeLoading, setDescribeLoading] = useState(false)
  const [describeFlash, setDescribeFlash] = useState(false)
  const [describeError, setDescribeError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const isDirty = rotation !== 0 || flipH || flipV

  // ── Draw the transformed image onto the canvas ────────────────────────
  const drawCanvas = useCallback(() => {
    const img = imgRef.current
    const canvas = canvasRef.current
    if (!img || !canvas || !img.complete || img.naturalWidth === 0) return

    const isSideways = rotation === 90 || rotation === 270
    const w = img.naturalWidth
    const h = img.naturalHeight

    canvas.width = isSideways ? h : w
    canvas.height = isSideways ? w : h

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()

    // Move to center, apply transforms, draw centered
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1)
    ctx.drawImage(img, -w / 2, -h / 2, w, h)

    ctx.restore()
  }, [rotation, flipH, flipV])

  // ── Load the image once ───────────────────────────────────────────────
  useEffect(() => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      imgRef.current = img
      setImageLoaded(true)
      setImageError(false)
    }
    img.onerror = () => {
      setImageError(true)
      setImageLoaded(false)
    }
    img.src = photoUrl
  }, [photoUrl])

  // ── Redraw whenever transform or image changes ────────────────────────
  useEffect(() => {
    if (imageLoaded) drawCanvas()
  }, [imageLoaded, drawCanvas])

  // ── Keyboard: Escape to close ─────────────────────────────────────────
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !describeLoading) onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, saving, describeLoading])

  // ── Transform handlers ────────────────────────────────────────────────
  const rotateLeft = () => setRotation((r) => (r + 270) % 360)
  const rotateRight = () => setRotation((r) => (r + 90) % 360)
  const toggleFlipH = () => setFlipH((v) => !v)
  const toggleFlipV = () => setFlipV((v) => !v)

  // ── Describe (AI) ─────────────────────────────────────────────────────
  const handleDescribe = async () => {
    setDescribeLoading(true)
    setDescribeError(null)
    try {
      const token = getAuthToken()
      const resp = await fetch(`/api/photos/${photoId}/describe`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!resp.ok) {
        const body = await resp.json().catch(() => null)
        throw new Error(body?.detail || `Describe failed: ${resp.status}`)
      }
      const data = await resp.json()
      onDescribe(data.description)
      setDescribeFlash(true)
      setTimeout(() => setDescribeFlash(false), 2500)
    } catch (err) {
      console.error('Describe error:', err)
      setDescribeError(err instanceof Error ? err.message : 'Describe failed')
    } finally {
      setDescribeLoading(false)
    }
  }

  // ── Save (upload transformed canvas) ──────────────────────────────────
  const handleSave = () => {
    const canvas = canvasRef.current
    if (!canvas || !isDirty || saving) return

    setSaving(true)
    setSaveError(null)

    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          setSaving(false)
          setSaveError('Failed to generate image')
          return
        }
        try {
          const formData = new FormData()
          formData.append('file', blob, 'photo.jpg')
          const token = getAuthToken()
          const resp = await fetch(`/api/photos/${photoId}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}` },
            body: formData,
          })
          if (!resp.ok) throw new Error(`Save failed: ${resp.status}`)
          onSaved()
          onClose()
        } catch (err) {
          console.error('Save error:', err)
          setSaveError('Failed to save photo')
          setSaving(false)
        }
      },
      'image/jpeg',
      0.92,
    )
  }

  const toolbarBtn =
    'flex items-center justify-center gap-2 rounded-lg border border-ink-700 bg-ink-850 px-3 py-2 text-sm font-medium text-ink-200 hover:bg-ink-800 hover:text-ink-50 hover:border-ink-600 transition-colors'

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        className="mt-16 mb-8 w-full max-w-2xl rounded-2xl border border-ink-700 bg-ink-900 shadow-2xl animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-ink-800 px-5 py-4">
          <h2 className="text-lg font-display text-ink-50">Edit Photo</h2>
          <button
            onClick={onClose}
            disabled={saving || describeLoading}
            className="flex size-8 items-center justify-center rounded-lg text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Close photo editor"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Canvas preview */}
        <div className="px-5 pt-5">
          <div className="flex items-center justify-center rounded-lg bg-ink-950 p-4 min-h-[200px]">
            {imageError ? (
              <div className="flex flex-col items-center gap-2 py-12 text-ink-500">
                <span className="text-sm">Failed to load image</span>
              </div>
            ) : !imageLoaded ? (
              <div className="flex items-center gap-2 py-12 text-ink-400">
                <Spinner className="size-5" />
                <span className="text-sm">Loading…</span>
              </div>
            ) : (
              <canvas
                ref={canvasRef}
                className="max-h-[60vh] w-auto max-w-full object-contain rounded"
              />
            )}
          </div>
        </div>

        {/* Toolbar */}
        <div className="px-5 py-4">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              onClick={rotateLeft}
              disabled={!imageLoaded}
              className={`${toolbarBtn} disabled:opacity-50 disabled:cursor-not-allowed`}
              aria-label="Rotate left"
              title="Rotate left"
            >
              <RotateCcw className="size-4" />
              <span className="hidden sm:inline">Rotate Left</span>
            </button>
            <button
              onClick={rotateRight}
              disabled={!imageLoaded}
              className={`${toolbarBtn} disabled:opacity-50 disabled:cursor-not-allowed`}
              aria-label="Rotate right"
              title="Rotate right"
            >
              <RotateCw className="size-4" />
              <span className="hidden sm:inline">Rotate Right</span>
            </button>
            <button
              onClick={toggleFlipH}
              disabled={!imageLoaded}
              className={`${toolbarBtn} ${flipH ? 'border-teal-500 text-teal-400' : ''} disabled:opacity-50 disabled:cursor-not-allowed`}
              aria-label="Flip horizontal"
              title="Flip horizontal"
            >
              <FlipHorizontal2 className="size-4" />
              <span className="hidden sm:inline">Flip H</span>
            </button>
            <button
              onClick={toggleFlipV}
              disabled={!imageLoaded}
              className={`${toolbarBtn} ${flipV ? 'border-teal-500 text-teal-400' : ''} disabled:opacity-50 disabled:cursor-not-allowed`}
              aria-label="Flip vertical"
              title="Flip vertical"
            >
              <FlipVertical2 className="size-4" />
              <span className="hidden sm:inline">Flip V</span>
            </button>
          </div>

          {/* Dirty indicator */}
          {isDirty && (
            <p className="mt-2 text-center text-xs text-ink-500">
              Unsaved changes — Save to apply
            </p>
          )}
        </div>

        {/* Error message */}
        {saveError && (
          <p className="px-5 pb-2 text-center text-sm text-rose-400">{saveError}</p>
        )}

        {/* Describe error */}
        {describeError && (
          <p className="px-5 pb-2 text-center text-sm text-rose-400">{describeError}</p>
        )}

        {/* Describe flash */}
        {describeFlash && (
          <p className="px-5 pb-2 text-center text-sm text-teal-400">
            ✓ Added to description
          </p>
        )}

        {/* Bottom action row */}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-ink-800 px-5 py-4">
          <button
            onClick={handleDescribe}
            disabled={!imageLoaded || describeLoading}
            className="inline-flex items-center gap-2 rounded-lg border border-teal-500 px-4 py-2 text-sm font-medium text-teal-400 hover:bg-teal-500/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {describeLoading ? (
              <Spinner className="size-4" />
            ) : (
              <Sparkles className="size-4" />
            )}
            Describe Item
          </button>
          <button
            onClick={onClose}
            disabled={saving}
            className="rounded-lg px-4 py-2 text-sm font-medium text-ink-300 hover:bg-ink-850 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!isDirty || saving}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-sm font-semibold text-ink-950 hover:bg-teal-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? (
              <Spinner className="size-4" />
            ) : (
              <Save className="size-4" />
            )}
            Save Changes
          </button>
        </div>
      </div>
    </div>
  )
}
