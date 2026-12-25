import { useFolderNavigation } from '../lib/useFolderNavigation'
import { previewRowKey } from '../lib/previewKeyboard'
import Scratchpad from './Scratchpad'
import SystemDashboard from './SystemDashboard'
import { UploadProgressBar, UploadError, type UploadStatus } from './UploadStatus'
import { UploadControl } from '../lib/uploadControl'
import { selectDroppedFiles, selectUploadFiles, type UploadSelection } from '../lib/uploadSelection'
import ItemDetailsDialog from './ItemDetailsDialog'
import ShareDialog from './ShareDialog'
import FolderDownloadDialog from './FolderDownloadDialog'
import CreateBucketDialog from './buckets/CreateBucketDialog'
import BucketPasswordDialog from './buckets/BucketPasswordDialog'
import AppearanceControls from './AppearanceControls'
import VaultBrandButton from './VaultBrandButton'
import NewFileModal from './NewFileModal'
import Avatar from './Avatar'
import '../styles/new-dropdown.css'
import '../styles/pinned-files.css'
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, Fragment, type DragEvent } from 'react'
import {
  fetchBuckets,
  fetchFiles,
  fetchTextContent,
  uploadFile,
  deleteFile,
  downloadFile,
  createFolder,
  createBucket,
  unlockBucket,
  lockBucket,
  changeBucketPassword,
  BUCKET_LOCKED_EVENT,
  type BucketDetails,
  deleteBucket,
  type FileItem,
  type SessionUser,
  fetchPins,
  addPin,
  removePin,
  type PublicPin,
  type PinScope,
} from '../lib/api'
import { getFileTypeInfo, getCategoryInfo, CATEGORY_ORDER, type FileCategory } from '../lib/fileIcons'
import { isEditableFile } from '../lib/filetype'
import { Icon } from './Icon'
import BucketDropdown from './BucketDropdown'
import { chooseBucket } from '../lib/buckets'
import PreviewModal from './PreviewModal'
import UsersModal from './UsersModal'
import AccountSettingsModal from './AccountSettingsModal'
import type { Preferences } from '../lib/preferences'
import TextInputDialog from './TextInputDialog'
import ConfirmDialog from './ConfirmDialog'

