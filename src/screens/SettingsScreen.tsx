import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import AboutDialog from '../components/AboutDialog.tsx'
import ConfirmDialog from '../components/ConfirmDialog.tsx'
import DataSection from '../components/DataSection.tsx'
import InfoTip from '../components/InfoTip.tsx'
import InitiativeForm from '../components/InitiativeForm.tsx'
import SmoothingToggle from '../components/SmoothingToggle.tsx'
import {
  create,
  endCurrentAndCreate,
  formatSpan,
  list as listInitiatives,
  remove,
  update,
  type InitiativeInput,
} from '../db/initiatives.ts'
import { latestEntry } from '../db/entries.ts'
import { getSettings, updateSettings } from '../db/settings.ts'
import type { DayString, Initiative, Unit } from '../db/types.ts'
import { MIN_SPAN_PCT, clampMinSpanPct } from '../lib/chartDomain.ts'
import { formatDayLong } from '../lib/dates.ts'
import { displayWeight, fromKg } from '../lib/units.ts'

const UNITS: { key: Unit; label: string }[] = [
  { key: 'lb', label: 'Pounds (lb)' },
  { key: 'kg', label: 'Kilograms (kg)' },
]

/** The end-current prompt, pending the user's confirmation. */
interface PendingEnd {
  current: Initiative
  endOn: DayString
  input: InitiativeInput
}

