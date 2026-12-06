// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import DataSection from '../src/components/DataSection.tsx'
import SettingsScreen from '../src/screens/SettingsScreen.tsx'
import { toCsv } from '../src/backup/csv.ts'
import { serializeBackup } from '../src/backup/export.ts'
import { parseNudgeQuiet, readNudgeQuietRaw, recordLastBackup } from '../src/backup/lastBackup.ts'
import { readSnapshot } from '../src/backup/snapshot.ts'
import { db } from '../src/db/db.ts'
import { listEntriesAsc } from '../src/db/entries.ts'
import { getSettings } from '../src/db/settings.ts'
import { toKg } from '../src/lib/units.ts'
import { data, entry, initiative, settings } from './backup-helpers.ts'

/** Blobs handed to the download path, newest last. */
let downloads: Blob[] = []
const { createObjectURL, revokeObjectURL } = URL

beforeEach(() => {
  downloads = []
  localStorage.clear()
  URL.createObjectURL = (blob: Blob) => {
    downloads.push(blob)
    return `blob:test/${downloads.length}`
  }
  URL.revokeObjectURL = () => {}
  // jsdom doesn't navigate; the anchor click is all the download path does.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL
  delete (navigator as { storage?: unknown }).storage
  vi.restoreAllMocks()
  localStorage.clear()
})

function lastDownloadText(): Promise<string> {
  const blob = downloads.at(-1)
  if (!blob) throw new Error('nothing was downloaded')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

async function seed(tables: Parameters<typeof data>[0]) {
  const d = data(tables)
  await db.entries.bulkPut(d.entries as never[])
  await db.initiatives.bulkPut(d.initiatives as never[])
  await db.settings.bulkPut(d.settings as never[])
}

function backupFile(tables: Parameters<typeof data>[0], name = 'backup.json', edit?: (text: string) => string) {
  const { text } = serializeBackup(data(tables), new Date(2026, 6, 15, 18, 4), 'test')
  return new File([edit ? edit(text) : text], name, { type: 'application/json' })
}

async function pickFile(file: File) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  return screen.findByRole('dialog', { name: 'Restore from backup' })
}

const DEVICE = {
  entries: [entry('2026-07-10', 182.4, 5), entry('2026-07-11', 182.0, 5)],
  initiatives: [initiative('cut', 'Cut', '2026-03-01', null, 5)],
  settings: [settings({ smoothing: 'ema' }, 5)],
}