/* ─── Helpers ─────────────────────────────────────────── */

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const k = 1024
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`
}

function formatDate(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const diff = Date.now() - d.getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/* ─── Types ───────────────────────────────────────────── */

type ToastData = { message: string; type: 'success' | 'error' }

type Props = {
  user: SessionUser
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  preferences: Preferences
  onPreferencesChange: (preferences: Preferences) => void
  onUserUpdated: (user: SessionUser) => void
  onLogout: () => void
}

/* ─── FileManager ─────────────────────────────────────── */

export default function FileManager({ user, theme, onToggleTheme, preferences, onPreferencesChange, onUserUpdated, onLogout }: Props) {
  const [buckets, setBuckets] = useState<string[]>([])
  const [bucketDetails, setBucketDetails] = useState<Record<string, BucketDetails>>({})
  const [passwordDialog, setPasswordDialog] = useState<{ name: string; mode: 'unlock' | 'change' } | null>(null)
  const { bucket: activeBucket, prefix, setBucket: setActiveBucket, setPrefix } = useFolderNavigation()
  const [bucketsLoading, setBucketsLoading] = useState(true)
  const [bucketError, setBucketError] = useState('')
  const [showNewBucket, setShowNewBucket] = useState(false)
  const [pendingBucketDelete, setPendingBucketDelete] = useState<string | null>(null)
  const preferredBuckets = useRef({ privateBucket: '', defaultBucket: '' })
  const fileRequest = useRef<symbol | null>(null)
  const bucketRequest = useRef<symbol | null>(null)
  const [files, setFiles] = useState<FileItem[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<UploadStatus>({ done: 0, total: 0, loaded: 0, bytes: 0, name: '', phase: 'uploading', bytesPerSecond: 0, etaSeconds: null })
  const [uploadError, setUploadError] = useState('')
  const uploadController = useRef<AbortController | null>(null)
  const uploadControl = useRef<UploadControl | null>(null)
  useEffect(() => () => uploadController.current?.abort(), [])
  const [dragActive, setDragActive] = useState(false)
  const [toast, setToast] = useState<ToastData | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [detailsItem, setDetailsItem] = useState<FileItem | null>(null)
  const [shareItem, setShareItem] = useState<FileItem | null>(null)
  const [downloadFolder, setDownloadFolder] = useState<FileItem | null>(null)
  const [scratchpadDirty, setScratchpadDirty] = useState(false)
  const [showUsers, setShowUsers] = useState(false)
  const [showDashboard, setShowDashboard] = useState(false)
  const [showAccount, setShowAccount] = useState(false)
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState<FileCategory | 'pinned' | null>(null)
  const [pins, setPins] = useState<PublicPin[]>([])
  const [pinMenuKey, setPinMenuKey] = useState<string | null>(null)
  const [pinMenuPlacement, setPinMenuPlacement] = useState<'down' | 'up'>('down')
  const [pinningKey, setPinningKey] = useState<string | null>(null)
  const [showNewFolder, setShowNewFolder] = useState(false)
  const [showNewFile, setShowNewFile] = useState(false)
  const [editingFile, setEditingFile] = useState<{ file: FileItem; content: string } | null>(null)
  const [loadingEditKey, setLoadingEditKey] = useState<string | null>(null)
  const [previewVersion, setPreviewVersion] = useState(0)
  const [showNewMenu, setShowNewMenu] = useState(false)
  const newMenuRef = useRef<HTMLDivElement>(null)
  const [pendingDelete, setPendingDelete] = useState<{ key: string; name: string } | null>(null)

  const activeDetails = bucketDetails[activeBucket]
  const activeLocked = !!activeDetails?.isPrivate && (activeDetails.locked || !activeDetails.unlockedUntil)
  const markBucketLocked = useCallback((name: string) => {
    setBucketDetails((current) => current[name] ? { ...current, [name]: { ...current[name], locked: true, unlockedUntil: undefined } } : current)
    if (name === activeBucket) {
      fileRequest.current = null
      setFiles([])
      setPreviewIndex(null)
      setDetailsItem(null)
      setPendingDelete(null)
      setShowNewFolder(false)
      setShowNewFile(false)
      setEditingFile(null)
      setShowNewMenu(false)
      setLoading(false)
      setPins([])
    }
  }, [activeBucket])

  useEffect(() => {
    const onLocked = (event: Event) => markBucketLocked((event as CustomEvent<string>).detail)
    window.addEventListener(BUCKET_LOCKED_EVENT, onLocked)
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('vault:bucket-locks') : null
    if (channel) channel.onmessage = (event) => { if (typeof event.data === 'string') markBucketLocked(event.data) }
    return () => { window.removeEventListener(BUCKET_LOCKED_EVENT, onLocked); channel?.close() }
  }, [markBucketLocked])

  useEffect(() => {
    if (!activeDetails?.unlockedUntil || activeDetails.locked) return
    const timer = setTimeout(() => markBucketLocked(activeBucket), Math.max(0, Date.parse(activeDetails.unlockedUntil) - Date.now()))
    return () => clearTimeout(timer)
  }, [activeDetails, activeBucket, markBucketLocked])

  const announceLock = (name: string) => {
    markBucketLocked(name)
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('vault:bucket-locks')
      channel.postMessage(name)
      channel.close()
    }
  }

  // ─── Toast ──────────────────────────────────────────────

  const showToast = useCallback((message: string, type: ToastData['type'] = 'success') => {
    setToast({ message, type })
    setTimeout(() => setToast(null), 2500)
  }, [])

  // ─── Buckets ────────────────────────────────────────────

  const selectBucket = useCallback((name: string) => {
    if (name === activeBucket && !prefix) return
    fileRequest.current = null
    setFiles([])
    setLoading(!!name)
    setActiveBucket(name)
    setPrefix('')
    setQuery('')
    setActiveCategory(null)
    setPreviewIndex(null)
    setShareItem(null)
    setDownloadFolder(null)
    setDetailsItem(null)
    setPendingDelete(null)
  }, [activeBucket, prefix, setActiveBucket, setPrefix])

  const refreshBuckets = useCallback(async () => {
    const requestId = Symbol()
    bucketRequest.current = requestId
    setBucketsLoading(true)
    setBucketError('')
    try {
      const data = await fetchBuckets()
      if (requestId !== bucketRequest.current) return
      preferredBuckets.current = data
      setBuckets(data.buckets)
      setBucketDetails(Object.fromEntries((data.bucketDetails || data.buckets.map((name) => ({ name, label: name, isPrivate: false, locked: false }))).map((bucket) => [bucket.name, bucket])))
      setActiveBucket((current) => chooseBucket(data.buckets, current, data.privateBucket, data.defaultBucket))
    } catch (err) {
      if (requestId !== bucketRequest.current) return
      const message = err instanceof Error ? err.message : 'Failed to connect to storage'
      setBucketError(message)
      showToast(message, 'error')
    } finally {
      if (requestId === bucketRequest.current) {
        setBucketsLoading(false)
      }
    }
  }, [showToast, setActiveBucket])

  useEffect(() => {
    void refreshBuckets()
    return () => { bucketRequest.current = null }
  }, [refreshBuckets])

  const createNewBucket = async (name: string, isPrivate: boolean, password?: string) => {
    const details = await createBucket(name, isPrivate, password)
    setBuckets((current) => [...new Set([...current, details.name])].sort())
    setBucketDetails((current) => ({ ...current, [details.name]: details }))
    setBucketError('')
    selectBucket(details.name)
    setShowNewBucket(false)
    showToast(`Created bucket “${details.label}”`)
  }

  const submitBucketPassword = async (password: string, newPassword: string) => {
    if (!passwordDialog) return
    if (passwordDialog.mode === 'unlock') {
      const details = await unlockBucket(passwordDialog.name, password)
      setBucketDetails((current) => ({ ...current, [details.name]: details }))
    } else {
      await changeBucketPassword(passwordDialog.name, password, newPassword)
      announceLock(passwordDialog.name)
      showToast('Password changed. Unlock with your new bucket password.')
    }
    setPasswordDialog(null)
  }

  const lockActiveBucket = async () => {
    markBucketLocked(activeBucket)
    try {
      await lockBucket(activeBucket)
      announceLock(activeBucket)
    } catch (err) { showToast(err instanceof Error ? err.message : 'Could not lock bucket', 'error') }
  }

  // Recheck ownership/unlock status when returning to a tab or device.
  useEffect(() => {
    const onFocus = () => { if (activeDetails?.isPrivate) void refreshBuckets() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [activeDetails?.isPrivate, refreshBuckets])

  const confirmBucketDelete = async (confirmation: string) => {
    if (!pendingBucketDelete) return
    await deleteBucket(pendingBucketDelete, confirmation)
    const remaining = buckets.filter((name) => name !== pendingBucketDelete)
    setBuckets(remaining)
    if (activeBucket === pendingBucketDelete) {
      const { privateBucket, defaultBucket } = preferredBuckets.current
      selectBucket(chooseBucket(remaining, '', privateBucket, defaultBucket))
    }
    announceLock(pendingBucketDelete)
    setPendingBucketDelete(null)
    showToast(`Deleted bucket “${bucketDetails[pendingBucketDelete]?.label || pendingBucketDelete}”`)
  }

  // ─── Load files ─────────────────────────────────────────

  // Ignore an old request (including an upload's refresh) after navigation.
  const currentLocation = useRef({ activeBucket, prefix })
  useLayoutEffect(() => {
    currentLocation.current = { activeBucket, prefix }
  }, [activeBucket, prefix])
  const loadFiles = useCallback(async () => {
    const isCurrentLocation = () => currentLocation.current.activeBucket === activeBucket && currentLocation.current.prefix === prefix
    if (!isCurrentLocation()) return
    const requestId = Symbol()
    fileRequest.current = requestId
    if (!activeBucket || activeLocked) {
      setFiles([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const items = await fetchFiles(activeBucket, prefix)
      if (requestId === fileRequest.current && isCurrentLocation()) setFiles(items)
    } catch (err) {
      if (requestId === fileRequest.current && isCurrentLocation()) {
        setFiles([])
        showToast(err instanceof Error ? err.message : 'Failed to load files', 'error')
      }
    } finally {
      if (requestId === fileRequest.current && isCurrentLocation()) setLoading(false)
    }
  }, [activeBucket, activeLocked, prefix, showToast])

  useEffect(() => {
    setFiles([])
    void loadFiles()
    return () => { fileRequest.current = null }
  }, [loadFiles])

  // ─── Pinned Files ───────────────────────────────────────
  const loadPins = useCallback(async () => {
    if (!activeBucket || activeLocked) {
      setPins([])
      return
    }
    try {
      const result = await fetchPins(activeBucket)
      setPins(result)
    } catch {
      // Bucket locked or inaccessible
    }
  }, [activeBucket, activeLocked])

  useEffect(() => {
    void loadPins()
  }, [loadPins])

  const handleTogglePin = useCallback(async (key: string, scope: PinScope, shouldPin: boolean) => {
    if (!activeBucket) return
    setPinningKey(key)
    try {
      if (shouldPin) {
        const newPin = await addPin(activeBucket, key, scope)
        setPins(prev => [...prev.filter(p => !(p.key === key && p.scope === scope && (scope === 'global' || p.userId === user.id))), newPin])
        showToast(scope === 'global' ? 'Pinned for everyone' : 'Pinned for you', 'success')
      } else {
        await removePin(activeBucket, key, scope)
        setPins(prev => prev.filter(p => !(p.key === key && p.scope === scope && (scope === 'global' || p.userId === user.id))))
        showToast('Pin removed', 'success')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update pin', 'error')
    } finally {
      setPinningKey(null)
      setPinMenuKey(null)
    }
  }, [activeBucket, user.id, showToast])

  // Dismiss Pin Popover on outside click or Escape
  useEffect(() => {
    if (!pinMenuKey) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (!target.closest('.pin-action-wrap')) {
        setPinMenuKey(null)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setPinMenuKey(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [pinMenuKey])

  // ─── Refresh / Reload via Brand Logo ────────────────────
  const handleRefreshVault = useCallback(() => {
    setQuery('')
    setActiveCategory(null)
    setPreviewIndex(null)
    setDetailsItem(null)

    void refreshBuckets()
    void loadFiles()
    void loadPins()
  }, [refreshBuckets, loadFiles, loadPins])

  // ─── Upload ─────────────────────────────────────────────

  const handleUpload = useCallback(
    async (selection: UploadSelection) => {
      if (!activeBucket || activeLocked || uploadController.current) return
      setUploadError('')
      const controller = new AbortController()
      uploadController.current = controller
      const control = new UploadControl()
      uploadControl.current = control
      setUploading(true)
      setUploadProgress({ done: 0, total: 0, loaded: 0, bytes: 0, name: 'Reading files and folders…', phase: 'preparing', bytesPerSecond: 0, etaSeconds: null })
      let ok = 0
      let folders = 0
      let currentPath = ''
      try {
        const selected = await selection(controller.signal)
        let remainingBytes = selected.reduce((sum, item) => sum + (item.file?.size || 0), 0)
        for (let i = 0; i < selected.length; i++) {
          const { file, path } = selected[i]
          currentPath = path
          await control.waitUntilResumed(controller.signal)
          setUploadProgress({ done: i, total: selected.length, loaded: 0, bytes: file?.size || 0, name: path, phase: file ? 'uploading' : 'finishing', bytesPerSecond: 0, etaSeconds: null })
          if (!file) {
            // Wait for the small folder request to finish before cancelling the batch,
            // so the listing also reflects any marker that was already created.
            await createFolder(activeBucket, prefix + path)
            folders++
            continue
          }
          await uploadFile(activeBucket, prefix + path, file, {
            signal: controller.signal,
            control,
            onProgress: ({ loaded, total, phase, bytesPerSecond }) => {
              if (controller.signal.aborted) return
              setUploadProgress({ done: i, total: selected.length, loaded, bytes: total, name: path, phase, bytesPerSecond,
                etaSeconds: bytesPerSecond > 0 ? Math.max(0, remainingBytes - loaded) / bytesPerSecond : null })
            },
          })
          ok++
          remainingBytes -= file.size
        }
        controller.signal.throwIfAborted()
        if (ok || folders) showToast(`Uploaded ${ok} file${ok === 1 ? '' : 's'}${folders ? ` and ${folders} empty folder${folders === 1 ? '' : 's'}` : ''}`, 'success')
      } catch (err) {
        if (controller.signal.aborted) showToast('Upload cancelled')
        else setUploadError(`${currentPath ? currentPath + ': ' : ''}${err instanceof Error ? err.message : 'Upload failed'}`)
      } finally {
        if (ok || folders) loadFiles()
        setUploading(false)
        uploadController.current = null
        uploadControl.current = null
      }
    },
    [activeBucket, activeLocked, prefix, showToast, loadFiles],
  )

  // ─── Delete ─────────────────────────────────────────────

  const handleDelete = useCallback((key: string, name: string) => {
    setPendingDelete({ key, name })
  }, [])

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return
    try {
      await deleteFile(activeBucket, pendingDelete.key)
      showToast('Deleted')
      setPendingDelete(null)
      loadFiles()
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Failed to delete')
    }
  }, [activeBucket, pendingDelete, showToast, loadFiles])

  // ─── Download ───────────────────────────────────────────

  const handleDownload = useCallback(
    async (key: string, name: string) => {
      try {
        const url = await downloadFile(activeBucket, key)
        const a = document.createElement('a')
        a.href = url
        a.download = name
        document.body.appendChild(a)
        a.click()
        a.remove()
      } catch {
        showToast('Failed to download', 'error')
      }
    },
    [activeBucket, showToast],
  )

  // ─── Create folder ─────────────────────────────────────

  const createNewFolder = useCallback(
    async (name: string) => {
      try {
        await createFolder(activeBucket, prefix + name)
        showToast('Folder created')
        setShowNewFolder(false)
        loadFiles()
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : 'Failed to create folder')
      }
    },
    [activeBucket, prefix, showToast, loadFiles],
  )

  // ─── Create notebook file ──────────────────────────────

  const handleCreateNewFile = useCallback(
    async (fullName: string, content: string, mime: string) => {
      if (!activeBucket || activeLocked) return
      try {
        const file = new File([content], fullName, { type: mime })
        await uploadFile(activeBucket, prefix + fullName, file)
        showToast(`Created ${fullName}`)
        setShowNewFile(false)
        loadFiles()
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : 'Failed to save file')
      }
    },
    [activeBucket, activeLocked, prefix, showToast, loadFiles],
  )

  // ─── Edit existing file ─────────────────────────────────

  const handleOpenEdit = useCallback(
    async (file: FileItem, knownContent?: string) => {
      if (activeLocked) return
      if (knownContent !== undefined) {
        setEditingFile({ file, content: knownContent })
        return
      }
      setLoadingEditKey(file.key)
      try {
        const content = await fetchTextContent(activeBucket, file.key)
        setEditingFile({ file, content })
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load file for editing', 'error')
      } finally {
        setLoadingEditKey(null)
      }
    },
    [activeBucket, activeLocked, showToast],
  )

  const handleSaveEditedFile = useCallback(
    async (newFullName: string, newContent: string, mime: string) => {
      if (!activeBucket || activeLocked || !editingFile) return
      const originalFile = editingFile.file
      const originalKey = originalFile.key
      const folderPrefix = originalKey.includes('/')
        ? originalKey.substring(0, originalKey.lastIndexOf('/') + 1)
        : ''
      const newKey = folderPrefix + newFullName

      try {
        const fileBlob = new File([newContent], newFullName, { type: mime })
        await uploadFile(activeBucket, newKey, fileBlob)

        if (newKey !== originalKey) {
          await deleteFile(activeBucket, originalKey)
          setPreviewIndex(null)
        } else {
          // Increment version to trigger fresh preview remount
          setPreviewVersion((v) => v + 1)
        }

        showToast(`Saved changes to ${newFullName}`)
        setEditingFile(null)
        loadFiles()
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : 'Failed to save changes')
      }
    },
    [activeBucket, activeLocked, editingFile, showToast, loadFiles],
  )

  // Dismiss New Menu on outside click or Escape
  useEffect(() => {
    if (!showNewMenu) return
    const onPointerDown = (event: PointerEvent) => {
      if (!newMenuRef.current?.contains(event.target as Node)) {
        setShowNewMenu(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setShowNewMenu(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [showNewMenu])

  // ─── Navigation ─────────────────────────────────────────

  const segments = prefix ? prefix.split('/').filter(Boolean) : []

  const goUp = () => {
    const parts = prefix.split('/').filter(Boolean)
    parts.pop()
    setPrefix(parts.length ? parts.join('/') + '/' : '')
  }

  // ─── Search & Filter ────────────────────────────────────

  const categoryCounts = useMemo(() => {
    const counts = new Map<FileCategory, number>()
    for (const f of files) {
      const { category } = getFileTypeInfo(f.name, f.isFolder)
      counts.set(category, (counts.get(category) ?? 0) + 1)
    }
    return counts
  }, [files])

  const presentCategories = useMemo(
    () => CATEGORY_ORDER.filter((c) => categoryCounts.has(c)),
    [categoryCounts],
  )

  const pinsByKey = useMemo(() => {
    const map = new Map<string, { global?: PublicPin; personal?: PublicPin }>()
    for (const p of pins) {
      const existing = map.get(p.key) || {}
      if (p.scope === 'global') existing.global = p
      if (p.scope === 'personal') existing.personal = p
      map.set(p.key, existing)
    }
    return map
  }, [pins])

  const pinnedCards = useMemo(() => {
    const cards: Array<{
      key: string
      name: string
      isFolder: boolean
      size: number
      iconName: string
      iconColor: string
      globalPin?: PublicPin
      personalPin?: PublicPin
    }> = []

    for (const [key, { global: gPin, personal: pPin }] of pinsByKey.entries()) {
      const isFolder = key.endsWith('/')
      const existing = files.find((f) => f.key === key)
      const name = existing ? existing.name : key.split('/').filter(Boolean).pop() || key
      const size = existing ? existing.size : 0
      const fileInfo = getFileTypeInfo(name, isFolder)
      const iconColor = theme === 'dark' ? fileInfo.colorDark : fileInfo.colorLight
      cards.push({
        key,
        name,
        isFolder,
        size,
        iconName: fileInfo.iconName,
        iconColor,
        globalPin: gPin,
        personalPin: pPin,
      })
    }
    return cards
  }, [pinsByKey, files, theme])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return files.filter((f) => {
      if (activeCategory === 'pinned') {
        if (!pinsByKey.has(f.key)) return false
      } else if (activeCategory) {
        const { category } = getFileTypeInfo(f.name, f.isFolder)
        if (category !== activeCategory) return false
      }
      if (q && !f.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [files, query, activeCategory, pinsByKey])

  const isFiltering = query.trim().length > 0 || activeCategory !== null

  const clearFilters = useCallback(() => {
    setQuery('')
    setActiveCategory(null)
  }, [])

  // ─── Preview ────────────────────────────────────────────

  const previewable = useMemo(() => filtered.filter((f) => !f.isFolder), [filtered])

  const openPreview = useCallback(
    (file: FileItem) => {
      const idx = previewable.findIndex((f) => f.key === file.key)
      if (idx >= 0) setPreviewIndex(idx)
    },
    [previewable],
  )

  const closePreview = useCallback(() => {
    const key = previewIndex === null ? '' : previewable[previewIndex]?.key
    setPreviewIndex(null)
    requestAnimationFrame(() => {
      Array.from(document.querySelectorAll<HTMLElement>('[data-file-key]')).find(row => row.dataset.fileKey === key)?.focus()
    })
  }, [previewIndex, previewable])

  const stepPreview = useCallback(
    (delta: number) => {
      setPreviewIndex((prev) => {
        if (prev === null) return prev
        const next = prev + delta
        if (next < 0 || next >= previewable.length) return prev
        return next
      })
    },
    [previewable.length],
  )

  const handleOpenPinnedCard = useCallback((card: { key: string; isFolder: boolean }) => {
    if (card.isFolder) {
      setPrefix(card.key)
    } else {
      const existing = files.find((f) => f.key === card.key)
      if (existing) {
        openPreview(existing)
      } else {
        const parentFolder = card.key.includes('/') ? card.key.substring(0, card.key.lastIndexOf('/') + 1) : ''
        setPrefix(parentFolder)
      }
    }
  }, [files, openPreview, setPrefix])

  const handleQuickUnpinCard = useCallback(async (e: React.MouseEvent, card: {
    key: string
    name: string
    globalPin?: PublicPin
    personalPin?: PublicPin
  }) => {
    e.stopPropagation()
    if (!activeBucket || pinningKey === card.key) return
    setPinningKey(card.key)
    try {
      if (card.personalPin) {
        await removePin(activeBucket, card.key, 'personal')
        setPins(prev => prev.filter(p => !(p.key === card.key && p.scope === 'personal' && p.userId === user.id)))
      }
      if (card.globalPin && (card.globalPin.userId === user.id || user.role === 'admin')) {
        await removePin(activeBucket, card.key, 'global')
        setPins(prev => prev.filter(p => !(p.key === card.key && p.scope === 'global')))
      }
      showToast(`Unpinned ${card.name}`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not unpin file', 'error')
    } finally {
      setPinningKey(null)
    }
  }, [activeBucket, pinningKey, user.id, user.role, showToast])

  // Reset filters when navigating folders / changing bucket
  useEffect(() => {
    setQuery('')
    setActiveCategory(null)
  }, [prefix, activeBucket])

  // Close preview when navigating or when the visible set changes
  useEffect(() => {
    setPreviewIndex(null)
  }, [prefix, activeBucket, query, activeCategory])

  const activePreview =
    previewIndex !== null ? previewable[previewIndex] ?? null : null

  // ─── Drag & Drop ───────────────────────────────────────

  const onDragEnter = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    if (activeBucket && !activeLocked && !uploadController.current) setDragActive(true)
  }

  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault()
  }

  const onDragLeave = (e: DragEvent) => {
    e.preventDefault()
    if (e.currentTarget === e.target) setDragActive(false)
  }

  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragActive(false)
    if (!activeBucket || activeLocked || uploadController.current) return
    try { void handleUpload(selectDroppedFiles(e.dataTransfer)) }
    catch (err) { setUploadError(err instanceof Error ? err.message : 'Could not read dropped files') }
  }

  // ─── Render ─────────────────────────────────────────────

  return (
    <div className="app" onDragEnter={onDragEnter} onDragOver={onDragOver} onDrop={onDrop}>
      {/* Header */}
      <header className="header">
        <h1 className="header__title">
          <VaultBrandButton
            onRefresh={handleRefreshVault}
            title="Refresh Vault (Reload files & buckets)"
            ariaLabel="Refresh Vault"
          />
        </h1>
        <div className="header__controls">
          <BucketDropdown
            buckets={buckets}
            details={bucketDetails}
            activeBucket={activeBucket}
            canManage={user.role === 'admin'}
            disabled={bucketsLoading || uploading}
            onSelect={selectBucket}
            onCreate={() => setShowNewBucket(true)}
            onDelete={(name) => {
              const details = bucketDetails[name]
              if (details?.isPrivate && (details.locked || !details.unlockedUntil || Date.parse(details.unlockedUntil) <= Date.now())) {
                selectBucket(name)
                setPasswordDialog({ name, mode: 'unlock' })
              } else setPendingBucketDelete(name)
            }}
            onRefresh={() => void refreshBuckets()}
          />
          {user.role === 'admin' && <button type="button" className="theme-toggle" onClick={() => setShowDashboard(true)} title="Server dashboard" aria-label="Server dashboard"><Icon name="dashboard" size={16} /></button>}
          <AppearanceControls theme={theme} onToggleTheme={onToggleTheme} />
          {user.role === 'admin' && (
            <button
              className="theme-toggle"
              onClick={() => setShowUsers(true)}
              title="Manage users"
              aria-label="Manage users"
            >
              <Icon name="users" size={15} />
            </button>
          )}
          <div className="user-chip" title={user.email}>
            <button type="button" className="user-chip__profile" onClick={() => setShowAccount(true)} aria-label="Account settings" title="Account settings">
              <Avatar avatar={user.avatar} name={user.name || user.email} className="user-chip__avatar" />
              <span className="user-chip__email">{user.name || user.email}</span>
            </button>
            <button className="user-chip__logout" onClick={() => { if (!scratchpadDirty || window.confirm('Some scratchpad notes are not saved. Sign out and discard these drafts?')) onLogout() }} title="Sign out" aria-label="Sign out">
              <Icon name="back" size={14} />
            </button>
          </div>
        </div>
      </header>

      {activeDetails?.isPrivate && (
        <div className="bucket-protection">
          <span className="bucket-protection__label"><Icon name="lock" size={13} />Only me · {activeLocked ? 'Locked' : 'Unlocked for this login'}</span>
          {!activeLocked && <button className="btn btn--ghost btn--sm" onClick={() => void lockActiveBucket()}>Lock now</button>}
          <button className="btn btn--ghost btn--sm" onClick={() => setPasswordDialog({ name: activeBucket, mode: 'change' })}>Bucket password</button>
        </div>
      )}

      {/* Toolbar */}
      <div className="toolbar">
        <nav className="breadcrumbs">
          <button className="breadcrumb" onClick={() => setPrefix('')}>/</button>
          {segments.map((seg, i) => (
            <Fragment key={i}>
              <span className="breadcrumb-sep">›</span>
              <button
                className="breadcrumb"
                onClick={() => setPrefix(segments.slice(0, i + 1).join('/') + '/')}
              >
                {seg}
              </button>
            </Fragment>
          ))}
        </nav>
        <div className="toolbar__actions">
          <div className="new-dropdown" ref={newMenuRef}>
            <button
              type="button"
              className="btn btn--ghost new-dropdown__trigger"
              disabled={!activeBucket || activeLocked}
              onClick={() => setShowNewMenu((v) => !v)}
              aria-expanded={showNewMenu}
              aria-haspopup="menu"
              title="Create new folder or file"
            >
              <Icon name="plus" size={14} />
              <span>New</span>
              <Icon
                name="chevronDown"
                size={12}
                className={`new-dropdown__chevron ${showNewMenu ? 'new-dropdown__chevron--open' : ''}`}
              />
            </button>
            {showNewMenu && (
              <div className="new-dropdown__menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="new-dropdown__item"
                  onClick={() => {
                    setShowNewMenu(false)
                    setShowNewFolder(true)
                  }}
                >
                  <span className="new-dropdown__item-icon" style={{ color: 'var(--accent)' }}>
                    <Icon name="folderPlus" size={15} />
                  </span>
                  <div className="new-dropdown__item-text">
                    <strong>New Folder</strong>
                    <small>Create an empty folder</small>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="new-dropdown__item"
                  onClick={() => {
                    setShowNewMenu(false)
                    setShowNewFile(true)
                  }}
                >
                  <span className="new-dropdown__item-icon" style={{ color: 'var(--accent)' }}>
                    <Icon name="filePlus" size={15} />
                  </span>
                  <div className="new-dropdown__item-text">
                    <strong>New File</strong>
                    <small>Write in notebook & save</small>
                  </div>
                </button>
              </div>
            )}
          </div>
          <label className={`btn btn--primary${!activeBucket || activeLocked || uploading ? ' btn--disabled' : ''}`}>
            <Icon name="upload" size={14} /> Upload
            <input
              type="file"
              disabled={!activeBucket || activeLocked || uploading}
              multiple
              className="upload-input"
              onChange={(e) => {
                if (e.target.files) void handleUpload(selectUploadFiles(e.target.files))
                e.target.value = ''
              }}
            />
          </label>
        </div>
      </div>

      {uploadError && <UploadError message={uploadError} onDismiss={() => setUploadError('')} />}

      {/* Search & Filter */}
      {!activeLocked && files.length > 0 && (
        <div className="search-filter">
          <div className="search-box">
            <Icon name="search" size={15} />
            <input
              className="search-box__input"
              type="text"
              placeholder="Search files…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search files"
            />
            {query && (
              <button
                className="search-box__clear"
                onClick={() => setQuery('')}
                title="Clear search"
                aria-label="Clear search"
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>

          <div className="filter-chips">
            <button
              className={`chip${activeCategory === null ? ' chip--active' : ''}`}
              onClick={() => setActiveCategory(null)}
            >
              All
              <span className="chip__count">{files.length}</span>
            </button>
            {pins.length > 0 && (
              <button
                className={`chip${activeCategory === 'pinned' ? ' chip--active' : ''}`}
                onClick={() => setActiveCategory(activeCategory === 'pinned' ? null : 'pinned')}
                title="Show only pinned files"
              >
                <Icon name="pin" size={13} color="currentColor" />
                Pinned
                <span className="chip__count">{pins.length}</span>
              </button>
            )}
            {presentCategories.map((cat) => {
              const meta = getCategoryInfo(cat)
              const color = theme === 'dark' ? meta.colorDark : meta.colorLight
              const active = activeCategory === cat
              return (
                <button
                  key={cat}
                  className={`chip${active ? ' chip--active' : ''}`}
                  onClick={() => setActiveCategory(active ? null : cat)}
                  title={`Show only ${meta.label.toLowerCase()}`}
                >
                  <Icon name={meta.iconName} size={13} color={active ? 'currentColor' : color} />
                  {meta.label}
                  <span className="chip__count">{categoryCounts.get(cat)}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Quick-Access Pinned Shelf */}
      {activeBucket && !activeLocked && pinnedCards.length > 0 && activeCategory !== 'pinned' && (
        <div className="pinned-shelf" aria-label="Pinned favorites">
          <div className="pinned-shelf__header">
            <span className="pinned-shelf__title"><Icon name="pin" size={13} /> Pinned</span>
            <span className="pinned-shelf__hint">{pinnedCards.length} {pinnedCards.length === 1 ? 'item' : 'items'}</span>
          </div>
          <div className="pinned-shelf__track">
            {pinnedCards.map((card) => {
              const canUnpin = Boolean(
                card.personalPin ||
                (card.globalPin && (card.globalPin.userId === user.id || user.role === 'admin'))
              )
              return (
                <div
                  key={card.key}
                  role="button"
                  tabIndex={0}
                  className="pinned-card"
                  onClick={() => handleOpenPinnedCard(card)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                      e.preventDefault()
                      handleOpenPinnedCard(card)
                    }
                  }}
                  title={`Open ${card.name}`}
                >
                  <div className="pinned-card__top">
                    <span style={{ color: card.iconColor, display: 'inline-flex' }}>
                      <Icon name={card.iconName} size={16} color={card.iconColor} />
                    </span>
                    <div className="pinned-card__top-actions">
                      {card.globalPin && (
                        <span className="pinned-card__pinner" title={`Pinned globally by ${card.globalPin.userName || card.globalPin.userEmail}`}>
                          <Avatar
                            avatar={card.globalPin.userAvatar}
                            name={card.globalPin.userName || card.globalPin.userEmail}
                            className="pinned-card__avatar"
                          />
                        </span>
                      )}
                      {!card.globalPin && card.personalPin && (
                        <span className="pinned-card__badge" title="Pinned for you">You</span>
                      )}
                      {canUnpin && (
                        <button
                          type="button"
                          className="pinned-card__unpin-btn"
                          disabled={pinningKey === card.key}
                          onClick={(e) => void handleQuickUnpinCard(e, card)}
                          title={`Unpin ${card.name}`}
                          aria-label={`Unpin ${card.name}`}
                        >
                          <Icon name="close" size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                  <span className="pinned-card__name">{card.name}</span>
                  <div className="pinned-card__meta">
                    {card.size > 0 && <span>{formatSize(card.size)}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* File List */}
      <div className="file-list">
        {activeLocked ? (
          <div className="empty">
            <div className="empty__icon"><Icon name="lock" size={36} /></div>
            <div className="empty__title">Private bucket locked</div>
            <div className="empty__subtitle">Enter your bucket password to access {activeDetails.label}.</div>
            <button className="btn btn--primary empty__action" onClick={() => setPasswordDialog({ name: activeBucket, mode: 'unlock' })}>Unlock bucket</button>
          </div>
        ) : bucketsLoading || loading ? (
          <div className="loading">
            <div className="spinner" />
            Loading…
          </div>
        ) : !activeBucket ? (
          <div className="empty">
            <div className="empty__icon"><Icon name="database" size={36} /></div>
            <div className="empty__title">{bucketError ? 'Storage unavailable' : 'No buckets yet'}</div>
            <div className="empty__subtitle">{bucketError || 'Create a private bucket to start storing your files.'}</div>
            {bucketError ? (
              <button className="btn btn--ghost empty__action" onClick={() => void refreshBuckets()}>Retry connection</button>
            ) : (
              <button className="btn btn--primary empty__action" onClick={() => setShowNewBucket(true)}><Icon name="plus" size={14} /> Create bucket</button>
            )}
          </div>
        ) : files.length === 0 && !prefix ? (
          <div className="empty">
            <div className="empty__icon"><Icon name="folder" size={36} /></div>
            <div className="empty__title">No files yet</div>
            <div className="empty__subtitle">Drag & drop files or folders here, or click Upload</div>
          </div>
        ) : (
          <>
            {prefix && (
              <button className="file-row file-row--back file-row--folder" onClick={goUp}>
                <span className="file-row__icon"><Icon name="back" size={16} /></span>
                <span className="file-row__name">..</span>
                <span className="file-row__size" />
                <span className="file-row__date" />
                <div className="file-row__actions" />
              </button>
            )}
            {files.length === 0 && prefix ? (
              <div className="empty">
                <div className="empty__title">Empty folder</div>
                <div className="empty__subtitle">Drop files or folders here, or click Upload</div>
              </div>
            ) : filtered.length === 0 ? (
              <div className="empty">
                <div className="empty__icon"><Icon name="search" size={30} /></div>
                <div className="empty__title">No matches</div>
                <div className="empty__subtitle">Try a different search or filter</div>
                {isFiltering && (
                  <button className="btn btn--ghost empty__action" onClick={clearFilters}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              filtered.map((f) => {
                const fileInfo = getFileTypeInfo(f.name, f.isFolder)
                const iconColor = theme === 'dark' ? fileInfo.colorDark : fileInfo.colorLight
                return (
                  <div
                    key={f.key}
                    tabIndex={0}
                    data-file-key={f.key}
                    aria-label={`${f.isFolder ? 'Folder' : 'File'}: ${f.name}`}
                    onKeyDown={event => previewRowKey(event, key => {
                      if (f.isFolder) { if (key === 'Enter') setPrefix(f.key) }
                      else openPreview(f)
                    })}
                    className={`file-row${f.isFolder ? ' file-row--folder' : ' file-row--clickable'}${pinMenuKey === f.key ? ' file-row--menu-open' : ''}`}
                    onClick={() => (f.isFolder ? setPrefix(f.key) : openPreview(f))}
                  >
                    <span className="file-row__icon" style={{ color: iconColor }}>
                      <Icon name={fileInfo.iconName} size={17} color={iconColor} />
                    </span>
                    <span className="file-row__name">
                      {f.name}
                      {pinsByKey.get(f.key)?.global && (
                        <span
                          className="file-pin-badge file-pin-badge--global"
                          title={`Pinned for everyone by ${pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail}`}
                        >
                          <Avatar
                            avatar={pinsByKey.get(f.key)!.global!.userAvatar}
                            name={pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail}
                          />
                          <Icon name="pin" size={11} />
                          <span className="file-pin-badge__label">
                            {pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail.split('@')[0]}
                          </span>
                        </span>
                      )}
                      {pinsByKey.get(f.key)?.personal && (
                        <span className="file-pin-badge file-pin-badge--personal" title="Pinned for you">
                          <Icon name="pin" size={11} />
                        </span>
                      )}
                    </span>
                    <span className="file-row__size">{formatSize(f.size)}</span>
                    <span className="file-row__date">{formatDate(f.lastModified)}</span>
                    <div className="file-row__actions">
                      <div className="pin-action-wrap" onClick={(e) => e.stopPropagation()}>
                        <button
                          className={`btn btn--icon${pinsByKey.get(f.key)?.global ? ' btn--pinned-global' : pinsByKey.get(f.key)?.personal ? ' btn--pinned' : ''}`}
                          title={
                            pinsByKey.get(f.key)?.global && pinsByKey.get(f.key)?.personal
                              ? 'Pinned globally and personally'
                              : pinsByKey.get(f.key)?.global
                              ? `Pinned globally by ${pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail}`
                              : pinsByKey.get(f.key)?.personal
                              ? 'Pinned for you'
                              : 'Pin / Favorite'
                          }
                          aria-label={`Pin ${f.name}`}
                          disabled={pinningKey === f.key}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (activeDetails?.isPrivate) {
                              void handleTogglePin(f.key, 'personal', !pinsByKey.get(f.key)?.personal)
                            } else {
                              if (pinMenuKey === f.key) {
                                setPinMenuKey(null)
                              } else {
                                const rect = e.currentTarget.getBoundingClientRect()
                                const spaceBelow = window.innerHeight - rect.bottom
                                setPinMenuPlacement(spaceBelow < 170 ? 'up' : 'down')
                                setPinMenuKey(f.key)
                              }
                            }
                          }}
                        >
                          {pinningKey === f.key ? <span className="spinner spinner--sm" /> : <Icon name="pin" size={14} />}
                        </button>
                        {!activeDetails?.isPrivate && pinMenuKey === f.key && (
                          <div
                            className={`pin-popover${pinMenuPlacement === 'up' ? ' pin-popover--up' : ''}`}
                            role="menu"
                            aria-label="Pin options"
                          >
                            <button
                              type="button"
                              role="menuitemcheckbox"
                              aria-checked={!!pinsByKey.get(f.key)?.personal}
                              className="pin-popover__option"
                              onClick={() => void handleTogglePin(f.key, 'personal', !pinsByKey.get(f.key)?.personal)}
                            >
                              <div className="pin-popover__option-left">
                                <div className="pin-popover__option-title">
                                  <Icon name="pin" size={13} color="#f59e0b" />
                                  <span>Pin for me</span>
                                </div>
                                <span className="pin-popover__option-hint">Visible only in your favorites</span>
                              </div>
                              <span className={`pin-popover__status${pinsByKey.get(f.key)?.personal ? ' pin-popover__status--active' : ''}`}>
                                {pinsByKey.get(f.key)?.personal ? '✓' : ''}
                              </span>
                            </button>

                            <button
                              type="button"
                              role="menuitemcheckbox"
                              aria-checked={!!pinsByKey.get(f.key)?.global}
                              className="pin-popover__option"
                              onClick={() => void handleTogglePin(f.key, 'global', !pinsByKey.get(f.key)?.global)}
                            >
                              <div className="pin-popover__option-left">
                                <div className="pin-popover__option-title">
                                  <Icon name="pin" size={13} />
                                  <span>Pin for everyone</span>
                                </div>
                                <span className="pin-popover__option-hint">
                                  {pinsByKey.get(f.key)?.global ? (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                      Pinned by
                                      <Avatar
                                        avatar={pinsByKey.get(f.key)!.global!.userAvatar}
                                        name={pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail}
                                        className="pin-popover__avatar"
                                      />
                                      {pinsByKey.get(f.key)!.global!.userName || pinsByKey.get(f.key)!.global!.userEmail.split('@')[0]}
                                    </span>
                                  ) : (
                                    'Shows with your avatar in shared bucket'
                                  )}
                                </span>
                              </div>
                              <span className={`pin-popover__status${pinsByKey.get(f.key)?.global ? ' pin-popover__status--active' : ''}`}>
                                {pinsByKey.get(f.key)?.global ? '✓' : ''}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                      <button className="btn btn--icon" title="Details" aria-label={`Details for ${f.name}`} onClick={(e) => { e.stopPropagation(); setDetailsItem(f) }}><Icon name="info" size={14} /></button>
                      <button className="btn btn--icon" title="Share publicly" aria-label={`Share ${f.name}`} onClick={(e) => { e.stopPropagation(); setShareItem(f) }}><Icon name="link" size={14} /></button>
                      {!f.isFolder && (
                        <button
                          className="btn btn--icon"
                          title="Preview"
                          onClick={(e) => { e.stopPropagation(); openPreview(f) }}
                        >
                          <Icon name="eye" size={14} />
                        </button>
                      )}
                      {!f.isFolder && isEditableFile(f.name) && (
                        <button
                          className="btn btn--icon"
                          title="Edit file"
                          aria-label={`Edit ${f.name}`}
                          disabled={loadingEditKey === f.key}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleOpenEdit(f)
                          }}
                        >
                          {loadingEditKey === f.key ? (
                            <span className="spinner spinner--sm" />
                          ) : (
                            <Icon name="edit" size={14} />
                          )}
                        </button>
                      )}
                      <button
                        className="btn btn--icon"
                        title={f.isFolder ? 'Download folder' : 'Download'}
                        aria-label={`Download ${f.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (f.isFolder) setDownloadFolder(f)
                          else handleDownload(f.key, f.name)
                        }}
                      >
                        <Icon name="download" size={14} />
                      </button>
                      <button
                        className="btn btn--icon danger"
                        title="Delete"
                        onClick={(e) => { e.stopPropagation(); handleDelete(f.key, f.name) }}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </>
        )}
      </div>

      {showDashboard && user.role === 'admin' && <SystemDashboard onClose={() => setShowDashboard(false)} />}
      <Scratchpad key={user.id} bucket={activeBucket} locked={activeLocked} onSaved={loadFiles} onPendingChange={setScratchpadDirty} />
      {detailsItem && <ItemDetailsDialog key={detailsItem.key} bucket={activeBucket} bucketLabel={activeDetails?.label || activeBucket} item={detailsItem} onClose={() => setDetailsItem(null)} />}
      {shareItem && <ShareDialog bucket={activeBucket} item={shareItem} isPrivate={!!activeDetails?.isPrivate} onClose={() => setShareItem(null)} />}
      {downloadFolder && <FolderDownloadDialog key={activeBucket + '/' + downloadFolder.key} bucket={activeBucket} folderKey={downloadFolder.key} name={downloadFolder.name} formatSize={formatSize} onClose={() => setDownloadFolder(null)} />}

      {uploading && <UploadProgressBar progress={uploadProgress}
        onPause={() => uploadControl.current?.pause()}
        onResume={() => uploadControl.current?.resume()}
        onCancel={() => {
          setUploadProgress(current => ({ ...current, phase: 'cancelling', bytesPerSecond: 0, etaSeconds: null }))
          uploadController.current?.abort()
        }} />}


      {/* Drop Overlay */}
      {dragActive && (
        <div className="drop-overlay" onDragLeave={onDragLeave}>
          <div className="drop-overlay__content">
            <Icon name="upload" size={28} />
            Drop files or folders to upload
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && <div className={`toast toast--${toast.type}`}>{toast.message}</div>}

      {/* Preview Modal */}
      {!activeLocked && activePreview && (
        <PreviewModal
          key={`${activePreview.key}-${previewVersion}`}
          file={activePreview}
          bucket={activeBucket}
          theme={theme}
          hasPrev={previewIndex! > 0}
          hasNext={previewIndex! < previewable.length - 1}
          onClose={closePreview}
          onPrev={() => stepPreview(-1)}
          onNext={() => stepPreview(1)}
          onDownload={handleDownload}
          onEdit={!activeLocked ? (f, c) => void handleOpenEdit(f, c) : undefined}
        />
      )}

      {showNewBucket && <CreateBucketDialog canCreateShared={user.role === 'admin'} onCreate={createNewBucket} onClose={() => setShowNewBucket(false)} />}
      {passwordDialog && <BucketPasswordDialog
        mode={passwordDialog.mode}
        label={bucketDetails[passwordDialog.name]?.label || passwordDialog.name}
        onSubmit={submitBucketPassword}
        onClose={() => setPasswordDialog(null)}
      />}

      {pendingBucketDelete !== null && (
        <TextInputDialog
          title="Delete bucket"
          description={`Delete “${bucketDetails[pendingBucketDelete]?.label || pendingBucketDelete}”? Only an empty bucket can be deleted. Files, folders and any older versions must be removed first. This cannot be undone.`}
          label="Type the bucket name to confirm"
          placeholder={bucketDetails[pendingBucketDelete]?.label || pendingBucketDelete}
          confirmLabel="Delete bucket"
          icon="trash"
          danger
          validate={(name) => name === (bucketDetails[pendingBucketDelete]?.label || pendingBucketDelete) ? null : 'Enter the exact bucket name to confirm'}
          onConfirm={confirmBucketDelete}
          onClose={() => setPendingBucketDelete(null)}
        />
      )}

      {/* New folder dialog */}
      {showNewFolder && (
        <TextInputDialog
          title="New folder"
          label="Folder name"
          placeholder="Untitled folder"
          confirmLabel="Create folder"
          icon="folderPlus"
          validate={(v) => {
            if (!v) return 'Enter a folder name'
            if (/[/\\]/.test(v)) return 'Folder names cannot contain slashes'
            return null
          }}
          onConfirm={createNewFolder}
          onClose={() => setShowNewFolder(false)}
        />
      )}

      {/* New file notebook modal */}
      {showNewFile && (
        <NewFileModal
          currentFolder={prefix}
          existingNames={files.map((f) => f.name)}
          onSave={handleCreateNewFile}
          onClose={() => setShowNewFile(false)}
        />
      )}

      {/* Edit file notebook modal */}
      {editingFile && (
        <NewFileModal
          isEditMode
          initialFullName={editingFile.file.name}
          initialContent={editingFile.content}
          currentFolder={prefix}
          existingNames={files.map((f) => f.name)}
          onSave={handleSaveEditedFile}
          onClose={() => setEditingFile(null)}
        />
      )}

      {/* Delete confirmation */}
      {pendingDelete && (
        <ConfirmDialog
          title="Delete item"
          message={`Are you sure you want to delete “${pendingDelete.name}”? This action cannot be undone.`}
          confirmLabel="Delete"
          danger
          icon="trash"
          onConfirm={confirmDelete}
          onClose={() => setPendingDelete(null)}
        />
      )}

      {/* Users Modal (admin only) */}
      {showUsers && (
        <UsersModal
          currentUser={user}
          onClose={() => setShowUsers(false)}
          onToast={showToast}
        />
      )}

      {showAccount && (
        <AccountSettingsModal
          user={user}
          preferences={preferences}
          onPreferencesChange={onPreferencesChange}
          onUserUpdated={onUserUpdated}
          onClose={() => setShowAccount(false)}
        />
      )}

    </div>
  )
}
