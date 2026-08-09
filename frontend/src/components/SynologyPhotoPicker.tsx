import { useState, useEffect, useCallback, useRef } from 'react'
import {
  X,
  CheckSquare,
  Square,
  Images,
  RefreshCw,
  Download,
  AlertCircle,
} from 'lucide-react'
import { getAuthToken } from '../lib/api'
import { Spinner } from './ui'

/* ── types ──────────────────────────────────────────────────────── */

interface SynologyPhotoPickerProps {
  itemId: string
  onClose: () => void
  onImported: () => void // called after successful import (triggers photo refetch)
}

interface Album {
  id: number
  name: string
  item_count: number
}

interface NASPhoto {
  id: number
  filename: string
  filesize: number
  time: number
  thumbnail_url: string
}

interface PhotosResponse {
  photos: NASPhoto[]
  total: number
  offset: number
}

interface StatusResponse {
  connected: boolean
  error?: string
}

interface ImportResponse {
  imported: { id: string; filename: string }[]
  errors: { id: number; error: string }[]
}

/* ── helpers ────────────────────────────────────────────────────── */

const API = '/api'

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken()
  const h: Record<string, string> = { ...extra }
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, init)
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const body = await res.json()
      message = body.detail || body.message || message
    } catch {
      /* ignore */
    }
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

/* ── component ──────────────────────────────────────────────────── */

