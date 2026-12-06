/**
 * Device-local "Last backup" marker (BACKUP.md §6.4, §10.4). Lives in
 * localStorage, like the welcome flag: it's state about this device, not
 * weight data, it must never travel inside a backup, and keeping it out of
 * IndexedDB means no schema change. Losing it only resets the reminder.
 */
export type DeliveryMethod = 'save-picker' | 'share' | 'download'

export interface LastBackup {
  /** Epoch ms when the file was handed off. */
  at: number
  method: DeliveryMethod
  /** The platform confirmed the write (save picker) or the hand-off (share). */
  confirmed: boolean
}

const KEY = 'everyday-fitness:lastBackup:v1'
/** When the backup reminder was last quieted: "Not now", or a completed restore. */
const QUIET_KEY = 'everyday-fitness:backupNudgeQuiet:v1'
const METHODS: readonly DeliveryMethod[] = ['save-picker', 'share', 'download']
const listeners = new Set<() => void>()

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null // some browsers throw on access when storage is disabled
  }
}

/** Raw stored string — a stable value for useSyncExternalStore. */
export function readLastBackupRaw(): string | null {
  try {
    return storage()?.getItem(KEY) ?? null
  } catch {
    return null
  }
}

/** Defensive parse: anything malformed reads as "never backed up". */
export function parseLastBackup(raw: string | null): LastBackup | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<LastBackup>
    if (typeof v.at !== 'number' || !Number.isFinite(v.at)) return null
    return {
      at: v.at,
      method: METHODS.includes(v.method as DeliveryMethod) ? (v.method as DeliveryMethod) : 'download',
      confirmed: v.confirmed === true,
    }
  } catch {
    return null
  }
}

export function readLastBackup(): LastBackup | null {
  return parseLastBackup(readLastBackupRaw())
}

function notify(): void {
  for (const listener of listeners) listener()
}

export function recordLastBackup(backup: LastBackup): void {
  try {
    storage()?.setItem(KEY, JSON.stringify(backup))
  } catch {
    // Quota or disabled storage: the backup itself still happened.
  }
  notify()
}

/** Delete all clears this too: a wiped device has no backup to speak of. */
export function clearLastBackup(): void {
  try {
    storage()?.removeItem(KEY)
    storage()?.removeItem(QUIET_KEY)
  } catch {
    // ignore
  }
  notify()
}

/** Raw stored string, for useSyncExternalStore. */
export function readNudgeQuietRaw(): string | null {
  try {
    return storage()?.getItem(QUIET_KEY) ?? null
  } catch {
    return null
  }
}

export function parseNudgeQuiet(raw: string | null): number | undefined {
  const at = raw === null || raw.trim() === '' ? NaN : Number(raw)
  return Number.isFinite(at) ? at : undefined
}

/** Restart the reminder's clock: after "Not now", or once a restore completes. */
export function quietBackupNudge(at: number = Date.now()): void {
  try {
    storage()?.setItem(QUIET_KEY, String(at))
  } catch {
    // The reminder just comes back sooner.
  }
  notify()
}

/** For useSyncExternalStore: this tab's writes (marker and reminder), plus other tabs via the storage event. */
export function subscribeLastBackup(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === QUIET_KEY || e.key === null) listener()
  }
  globalThis.addEventListener?.('storage', onStorage)
  return () => {
    listeners.delete(listener)
    globalThis.removeEventListener?.('storage', onStorage)
  }
}
