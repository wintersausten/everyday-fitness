// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import LogScreen from '../src/screens/LogScreen.tsx'
import { readLastBackup, recordLastBackup } from '../src/backup/lastBackup.ts'
import { db } from '../src/db/db.ts'
import { entry } from './backup-helpers.ts'

const DAY = 86_400_000
const { createObjectURL, revokeObjectURL } = URL

beforeEach(() => {
  localStorage.clear()
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => {}
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL
  vi.restoreAllMocks()
  localStorage.clear()
})

/** `n` daily entries, all created and last changed `daysAgo` days ago. */
async function seedEntries(n: number, daysAgo: number) {
  const at = Date.now() - daysAgo * DAY
  await db.entries.bulkPut(
    Array.from({ length: n }, (_, i) => entry(`2026-01-${String(i + 1).padStart(2, '0')}`, 180 + i / 10, at)),
  )
}

describe('Backup reminder on the Log screen', () => {
  it('stays hidden for a new user', async () => {
    await seedEntries(3, 2)
    render(<LogScreen />)
    await screen.findByRole('button', { name: 'Save' })
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByRole('complementary', { name: 'Backup reminder' })).toBeNull()
  })

  it('nudges a user who has never backed up, and backing up clears it', async () => {
    await seedEntries(8, 35)
    render(<LogScreen />)
    const banner = await screen.findByRole('complementary', { name: 'Backup reminder' })
    within(banner).getByText('Your 8 entries are only saved in this browser. Back up to keep a copy.')

    fireEvent.click(within(banner).getByRole('button', { name: 'Back up' }))
    const sheet = await screen.findByRole('dialog', { name: 'Back up' })
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Download' }))

    await screen.findByRole('button', { name: 'Save' })
    expect(readLastBackup()).toMatchObject({ method: 'download', confirmed: false })
    expect(screen.queryByRole('complementary', { name: 'Backup reminder' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows how stale the backup is, and "Not now" hides it', async () => {
    recordLastBackup({ at: Date.now() - 40 * DAY, method: 'share', confirmed: true })
    await seedEntries(9, 3)
    render(<LogScreen />)
    const banner = await screen.findByRole('complementary', { name: 'Backup reminder' })
    within(banner).getByText('Last backup 40 days ago · 9 entries changed since.')

    fireEvent.click(within(banner).getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('complementary', { name: 'Backup reminder' })).toBeNull()
    expect(readLastBackup()?.confirmed).toBe(true) // "Not now" isn't a backup
  })
})