export default function SettingsScreen() {
  const settings = useLiveQuery(getSettings, [])
  const initiatives = useLiveQuery(listInitiatives, [])
  const latest = useLiveQuery(latestEntry, [])
  const unit: Unit = settings?.displayUnit ?? 'lb'
  const minSpanPct = clampMinSpanPct(settings?.chartMinSpanPct)
  // Translate the % into the user's own scale, e.g. "≈ 11 lb", when we have a weight.
  const minSpanAbs = latest ? (fromKg(latest.weightKg, unit) * minSpanPct) / 100 : null
  const minSpanText =
    `${minSpanPct}% of body weight` +
    (minSpanAbs !== null ? ` · ≈ ${minSpanAbs < 10 ? minSpanAbs.toFixed(1) : Math.round(minSpanAbs)} ${unit}` : '')

  // 'new' opens an empty form; an Initiative opens it prefilled for editing.
  const [editing, setEditing] = useState<'new' | Initiative | null>(null)
  const [deleting, setDeleting] = useState<Initiative | null>(null)
  const [pendingEnd, setPendingEnd] = useState<PendingEnd | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)

  const closeForm = () => {
    setEditing(null)
    setPendingEnd(null)
  }

  return (
    <main className="screen">
      <h1>Settings</h1>

      <section className="settings-section">
        <h2 className="settings-heading">Units</h2>
        <div className="unit-radios" role="radiogroup" aria-label="Display unit">
          {UNITS.map(({ key, label }) => (
            <label key={key} className="form-check">
              <input
                type="radio"
                name="displayUnit"
                checked={unit === key}
                onChange={() => void updateSettings({ displayUnit: key })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h2 className="settings-heading">
          Smoothing
          <InfoTip label="About trend lines" title="Trend lines">
            <p>
              <strong>7d avg</strong> is the mean of your entries over the trailing 7 calendar
              days.
            </p>
            <p>
              <strong>EMA</strong> (exponential moving average) moves only a tenth of the way
              toward each day&apos;s entry, so a single high or low day barely shifts it. It also
              learns your recent rate of change, so during a steady cut or bulk it trails your actual
              trend by about 4 days (the 7d avg trails by 3). When your weight levels off, it dips
              slightly below it (under a quarter pound, or 0.1 kg, at a typical 1–1.5 lb a week),
              deepest about two weeks in, and settles in about three weeks.
            </p>
            <p>
              <strong>Off</strong> shows your raw logged weights with no smoothing.
            </p>
          </InfoTip>
        </h2>
        <SmoothingToggle
          value={settings?.smoothing ?? 'ma7'}
          onChange={(next) => void updateSettings({ smoothing: next })}
        />
      </section>

      <section className="settings-section">
        <h2 className="settings-heading">
          Chart scale
          <InfoTip label="About chart scale" title="Chart scale">
            <p>
              The smallest weight range the dashboard chart will show. A wider range keeps
              normal day-to-day swings looking small; a narrower one zooms in on detail.
            </p>
            <p>
              The chart still zooms out further when your data or goal needs more room.
            </p>
          </InfoTip>
        </h2>
        <div className="range-setting">
          <div className="range-setting-row">
            <label htmlFor="chart-min-span">Minimum range</label>
            <output htmlFor="chart-min-span" className="range-setting-value">
              {minSpanText}
            </output>
          </div>
          <input
            id="chart-min-span"
            type="range"
            min={MIN_SPAN_PCT.min}
            max={MIN_SPAN_PCT.max}
            step={1}
            value={minSpanPct}
            aria-valuetext={minSpanText}
            onChange={(e) => void updateSettings({ chartMinSpanPct: Number(e.target.value) })}
          />
          <div className="range-setting-ends" aria-hidden="true">
            <span>Zoomed in</span>
            <span>Zoomed out</span>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2 className="settings-heading">
          Initiatives
          <InfoTip label="About initiatives" title="Initiatives">
            <p>
              Group weigh-ins into named periods — a cut, a bulk — and set an optional goal.
            </p>
          </InfoTip>
        </h2>
        {initiatives?.length === 0 && (
          <p className="settings-hint">
            Group weigh-ins into named periods — a cut, a bulk — and set an optional goal.
          </p>
        )}
        <ul className="initiative-list">
          {(initiatives ?? []).map((i) => (
            <li key={i.id}>
              <button type="button" className="history-row" onClick={() => setEditing(i)}>
                <span className="initiative-name">{i.name}</span>
                <span className="initiative-span">{formatSpan(i)}</span>
                {i.goal && (
                  <span className="initiative-goal">
                    →{' '}
                    {displayWeight(
                      { weightKg: i.goal.targetWeightKg, entered: i.goal.targetEntered },
                      unit,
                    )}{' '}
                    {unit}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="add-button" onClick={() => setEditing('new')}>
          New initiative
        </button>
      </section>

      <DataSection unit={unit} />

      <section className="settings-section">
        <h2 className="settings-heading">About</h2>
        <button type="button" className="history-row" onClick={() => setAboutOpen(true)}>
          About this app
        </button>
      </section>

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {editing !== null && (
        <InitiativeForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? undefined : editing}
          initiatives={initiatives ?? []}
          unit={unit}
          onSave={(input) => {
            const write =
              editing === 'new' ? create(input) : update(editing.id, input)
            void write.then(closeForm)
          }}
          onEndCurrentAndSave={(current, endOn, input) =>
            setPendingEnd({ current, endOn, input })
          }
          onDelete={editing === 'new' ? undefined : () => setDeleting(editing)}
          onCancel={closeForm}
        />
      )}

      <ConfirmDialog
        open={pendingEnd !== null}
        title={pendingEnd ? `End ‘${pendingEnd.current.name}’ on ${formatDayLong(pendingEnd.endOn)}?` : ''}
        body="Only one initiative can be ongoing. Ending it makes room for the new one."
        confirmLabel="End & create"
        onConfirm={() => {
          if (!pendingEnd) return
          void endCurrentAndCreate(pendingEnd.current.id, pendingEnd.endOn, pendingEnd.input).then(
            closeForm,
          )
        }}
        onCancel={() => setPendingEnd(null)}
      />

      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete ‘${deleting.name}’?` : ''}
        body="Your entries are not deleted."
        onConfirm={() => {
          if (!deleting) return
          void remove(deleting.id).then(() => {
            setDeleting(null)
            closeForm()
          })
        }}
        onCancel={() => setDeleting(null)}
      />
    </main>
  )
}
