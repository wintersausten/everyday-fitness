/**
 * Getting a file onto the user's disk, and reading one back (BACKUP.md §10).
 * Methods are feature-detected, never user-agent sniffed, with one exception:
 * an iOS home-screen app (navigator.standalone) never uses the download path,
 * because a known WebKit bug leaves the app stuck after a blob download.
 *
 * Every delivery call must run synchronously inside the click handler with a
 * prepared File: the save picker and the share sheet both need a fresh user
 * gesture, which async work before the call can use up.
 */
import type { DeliveryMethod } from '../backup/lastBackup.ts'

export type { DeliveryMethod }

export type DeliveryOutcome = { method: DeliveryMethod; confirmed: boolean } | 'cancelled'

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<{
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>
  }>
}

function isIosHomeScreenApp(): boolean {
  return (navigator as { standalone?: boolean }).standalone === true
}

/** Delivery methods this browser supports for `file`, best first. */
export function availableMethods(file: File): DeliveryMethod[] {
  const methods: DeliveryMethod[] = []
  if (typeof (window as SaveFilePickerWindow).showSaveFilePicker === 'function') methods.push('save-picker')
  try {
    if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) methods.push('share')
  } catch {
    // canShare throws for unsupported file types in some browsers.
  }
  if (!isIosHomeScreenApp()) methods.push('download')
  return methods
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot) : ''
}

/** Hand `file` to the user via `method`. Resolves 'cancelled' if they backed out. */
export async function deliverFile(file: File, method: DeliveryMethod): Promise<DeliveryOutcome> {
  try {
    if (method === 'save-picker') {
      const picker = (window as SaveFilePickerWindow).showSaveFilePicker!
      const handle = await picker({
        suggestedName: file.name,
        types: [{ description: file.name, accept: { [file.type || 'application/octet-stream']: [extensionOf(file.name)] } }],
      })
      const writable = await handle.createWritable()
      await writable.write(file)
      await writable.close() // resolves once the file is on disk
      return { method, confirmed: true }
    }
    if (method === 'share') {
      await navigator.share({ files: [file], title: file.name })
      return { method, confirmed: true }
    }
  } catch (err) {
    if (isAbort(err)) return 'cancelled'
    throw err
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  // Revoking immediately breaks some Firefox and Safari downloads.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return { method: 'download', confirmed: false }
}

/** Button label for each method. */
export function methodLabel(method: DeliveryMethod): string {
  switch (method) {
    case 'save-picker':
      return 'Save file…'
    case 'share':
      return 'Save or share…'
    case 'download':
      return 'Download'
  }
}
