import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { commitRestore, PlanChangedError, previewRestore } from '../backup/commit.ts'
import { quietBackupNudge } from '../backup/lastBackup.ts'
import type { IncomingBackup } from '../backup/parse.ts'
import {
  choiceKey,
  type Choice,
  type Choices,
  type ImportPlan,
  type PlannedRecord,
  type TableSummary,
} from '../backup/plan.ts'
import { formatSpan } from '../db/initiatives.ts'
import { DEFAULT_SETTINGS } from '../db/settings.ts'
import type { Entry, Initiative, Settings, SmoothingMode, Unit } from '../db/types.ts'
import { clampMinSpanPct } from '../lib/chartDomain.ts'
import { dayToLocalDate, daysAgoLabel, formatLocalDay } from '../lib/dates.ts'
import { displayWeight } from '../lib/units.ts'

interface RestorePreviewProps {
  backup: IncomingBackup
  unit: Unit
  onBackUpFirst: () => void
  onClose: () => void
}

type Phase =
  | { kind: 'review'; notice?: string }
  | { kind: 'restoring' }
  | { kind: 'done'; plan: ImportPlan }
  | { kind: 'failed'; message: string }

const SMOOTHING_LABELS: Record<SmoothingMode, string> = { ma7: '7d avg', ema: 'EMA', off: 'no smoothing' }

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function shortDay(day: string): string {
  return dayToLocalDate(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function sourceLine(backup: IncomingBackup): string {
  const at = backup.source.exportedAt ? new Date(backup.source.exportedAt) : null
  if (!at || Number.isNaN(at.getTime())) return `From ${backup.source.fileName}`
  const when = at.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `Backup from ${when} (${daysAgoLabel(formatLocalDay(at))})`
}

/** "lb · EMA · chart 7%", with the app's defaults for fields an old row lacks. */
function describeSettings(raw: unknown): string {
  const s = { ...DEFAULT_SETTINGS, ...(raw as Partial<Settings>) }
  return `${s.displayUnit} · ${SMOOTHING_LABELS[s.smoothing] ?? s.smoothing} · chart ${clampMinSpanPct(s.chartMinSpanPct)}%`
}

/** One summary row, e.g. "12 added · 3 changed · 199 already here". The row label names the table. */
function summaryParts(s: TableSummary): string {
  const parts = [
    s.insert > 0 && `${s.insert} added`,
    s.update > 0 && `${s.update} changed`,
    s.unchanged + s.duplicate > 0 && `${s.unchanged + s.duplicate} already here`,
    s.keepLocal > 0 && `${s.keepLocal} kept (newer here)`,
  ].filter(Boolean)
  return parts.join(' · ')
}

export default function RestorePreview({ backup, unit, onBackUpFirst, onClose }: RestorePreviewProps) {
  const [choices, setChoices] = useState<Choices>({})
  const [integrityConfirmed, setIntegrityConfirmed] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'review' })
  // Live: the preview follows this device's data while it's open.
  const plan = useLiveQuery(() => previewRestore(backup, choices), [backup, choices])

  const { integrity } = backup.source
  const needsIntegrityConfirm = integrity !== 'verified'
  const busy = phase.kind === 'restoring'

  const restore = () => {
    if (!plan) return
    setPhase({ kind: 'restoring' })
    commitRestore(backup, plan, choices).then(
      (written) => {
        // This device's data is now in a file the user has: restart the reminder's clock.
        quietBackupNudge()
        setPhase({ kind: 'done', plan: written })
      },
      (err: unknown) => {
        if (err instanceof PlanChangedError) setPhase({ kind: 'review', notice: err.message })
        else setPhase({ kind: 'failed', message: err instanceof Error ? err.message : String(err) })
      },
    )
  }

  const choose = (key: string, choice: Choice) => setChoices((c) => ({ ...c, [key]: choice }))

  return (
    <div className="sheet-overlay" onClick={busy ? undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Restore from backup"
        className="sheet sheet--scroll"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="sheet-title">Restore from backup</h2>
        {phase.kind === 'done' ? (
          <Done plan={phase.plan} onClose={onClose} />
        ) : phase.kind === 'failed' ? (
          <>
            <p className="input-error" role="alert">
              Restore failed: {phase.message}. Nothing on this device was changed.
            </p>
            <div className="sheet-actions">
              <button type="button" className="secondary-button" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : !plan ? (
          <p className="sheet-note">Checking…</p>
        ) : (
          <>
            <div className="sheet-body">
              <p className="sheet-note">{sourceLine(backup)}</p>
              {phase.kind === 'review' && phase.notice && (
                <p className="sheet-warning" role="alert">
                  {phase.notice}
                </p>
              )}
              <PlanDetails plan={plan} backup={backup} unit={unit} onChoose={choose} />
              {needsIntegrityConfirm && plan.changeCount > 0 && (
                <div className="sheet-warning">
                  <p>
                    {integrity === 'mismatch'
                      ? 'This file was changed after it was exported. If you didn’t edit it yourself, it may be damaged.'
                      : 'This file has no checksum, so it can’t be checked for damage.'}
                  </p>
                  <label className="form-check">
                    <input
                      type="checkbox"
                      checked={integrityConfirmed}
                      onChange={(e) => setIntegrityConfirmed(e.target.checked)}
                    />
                    <span>Restore it anyway</span>
                  </label>
                </div>
              )}
            </div>
            {plan.changeCount === 0 ? (
              <>
                <p className="sheet-summary">This device already has everything in this backup.</p>
                <div className="sheet-actions">
                  <button type="button" className="secondary-button" onClick={onClose}>
                    Done
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="sheet-note">Nothing on this device will be removed.</p>
                <div className="sheet-actions">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy || (needsIntegrityConfirm && !integrityConfirmed)}
                    onClick={restore}
                  >
                    {busy ? 'Restoring…' : `Restore ${plural(plan.changeCount, 'change', 'changes')}`}
                  </button>
                  {plan.replaced.length > 0 && (
                    <button type="button" className="secondary-button" disabled={busy} onClick={onBackUpFirst}>
                      Back up this device first
                    </button>
                  )}
                  <button type="button" className="cancel-button" disabled={busy} onClick={onClose}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function PlanDetails({
  plan,
  backup,
  unit,
  onChoose,
}: {
  plan: ImportPlan
  backup: IncomingBackup
  unit: Unit
  onChoose: (key: string, choice: Choice) => void
}) {
  const byTable = (table: PlannedRecord['table'], action: PlannedRecord['action']) =>
    plan.records.filter((r) => r.table === table && r.action === action)
  const replacedEntries = byTable('entries', 'update')
  const changedInitiatives = byTable('initiatives', 'update')
  const conflicts = byTable('initiatives', 'conflict')
  const insertedSettings = byTable('settings', 'insert')
  const acceptedFromBackup = new Set(
    plan.records.filter((r) => r.action === 'insert' || r.action === 'update').map((r) => r.incoming),
  )
  const entriesLine = summaryParts(plan.summary.entries)
  const initiativesLine = summaryParts(plan.summary.initiatives)

  return (
    <>
      <dl className="restore-summary">
        <dt>Entries</dt>
        <dd>{entriesLine || (backup.tables.entries.length === 0 ? 'none in this backup' : '—')}</dd>
        {backup.tables.initiatives.length > 0 && (
          <>
            <dt>Initiatives</dt>
            <dd>
              {[
                initiativesLine,
                conflicts.length > 0 && `${conflicts.length} skipped`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </dd>
          </>
        )}
        {insertedSettings.length > 0 && (
          <>
            <dt>Settings</dt>
            <dd>from the backup ({describeSettings(insertedSettings[0].incoming)})</dd>
          </>
        )}
      </dl>

      {replacedEntries.length > 0 && (
        <details className="restore-changes" open={replacedEntries.length <= 5}>
          <summary>
            {plural(replacedEntries.length, 'entry', 'entries')} on this device will change to the
            backup’s values
          </summary>
          <ul>
            {replacedEntries.map((r) => (
              <li key={r.key}>
                <span>{shortDay(r.key)}</span>
                <span className="restore-values">
                  {displayWeight(r.local as Entry, unit)} → {displayWeight(r.incoming as Entry, unit)} {unit}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {changedInitiatives.length > 0 && (
        <ul className="restore-notes">
          {changedInitiatives.map((r) => (
            <li key={r.key}>
              ‘{(r.local as Initiative).name}’ changes to the backup’s version (
              {formatSpan(r.incoming as Initiative)}).
            </li>
          ))}
        </ul>
      )}

      {conflicts.length > 0 && (
        <ul className="restore-notes">
          {conflicts.map((r) => {
            const skipped = r.incoming as Initiative
            const other = r.conflictWith as Initiative
            const where = acceptedFromBackup.has(r.conflictWith) ? 'from this backup' : 'on this device'
            return (
              <li key={r.key}>
                Skipped ‘{skipped.name}’ ({formatSpan(skipped)}): overlaps ‘{other.name}’ ({formatSpan(other)}){' '}
                {where}.
              </li>
            )
          })}
        </ul>
      )}

      {plan.choicePoints.map((point) => {
        const key = choiceKey(point.table, point.key)
        return (
          <fieldset key={key} className="restore-choice">
            <legend>Settings differ</legend>
            <label className="form-check">
              <input
                type="radio"
                name={key}
                checked={point.selected === 'local'}
                onChange={() => onChoose(key, 'local')}
              />
              <span>Keep this device’s: {describeSettings(point.local)}</span>
            </label>
            <label className="form-check">
              <input
                type="radio"
                name={key}
                checked={point.selected === 'backup'}
                onChange={() => onChoose(key, 'backup')}
              />
              <span>Use the backup’s: {describeSettings(point.incoming)}</span>
            </label>
          </fieldset>
        )
      })}

      {backup.invalid.length > 0 && (
        <details className="restore-changes">
          <summary>
            {plural(backup.invalid.length, 'record', 'records')} in this file can’t be restored
          </summary>
          <ul>
            {backup.invalid.map((bad, i) => (
              <li key={i}>
                {bad.table} {bad.key ?? (bad.position ? `#${bad.position}` : '')}: {bad.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {plan.futureStamped.length > 0 && (
        <p className="sheet-note">
          {plural(plan.futureStamped.length, 'record carries', 'records carry')} a timestamp in the future
          (a device clock set ahead), so {plan.futureStamped.length === 1 ? 'it' : 'they'} will win later
          restores.
        </p>
      )}
    </>
  )
}

function Done({ plan, onClose }: { plan: ImportPlan; onClose: () => void }) {
  const s = plan.summary
  const lines = [
    s.entries.insert > 0 && `${plural(s.entries.insert, 'entry', 'entries')} added`,
    s.entries.update > 0 && `${plural(s.entries.update, 'entry', 'entries')} updated`,
    s.initiatives.insert > 0 && `${plural(s.initiatives.insert, 'initiative', 'initiatives')} added`,
    s.initiatives.update > 0 && `${plural(s.initiatives.update, 'initiative', 'initiatives')} updated`,
    s.settings.insert + s.settings.update > 0 && 'settings restored',
  ].filter(Boolean)
  return (
    <>
      <div className="sheet-body" role="status">
        <p className="sheet-summary">Restored {plural(plan.changeCount, 'change', 'changes')}.</p>
        <p className="sheet-note">{lines.join(' · ')}</p>
      </div>
      <div className="sheet-actions">
        <button type="button" className="primary-button" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  )
}
