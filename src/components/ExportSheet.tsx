import { useEffect, useState } from 'react'
import { availableMethods, deliverFile, methodLabel, type DeliveryOutcome } from '../lib/files.ts'

export interface PreparedExport {
  file: File
  /** What's in the file, e.g. "214 entries · 3 initiatives · settings". */
  summary: string
  /** Shown under the summary: the self-check result, or a caveat. */
  note: string
  /** Records that won't be in the file. Saving is still allowed ("Save anyway"). */
  problems?: string[]
}

interface ExportSheetProps {
  title: string
  /** Must be a stable function (module-level): it runs once when the sheet opens. */
  prepare: () => Promise<PreparedExport>
  onDelivered: (outcome: Exclude<DeliveryOutcome, 'cancelled'>) => void
  onClose: () => void
}

type State =
  | { status: 'preparing' }
  | { status: 'ready'; prepared: PreparedExport }
  | { status: 'failed'; message: string }

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Prepare, then deliver (BACKUP.md §10.1): the file is built and checked when
 * the sheet opens, so the Save / Share buttons call the platform APIs straight
 * from the click with a ready File — the save picker and the share sheet both
 * need a fresh user gesture.
 */
export default function ExportSheet({ title, prepare, onDelivered, onClose }: ExportSheetProps) {
  const [state, setState] = useState<State>({ status: 'preparing' })
  const [deliveryError, setDeliveryError] = useState<string>()

  useEffect(() => {
    let live = true
    prepare().then(
      (prepared) => live && setState({ status: 'ready', prepared }),
      (err: unknown) => live && setState({ status: 'failed', message: messageOf(err) }),
    )
    return () => {
      live = false
    }
  }, [prepare])

  const ready = state.status === 'ready' ? state.prepared : null
  const methods = ready ? availableMethods(ready.file) : []
  const [primary, ...others] = methods
  // At most two buttons: the best method, plus plain download when it isn't the best.
  const secondary = others.includes('download') ? 'download' : undefined
  const hasProblems = (ready?.problems?.length ?? 0) > 0

  const deliver = (method: NonNullable<typeof primary>) => {
    if (!ready) return
    setDeliveryError(undefined)
    deliverFile(ready.file, method).then(
      (outcome) => {
        if (outcome !== 'cancelled') onDelivered(outcome)
      },
      (err: unknown) => setDeliveryError(`Couldn’t save the file: ${messageOf(err)}`),
    )
  }

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="sheet-title">{title}</h2>
        <div className="sheet-body" aria-live="polite">
          {state.status === 'preparing' && <p className="sheet-note">Preparing…</p>}
          {state.status === 'failed' && (
            <p className="input-error" role="alert">
              Couldn’t prepare the file: {state.message}
            </p>
          )}
          {ready && (
            <>
              <p className="sheet-summary">{ready.summary}</p>
              {hasProblems ? (
                <div className="sheet-warning" role="alert">
                  <p>
                    {ready.problems!.length === 1 ? '1 record' : `${ready.problems!.length} records`} on
                    this device {ready.problems!.length === 1 ? 'is' : 'are'} damaged and won’t be in this
                    file:
                  </p>
                  <ul>
                    {ready.problems!.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="sheet-note">{ready.note}</p>
              )}
            </>
          )}
          {ready && methods.length === 0 && (
            <p className="input-error" role="alert">
              This browser won’t let the installed app save files, so the file can’t be saved
              here.
            </p>
          )}
          {deliveryError && (
            <p className="input-error" role="alert">
              {deliveryError}
            </p>
          )}
        </div>
        <div className="sheet-actions">
          {primary && (
            <button type="button" className="primary-button" onClick={() => deliver(primary)}>
              {hasProblems ? 'Save anyway' : methodLabel(primary)}
            </button>
          )}
          {secondary && (
            <button type="button" className="secondary-button" onClick={() => deliver(secondary)}>
              {methodLabel(secondary)}
            </button>
          )}
          <button type="button" className="cancel-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