describe('Settings → Data', () => {
  it('sits in Settings between Initiatives and About', async () => {
    render(<SettingsScreen />)
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((h) => h.textContent)
    expect(headings.indexOf('Data')).toBe(headings.indexOf('About') - 1)
  })

  it('backs up, records the marker, and the file restores the device exactly', async () => {
    await seed(DEVICE)
    const before = await readSnapshot()
    render(<DataSection unit="lb" />)
    screen.getByText('Not backed up on this device yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Back up' }))
    const sheet = await screen.findByRole('dialog', { name: 'Back up' })
    await within(sheet).findByText('Ready: 2 entries · 1 initiative · settings')
    within(sheet).getByText('Checked: restoring this file brings back everything on this device.')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Download' }))

    // Download can't confirm the save, so the marker says "started".
    await screen.findByText('Last backup started today · no changes since')
    expect(screen.queryByRole('dialog')).toBeNull()

    // Wipe the device and restore the downloaded file through the UI.
    const text = await lastDownloadText()
    await Promise.all(db.tables.map((t) => t.clear()))
    const preview = await pickFile(new File([text], 'everyday-fitness-backup.json'))
    await within(preview).findByText('Backup from', { exact: false })
    fireEvent.click(await within(preview).findByRole('button', { name: 'Restore 4 changes' }))
    await within(preview).findByText('Restored 4 changes.')
    expect(await readSnapshot()).toEqual(before)
    // The restored data is in a file the user has, so the reminder's clock restarts.
    expect(parseNudgeQuiet(readNudgeQuietRaw())).toBeGreaterThan(Date.now() - 60_000)
    // The live preview re-plans to zero changes after the write; Done keeps the written count.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    within(preview).getByText('Restored 4 changes.')
  })

  it('shows changed values, offers a backup first, and keeps newer local entries', async () => {
    await seed({ entries: [entry('2026-07-11', 182.0, 5), entry('2026-07-12', 181.0, 9)] })
    render(<DataSection unit="lb" />)
    const preview = await pickFile(
      backupFile({
        entries: [entry('2026-07-10', 182.4, 7), entry('2026-07-11', 181.6, 7), entry('2026-07-12', 180.0, 7)],
      }),
    )
    await within(preview).findByText('1 added · 1 changed · 1 kept (newer here)')
    within(preview).getByText('1 entry on this device will change to the backup’s values')
    within(preview).getByText('182 → 181.6 lb')
    within(preview).getByText('Nothing on this device will be removed.')

    // "Back up this device first" opens the Back up sheet on top of the preview.
    fireEvent.click(within(preview).getByRole('button', { name: 'Back up this device first' }))
    const sheet = await screen.findByRole('dialog', { name: 'Back up' })
    await within(sheet).findByText('Ready: 2 entries · 0 initiatives')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Back up' })).toBeNull())
    expect(JSON.parse(await lastDownloadText()).counts.entries).toBe(2)

    fireEvent.click(within(preview).getByRole('button', { name: 'Restore 2 changes' }))
    await within(preview).findByText('Restored 2 changes.')
    expect((await listEntriesAsc()).map((e) => [e.date, e.entered?.value])).toEqual([
      ['2026-07-10', 182.4],
      ['2026-07-11', 181.6],
      ['2026-07-12', 181.0],
    ])
  })

  it('lets the user keep this device’s settings over the backup’s newer ones', async () => {
    await seed({ settings: [settings({ displayUnit: 'kg', smoothing: 'ema' }, 5)] })
    render(<DataSection unit="kg" />)
    const preview = await pickFile(
      backupFile({ entries: [entry('2026-07-10', 182.4, 7)], settings: [settings({}, 7)] }),
    )
    const useBackup = await within(preview).findByRole('radio', { name: /^Use the backup’s: lb · 7d avg/ })
    expect((useBackup as HTMLInputElement).checked).toBe(true) // newer wins by default
    within(preview).getByRole('button', { name: 'Back up this device first' })

    fireEvent.click(within(preview).getByRole('radio', { name: /^Keep this device’s: kg · EMA/ }))
    // Keeping local settings leaves only the added entry, which can't lose anything.
    const restoreButton = await within(preview).findByRole('button', { name: 'Restore 1 change' })
    expect(within(preview).queryByRole('button', { name: 'Back up this device first' })).toBeNull()
    fireEvent.click(restoreButton)
    await within(preview).findByText('Restored 1 change.')
    expect(await getSettings()).toMatchObject({ displayUnit: 'kg', smoothing: 'ema' })
    expect(await db.entries.count()).toBe(1)
  })

  it('lists a skipped initiative and still restores the entries', async () => {
    await seed({ initiatives: [initiative('mine', 'Cut 2026', '2026-01-03', null, 5)] })
    render(<DataSection unit="lb" />)
    const preview = await pickFile(
      backupFile({
        entries: [entry('2026-01-10', 190, 3)],
        initiatives: [initiative('theirs', 'Cut', '2026-01-05', null, 3)],
      }),
    )
    await within(preview).findByText(
      'Skipped ‘Cut’ (2026-01-05 → ongoing): overlaps ‘Cut 2026’ (2026-01-03 → ongoing) on this device.',
    )
    fireEvent.click(within(preview).getByRole('button', { name: 'Restore 1 change' }))
    await within(preview).findByText('Restored 1 change.')
    expect((await db.initiatives.toArray()).map((i) => i.id)).toEqual(['mine'])
    expect(await db.entries.count()).toBe(1)
  })

  it('requires confirmation before restoring a file changed after export', async () => {
    render(<DataSection unit="lb" />)
    const preview = await pickFile(
      // Hand-edited in a text editor: a valid record, but the checksum no longer matches.
      backupFile({ entries: [entry('2026-07-10', 182.4, 7)] }, 'edited.json', (text) => {
        const file = JSON.parse(text)
        file.data.entries[0].entered.value = 182.5
        file.data.entries[0].weightKg = toKg({ value: 182.5, unit: 'lb' })
        return JSON.stringify(file)
      }),
    )
    await within(preview).findByText(/This file was changed after it was exported/)
    const restoreButton = within(preview).getByRole('button', { name: 'Restore 1 change' })
    expect((restoreButton as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(preview).getByLabelText('Restore it anyway'))
    expect((restoreButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(restoreButton)
    await within(preview).findByText('Restored 1 change.')
    expect((await listEntriesAsc())[0].entered?.value).toBe(182.5)
  })

  it('says so when the device already has everything', async () => {
    await seed(DEVICE)
    render(<DataSection unit="lb" />)
    const preview = await pickFile(backupFile(DEVICE))
    await within(preview).findByText('This device already has everything in this backup.')
    expect(within(preview).queryByRole('button', { name: /^Restore/ })).toBeNull()
    fireEvent.click(within(preview).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('rejects a file that isn’t a backup without opening a preview', async () => {
    render(<DataSection unit="lb" />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['{"hello":1}'], 'notes.json')] } })
    await screen.findByText('Couldn’t restore notes.json: This isn’t an Everyday Fitness backup.')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('exports a CSV in the display unit, labelled as not a backup', async () => {
    await seed({ ...DEVICE, settings: [settings({ displayUnit: 'kg' }, 5)] })
    render(<DataSection unit="kg" />)
    fireEvent.click(screen.getByRole('button', { name: 'Export spreadsheet (CSV)' }))
    const sheet = await screen.findByRole('dialog', { name: 'Export spreadsheet' })
    await within(sheet).findByText('Ready: 2 entries in kg')
    within(sheet).getByText('A spreadsheet can’t be restored. Use Back up for that.')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await lastDownloadText()).toBe(toCsv(await listEntriesAsc(), 'kg'))
    expect(localStorage.length).toBe(0) // a spreadsheet isn't a backup
  })

  it('counts entries changed since the last backup', async () => {
    const at = Date.now() - 3 * 86_400_000
    recordLastBackup({ at, method: 'save-picker', confirmed: true })
    await seed({
      entries: [entry('2026-07-10', 182.4, at - 1), entry('2026-07-11', 182.0, at + 1), entry('2026-07-12', 181.6, at + 2)],
    })
    render(<DataSection unit="lb" />)
    await screen.findByText('Last backup: 3 days ago · 2 entries changed since')
  })

  it('reports whether storage is protected, when the browser can say', async () => {
    Object.defineProperty(navigator, 'storage', {
      value: { persisted: async () => false },
      configurable: true,
    })
    render(<DataSection unit="lb" />)
    await screen.findByText('Your browser may clear this data. Back up regularly.')
  })
})