export default function SynologyPhotoPicker({
  itemId,
  onClose,
  onImported,
}: SynologyPhotoPickerProps) {
  // connection status
  const [status, setStatus] = useState<StatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)

  // albums
  const [albums, setAlbums] = useState<Album[]>([])
  const [albumsLoading, setAlbumsLoading] = useState(false)

  // selected album (null = All Photos / personal space root)
  const [selectedAlbum, setSelectedAlbum] = useState<number | null>(null)

  // photos
  const [photos, setPhotos] = useState<NASPhoto[]>([])
  const [photosLoading, setPhotosLoading] = useState(false)
  const [photoTotal, setPhotoTotal] = useState(0)
  const [photoOffset, setPhotoOffset] = useState(0)
  const PAGE_SIZE = 50

  // selection
  const [selected, setSelected] = useState<Set<number>>(new Set())

  // import
  const [importing, setImporting] = useState(false)
  const [importErrors, setImportErrors] = useState<string[]>([])

  // general error (albums/photos fetch)
  const [fetchError, setFetchError] = useState<string | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)

  /* ── status check ────────────────────────────────────────────── */

  const checkStatus = useCallback(async () => {
    setStatusLoading(true)
    try {
      const s = await apiRequest<StatusResponse>('/synology/status')
      setStatus(s)
    } catch {
      setStatus({ connected: false, error: 'Failed to reach server' })
    } finally {
      setStatusLoading(false)
    }
  }, [])

  useEffect(() => {
    checkStatus()
  }, [checkStatus])

  /* ── albums ──────────────────────────────────────────────────── */

  const fetchAlbums = useCallback(async () => {
    setAlbumsLoading(true)
    try {
      const data = await apiRequest<Album[]>('/synology/albums', {
        headers: authHeaders(),
      })
      setAlbums(data)
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : 'Failed to load albums')
    } finally {
      setAlbumsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (status?.connected) fetchAlbums()
  }, [status?.connected, fetchAlbums])

  /* ── photos ──────────────────────────────────────────────────── */

  const fetchPhotos = useCallback(
    async (albumId: number | null, offset: number, append: boolean) => {
      setPhotosLoading(true)
      setFetchError(null)
      try {
        const params = new URLSearchParams({
          offset: String(offset),
          limit: String(PAGE_SIZE),
        })
        if (albumId != null) params.set('album_id', String(albumId))
        const data = await apiRequest<PhotosResponse>(
          `/synology/photos?${params.toString()}`,
          { headers: authHeaders() },
        )
        setPhotos((prev) => (append ? [...prev, ...data.photos] : data.photos))
        setPhotoTotal(data.total)
        setPhotoOffset(data.offset + data.photos.length)
      } catch (e) {
        setFetchError(e instanceof Error ? e.message : 'Failed to load photos')
      } finally {
        setPhotosLoading(false)
      }
    },
    [],
  )

  // fetch photos when album changes
  useEffect(() => {
    if (status?.connected) {
      setSelected(new Set())
      fetchPhotos(selectedAlbum, 0, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAlbum, status?.connected])

  /* ── selection ───────────────────────────────────────────────── */

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /* ── import ──────────────────────────────────────────────────── */

  const handleImport = async () => {
    if (selected.size === 0 || importing) return
    setImporting(true)
    setImportErrors([])
    try {
      const result = await apiRequest<ImportResponse>('/synology/import', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          photo_ids: Array.from(selected),
          item_id: itemId,
        }),
      })
      if (result.errors.length > 0) {
        setImportErrors(
          result.errors.map((e) => `Photo ${e.id}: ${e.error}`),
        )
      }
      if (result.imported.length > 0) {
        onImported()
      }
      if (result.imported.length > 0 && result.errors.length === 0) {
        onClose()
      }
    } catch (e) {
      setImportErrors([e instanceof Error ? e.message : 'Import failed'])
    } finally {
      setImporting(false)
    }
  }

  /* ── keyboard ────────────────────────────────────────────────── */

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [importing, onClose])

  /* ── derived ─────────────────────────────────────────────────── */

  const hasMore = photoOffset < photoTotal
  const nasUnreachable = status && !status.connected

  /* ── render ──────────────────────────────────────────────────── */

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/80 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget && !importing) onClose()
      }}
    >
      <div className="flex flex-col w-full max-w-4xl mx-4 mt-8 mb-8 bg-ink-900 border border-ink-700 rounded-2xl max-h-[90vh] animate-scale-in">
        {/* ── Header ─────────────────────────────────────────────── */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-ink-700 shrink-0">
          <div className="flex items-center gap-3">
            <Images className="size-5 text-teal-400" />
            <h2 className="text-lg font-display text-ink-100">
              Browse Synology Photos
            </h2>
            {/* connection indicator */}
            {statusLoading ? (
              <span className="flex items-center gap-1.5 text-xs text-ink-400">
                <Spinner className="size-3.5" />
                Checking…
              </span>
            ) : status?.connected ? (
              <span className="flex items-center gap-1.5 text-xs text-emerald-400">
                <span className="size-2 rounded-full bg-emerald-400" />
                Connected
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-xs text-rose-400">
                <span className="size-2 rounded-full bg-rose-400" />
                Offline
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            disabled={importing}
            className="flex size-8 items-center justify-center rounded-lg text-ink-400 hover:text-ink-100 hover:bg-ink-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Close"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* ── Error banner: NAS unreachable ─────────────────────── */}
        {nasUnreachable && (
          <div className="px-6 py-4 border-b border-ink-700 bg-rose-950/30 shrink-0">
            <div className="flex items-start gap-3">
              <AlertCircle className="size-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-sm text-ink-100 font-medium">
                  NAS not reachable. Make sure NAS_URL, NAS_USERNAME, and
                  NAS_PASSWORD are set.
                </p>
                {status?.error && (
                  <p className="text-xs text-ink-400 mt-1 font-mono break-all">
                    {status.error}
                  </p>
                )}
              </div>
              <button
                onClick={checkStatus}
                disabled={statusLoading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-ink-800 text-ink-100 hover:bg-ink-700 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`size-3.5 ${statusLoading ? 'animate-spin-slow' : ''}`} />
                Retry
              </button>
            </div>
          </div>
        )}

        {/* ── Import errors ─────────────────────────────────────── */}
        {importErrors.length > 0 && (
          <div className="px-6 py-3 border-b border-ink-700 bg-amber-950/30 shrink-0">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="size-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm text-ink-100 font-medium mb-1">
                  Some photos failed to import:
                </p>
                <ul className="space-y-0.5">
                  {importErrors.map((err, i) => (
                    <li key={i} className="text-xs text-ink-400 font-mono break-all">
                      {err}
                    </li>
                  ))}
                </ul>
              </div>
              <button
                onClick={() => setImportErrors([])}
                className="text-ink-400 hover:text-ink-100 transition-colors shrink-0"
                aria-label="Dismiss errors"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        )}

        {/* ── Body: sidebar + grid ──────────────────────────────── */}
        {status?.connected && (
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Album sidebar */}
            <aside className="w-[30%] min-w-[180px] bg-ink-950 border-r border-ink-700 overflow-y-auto shrink-0">
              <button
                onClick={() => setSelectedAlbum(null)}
                className={`w-full flex items-center gap-2.5 px-4 py-3 text-left text-sm transition-colors border-l-2 ${
                  selectedAlbum === null
                    ? 'bg-teal-500/10 border-teal-500 text-teal-300'
                    : 'border-transparent text-ink-300 hover:bg-ink-850 hover:text-ink-100'
                }`}
              >
                <Images className="size-4 shrink-0" />
                <span className="flex-1 truncate font-medium">All Photos</span>
              </button>

              {albumsLoading ? (
                <div className="px-4 py-3 space-y-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="shimmer h-9 rounded-lg" />
                  ))}
                </div>
              ) : (
                <div className="py-1">
                  {albums.map((album) => (
                    <button
                      key={album.id}
                      onClick={() => setSelectedAlbum(album.id)}
                      className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm transition-colors border-l-2 ${
                        selectedAlbum === album.id
                          ? 'bg-teal-500/10 border-teal-500 text-teal-300'
                          : 'border-transparent text-ink-300 hover:bg-ink-850 hover:text-ink-100'
                      }`}
                    >
                      <span className="flex-1 truncate">{album.name}</span>
                      <span className="text-xs text-ink-500 shrink-0 tabular-nums">
                        {album.item_count}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </aside>

            {/* Photo grid */}
            <div
              ref={gridRef}
              className="flex-1 overflow-y-auto p-4"
            >
              {fetchError ? (
                <div className="flex flex-col items-center justify-center h-full text-center px-6">
                  <AlertCircle className="size-8 text-rose-400 mb-3" />
                  <p className="text-sm text-ink-300 mb-4">{fetchError}</p>
                  <button
                    onClick={() => fetchPhotos(selectedAlbum, 0, false)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-ink-800 text-ink-100 hover:bg-ink-700 transition-colors"
                  >
                    <RefreshCw className="size-4" />
                    Retry
                  </button>
                </div>
              ) : photosLoading && photos.length === 0 ? (
                <div className="grid grid-cols-4 gap-3">
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                    <div
                      key={i}
                      className="shimmer aspect-square rounded-lg"
                    />
                  ))}
                </div>
              ) : photos.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center">
                  <Images className="size-10 text-ink-600 mb-3" />
                  <p className="text-sm text-ink-400">No photos found</p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-4 gap-3">
                    {photos.map((photo) => {
                      const isSelected = selected.has(photo.id)
                      return (
                        <button
                          key={photo.id}
                          onClick={() => toggleSelect(photo.id)}
                          className={`group relative aspect-square rounded-lg overflow-hidden border-2 transition-all ${
                            isSelected
                              ? 'border-teal-500 ring-2 ring-teal-500/30'
                              : 'border-transparent hover:border-ink-600'
                          }`}
                          aria-label={`Select ${photo.filename}`}
                          aria-pressed={isSelected}
                        >
                          <img
                            src={photo.thumbnail_url}
                            alt={photo.filename}
                            className="size-full object-cover"
                            loading="lazy"
                          />
                          {/* selection overlay */}
                          {isSelected && (
                            <div className="absolute inset-0 bg-teal-500/25 flex items-center justify-center">
                              <CheckSquare className="size-6 text-white drop-shadow-lg" />
                            </div>
                          )}
                          {/* hover check hint when not selected */}
                          {!isSelected && (
                            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition-colors">
                              <Square className="size-6 text-white/0 group-hover:text-white/80 drop-shadow-lg transition-colors" />
                            </div>
                          )}
                          {/* filename tooltip */}
                          <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent px-2 py-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <p className="text-[10px] text-white truncate">
                              {photo.filename}
                            </p>
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {/* loading more indicator */}
                  {photosLoading && photos.length > 0 && (
                    <div className="flex justify-center py-4">
                      <Spinner className="size-6 text-ink-400" />
                    </div>
                  )}

                  {/* load more */}
                  {hasMore && !photosLoading && (
                    <div className="flex justify-center py-4">
                      <button
                        onClick={() =>
                          fetchPhotos(selectedAlbum, photoOffset, true)
                        }
                        className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-ink-800 text-ink-100 hover:bg-ink-700 transition-colors"
                      >
                        <RefreshCw className="size-4" />
                        Load More
                      </button>
                    </div>
                  )}

                  {/* count */}
                  {!photosLoading && (
                    <p className="text-center text-xs text-ink-500 mt-2">
                      {photos.length} of {photoTotal} photos
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* ── Footer action bar ─────────────────────────────────── */}
        {status?.connected && (
          <div className="flex items-center justify-between px-6 py-4 border-t border-ink-700 shrink-0">
            <div className="flex items-center gap-2 text-sm text-ink-300">
              {selected.size > 0 ? (
                <>
                  <CheckSquare className="size-4 text-teal-400" />
                  <span className="font-medium text-ink-100">
                    {selected.size}
                  </span>
                  selected
                </>
              ) : (
                <>
                  <Square className="size-4 text-ink-500" />
                  <span>No photos selected</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={onClose}
                disabled={importing}
                className="px-4 py-2 rounded-lg text-sm font-medium text-ink-300 hover:text-ink-100 hover:bg-ink-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={handleImport}
                disabled={selected.size === 0 || importing}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-teal-500 text-ink-950 hover:bg-teal-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {importing ? (
                  <>
                    <Spinner className="size-4" />
                    Importing…
                  </>
                ) : (
                  <>
                    <Download className="size-4" />
                    Import Selected
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
