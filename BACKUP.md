# Backup, Restore & CSV Export — Design

**Status:** accepted. Scope in §1, decisions in §14. This replaces SPEC.md §6
and slice 7 of the build order.

Export by itself is read-only. It can't corrupt the database. Data gets lost
around it: a backup that looks fine but can't be restored, a restore that
overwrites good data, a format change that makes old files unreadable, or a user
who never backed up at all. So this document designs **backup and restore as one
system**. CSV is a separate, simpler export (§11).

---

## 1. User stories and scope

### 1.1 How it works for the user
The user sees the words **Back up**, **Restore from backup** and **Export
spreadsheet (CSV)**. The code and the technical sections below say export and
import.

**Back up (on the phone):**
Settings → Data → **Back up** → "Ready: 214 entries · 3 initiatives · settings ✓"
→ **Save** → the iOS share sheet opens → Save to Files (iCloud Drive), AirDrop or
Mail → Settings now says "Last backup: today".

**Restore (on a new phone):**
Add to Home Screen → Settings → Data → **Restore from backup** → pick the file →
"Backup from Dec 1 (4 days ago). Adds 214 entries, 3 initiatives and settings.
Nothing on this phone will be removed." → **Restore** → the dashboard looks like
it did before.

### 1.2 Limits that come with having no server
- A backup is only as recent as the last manual save. Lose the phone three
  weeks after a backup and those three weeks are gone.
- The app can't choose where the file goes or check that it's still there. The
  user's own storage (iCloud Drive, Google Drive, email) is where the backup
  actually lives.
- Backups move data between devices. They don't keep two devices in sync.

### 1.3 Scenarios and scope

| # | Scenario | What triggers it | State of the device receiving the restore | Scope |
|---|---|---|---|---|
| 1 | **Routine backup** | A reminder, or just remembering | n/a | **Core** |
| 2 | **Restore after loss** | Phone lost or broken; browser data wiped (clearing history, deleting the home-screen app, or Safari clearing a non-installed site after 7 days unused) | Empty, or *nearly* empty because they logged today before remembering | **Core** |
| 3 | **Planned move** | New phone, different browser, phone → laptop | Empty or nearly empty | **Core** |
| 4 | **Recover a mistake** | Deleted an entry or initiative by accident | Has data, slightly newer than the backup | **Supported** |
| 5 | **Two devices in parallel** | Log on the phone, look at charts on the laptop | Both have data, and they've diverged | **Safe, not supported** (§1.5) |
| 6 | **Take data elsewhere** | Spreadsheet, another app, leaving the app | n/a | **Supported** (CSV + readable backup file) |
| 7 | **Share with a coach or doctor** | n/a | n/a | **Supported** (CSV) |
| 8 | **Bring history from another app** | Switching from another tracker | Empty | **Later**. The import pipeline accepts other sources (§13.2). |
| 9 | **Bulk-edit history in a spreadsheet and re-import** | Power user | Has data | **No**. If ever, through a future CSV import, not by hand-editing the backup. |

### 1.4 Stories and acceptance criteria
These double as the manual test script on real devices (§10.3), run against a
production build.

**S1 · Routine backup.** I can save a complete backup to a place I choose, and
the app tells me when I last did.
- Back up shows what's in the backup, and that it passed the self-check (§6.3),
  before any Save button appears.
- In iOS home-screen mode, Save goes through the share sheet (Save to Files,
  AirDrop, Mail) and never leaves the app stuck.
- "Last backup" updates after saving.
- The file opens in a text editor and is readable.

**S2 · Restore after loss.** On a fresh or nearly fresh install, I can restore my
latest backup and get everything back.
- Restoring into an empty app: dashboard, history, initiatives, goals and
  settings all match the device the backup came from.
- An entry logged on the new phone before restoring survives. For the same day,
  the newer entry wins.
- If the settings differ (say the kg/lb toggle was tapped before restoring), the
  preview shows both versions and lets me pick.
- An initiative created on the new phone before restoring is kept. An
  overlapping one from the backup is listed as skipped. Weigh-ins always
  restore.

**S3 · Planned move.** Moving to a new phone, browser or laptop, I can back up on
the old device and restore on the new one.
- Same criteria as S2. The file can travel by AirDrop, Files or email.
- Nothing changes on the old device.

**S4 · Recover a mistake.** If I delete something by accident, restoring my last
backup brings it back without losing newer work.
- The deleted entry or initiative comes back.
- Entries edited since the backup keep their newer values ("kept, newer here").
- Nothing is removed.

**S6 · Take my data elsewhere.** I can get my weights as a spreadsheet.
- The CSV opens correctly in Numbers, Excel and Google Sheets: dates as dates,
  weights as numbers with a `.` decimal.
- Values match what History shows in the current display unit.
- The UI says the CSV isn't a backup.

**S7 · Share with a coach or doctor.** I can send my weights to someone.
- On mobile, the CSV goes through the share sheet (Mail, Messages).

Scenario 5 has no story because it isn't supported. Its only requirement is that
nothing breaks (§1.5).

### 1.5 Outside scope, but must be safe

**Two devices in parallel (scenario 5).** The app doesn't promise that passing
backups back and forth between two devices in use works well. If someone does it
anyway:
- No data is lost. A restore never removes anything and never replaces a record
  with an older version.
- Entries deleted on one device come back from the other device's backup.
- Initiatives created separately on each device can collide. The backup's
  version is skipped and listed.
- The Data section says it plainly: "Backups move your data to another device.
  They don't keep two devices in sync."

**Restoring the wrong file.** For example, someone else's backup (a partner also
uses the app) or an old file from a different setup. On days both have an entry,
the newer one wins, so their recent weights would replace yours.
- The preview lists every entry that would change, with old and new values
  ("Nov 28: 181.6 → 142.0 lb"). A wrong file is obvious before anything is
  written.
- Whenever a restore would change values on this device, the preview offers
  **Back up this device first**. Recovering from a wrong restore is then
  Delete all → restore that backup. There's no one-tap undo yet (§9).

---

## 2. What actually loses data (ranked by likelihood)

| # | Failure | Where it bites | Mitigation |
|---|---|---|---|
| 1 | User never backs up, then loses the device or the browser clears storage | Always | "Last backup" status, storage-protection status, optional reminders (§10.4, §14-F) |
| 2 | Restore overwrites good data with older or bad data | Restore | Newer-wins merge, preview before write (§7, §8) |
| 3 | Wrong file restored (someone else's backup) | Restore | Preview lists every value that would change and offers "Back up this device first" (§1.5, §12.2) |
| 4 | Backup looks fine but can't be restored, or restores with data missing | Found only when needed | Every export is self-verified through the real importer (§6.3) |
| 5 | App update makes old backups unreadable | Years later | Frozen fixture per format version, upgrade chain (§5) |
| 6 | Restore half-applied (crash, quota, tab closed) | Restore | Single IndexedDB transaction (§7.4) |
| 7 | File never reaches disk (iOS installed-PWA download bugs) | Back up | Share-sheet path, feature detection, device test matrix (§10) |
| 8 | Old app imports a newer backup and silently drops fields it doesn't know | Mixed versions | Strict format versioning: old app refuses (§5) |

Platform facts behind #1 and #7:
- Safari tabs fall under WebKit's 7-day cap on script-writable storage.
  Home-screen web apps have their own usage counter and are generally exempt.
  `navigator.storage.persist()` is granted heuristically, and one 2024 report
  says it always returns false on some WebKit builds. **Storage persistence is
  never guaranteed. Backup files are the only real durability.**
- Blob downloads from an *installed* iOS PWA have a long bug history. A WebKit
  report reproduced on iOS 18.4 says a download leaves the app in a
  navigation-less view, and the only way out is force-quitting.

---

## 3. Invariants

Each of these is a promise to the user, and each one has a test (§18).

| ID | Guarantee |
|---|---|
| I1 | Export reads one consistent snapshot and never writes user data. |
| I2 | Every backup file is proven restorable by this build before the user gets it. |
| I3 | Every backup format version ever shipped stays importable forever. |
| I4 | An import writes nothing until the user has seen exactly what will change. |
| I5 | An import is atomic: either all planned changes land or none do. |
| I6 | An import never replaces a record with an older version of itself, unless the user explicitly chose the backup's settings (§8.3). |
| I7 | An import never deletes anything. |
| I8 | *Reserved for undo, which is deferred (§9).* |
| I9 | Importing the same file twice is a no-op the second time (idempotent). |
| I10 | A Dexie table can't be left out of backups by accident: each one is either backed up or explicitly excluded. |
| I11 | Data leaves the device only through the user's explicit save or share action. No network. |

---

## 4. File format v1

Once the first backup file exists on someone's disk, format v1 is permanent.
Nothing has shipped yet, so this is the one moment the format is free to change.

```json
{
  "app": "everyday-fitness",
  "kind": "backup",
  "formatVersion": 1,
  "exportedAt": "2026-12-05T23:04:00.000Z",
  "exportedBy": { "build": "2026-12-05.12e514f" },
  "about": "Everyday Fitness backup. Restore it in the app: Settings → Data → Restore from backup. weightKg is the canonical weight; 'entered' is exactly what was typed.",
  "counts": { "entries": 214, "initiatives": 3, "settings": 1 },
  "checksum": { "algorithm": "SHA-256", "of": "canonical-json(data)", "value": "9f86d081…" },
  "data": {
    "entries": [
      { "date": "2026-07-12", "weightKg": 82.372374392, "entered": { "value": 181.6, "unit": "lb" },
        "createdAt": 1752357840000, "updatedAt": 1752357840000 }
    ],
    "initiatives": [
      { "id": "4f1c…", "name": "Cut 2026", "startDate": "2026-01-05", "endDate": null,
        "goal": { "targetWeightKg": 77.1107029, "targetEntered": { "value": 170, "unit": "lb" } },
        "createdAt": 1736000000000, "updatedAt": 1736000000000 }
    ],
    "settings": [
      { "id": "app", "displayUnit": "lb", "smoothing": "ema", "chartMinSpanPct": 5, "updatedAt": 1752357840000 }
    ]
  }
}
```

Format choices:
- **Every table is an array of records**, settings included (a singleton is just
  a table with one row). The merge engine treats all tables the same way, and a
  new table needs no new envelope shape.
- **`app` + `kind` + `formatVersion`** identify the file. `kind` leaves room for
  future partial exports without guessing from content.
- **`checksum`**: SHA-256 of the canonical JSON of `data` (sorted keys, no
  whitespace, ECMAScript number formatting, the RFC 8785 approach). Because it
  hashes canonical content rather than file bytes, re-indenting the file in an
  editor doesn't break it. Changing a value does. Computed by a small pure-JS
  SHA-256 (`canonical.ts`, cross-checked against Node's crypto in tests), not
  `crypto.subtle`: that only exists in secure contexts, so it would fail when
  testing on a phone over plain-http LAN, and it's async, which the
  synchronous parse/verify path doesn't want.
- **`counts`** is a human-readable summary. It's also a cross-check when the
  checksum is missing.
- **`exportedBy.build`** is for diagnostics only. No logic ever branches on it.
- **Records are dumped raw**, with no normalizing projection on the way out (a
  projection is exactly where a forgotten field gets dropped). Sorted
  deterministically (entries by date, initiatives by startDate then id), so two
  backups diff cleanly and the canonical form is stable.
- **Pretty-printed (2-space indent).** The user owns this file and should be able
  to read it. Size is a non-issue: 10 years of daily entries is about 3,650
  records, under 1 MB.
- **Numbers**: `JSON.stringify` round-trips every finite double exactly, so
  `weightKg` keeps full precision. NaN and ±Infinity serialize as `null`, so a
  corrupt in-DB number fails validation instead of silently turning into
  something else (§6.3 catches this at export time).
- **Filename**: `everyday-fitness-backup-YYYY-MM-DD-HHmm.json`, local time
  (same-day backups don't collide).

---

## 5. Versioning: compatible forever

**`formatVersion` is independent of the Dexie schema version.** The two change
for different reasons. A Dexie version bump can be index-only, with no change to
record shape. And record shape has already changed once without a Dexie bump:
`chartMinSpanPct` was added to settings with no new Dexie version. So the Dexie
version can't describe what's in a backup.

Rules:
1. **Bump `formatVersion` whenever the set of fields, their meaning, or the key of
   any backed-up record changes. That includes adding an optional field.**
   See decision §14-C.
2. Each bump adds a pure upgrade step `upgrade[n]: (data_n) => data_{n+1}` on
   plain JSON. Importing a version-*k* file runs steps *k…current*. If Dexie
   needs the same record-level transform, the function is shared, but the two
   version numbers are tracked separately.
3. Each shipped version gets a **frozen fixture file** in
   `tests/fixtures/backups/vN-*.json`, plus the exact DB contents it must produce
   on import. Fixtures are never edited, the same rule as shipped Dexie version
   blocks. Their tests run forever.
4. **A file newer than this build is refused**, with nothing written: "This
   backup was made by a newer version of Everyday Fitness. Reload the app to
   update, then restore again." With `autoUpdate`, a reload is usually enough.
   The alternative, where an older app imports what it can, silently drops
   fields it doesn't know about.

---

## 6. Export pipeline

```
snapshot ──► serialize ──► self-verify ──► deliver ──► record lastExport
 (1 read tx)  (sort, hash)  (real importer)  (§10)       (device-local)
```

### 6.1 Snapshot
All backed-up tables are read in **one read-only Dexie transaction**, so an edit
from another tab can't land between tables. Nothing is written.

### 6.2 Serialize
Sort each table, compute counts, compute the checksum **outside** the
transaction, and build the JSON text.

> Implementation gotcha: awaiting anything that isn't Dexie inside a Dexie
> transaction (`crypto.subtle`, `fetch`, timers) lets IndexedDB auto-commit the
> transaction mid-flight. Hashing, parsing, and file I/O always happen outside
> transactions. Only Dexie calls and synchronous code go inside.

### 6.3 Self-verify (I2)
Before the user sees a Save button, the exact text is run back through the
**same code path an import uses**: decode → parse → envelope → checksum →
validate → plan against an empty database. The pass requires that:
- there are no file-level errors,
- every snapshot record comes back as an `insert`, and
- the canonical form of each restored record equals the canonical form of its
  snapshot record.

The last check catches the most dangerous class of bug: someone adds a field to
`Entry` and forgets the validator, so restores silently drop it. That shows up as
a failed export in tests and in dev, not as a lossy restore a year later.

If verification flags records (say a corrupt NaN weight already sitting in the
DB), the sheet lists them and offers **"Save anyway"**. A backup missing two
broken records is better than no backup.

### 6.4 Deliver and record
See §10. On success, write `lastBackup = { at, method, confirmed }` to
localStorage (`everyday-fitness:lastBackup:v1`), the same pattern as the welcome
flag. It's device state, not weight data, and keeping it out of IndexedDB means
no schema change. `confirmed` is true only when the platform reports that the
file was written (save picker) or handed off (share). "Entries changed since"
is computed live: entries whose `updatedAt` is later than `at`.

---

## 7. Import pipeline

```
pick ─► read ─► parse ─► upgrade ─► validate ─► plan ─► PREVIEW ─► commit ─► report
        └─────── pure, no DB writes, any failure stops here ────────┘  one rw tx
```

### 7.1 Read
- Refuse files over 25 MB before reading them ("this doesn't look like a
  backup"). Real backups are under 1 MB.
- Decode with `new TextDecoder('utf-8', { fatal: true })`, **not** `file.text()`.
  `file.text()` silently replaces invalid bytes with U+FFFD, which would corrupt
  initiative names. The fatal decoder rejects them. It also strips a UTF-8 BOM,
  which Windows editors add and which `JSON.parse` would otherwise choke on.
- `<input type="file" accept=".json,application/json">`. List both, because iOS
  filters on them inconsistently.

### 7.2 Parse and check integrity
Three kinds of outcome:

| Check | Result |
|---|---|
| Not JSON, wrong `app`, no `formatVersion` | **Refuse:** "Not an Everyday Fitness backup" / "File is damaged" |
| `formatVersion` > current | **Refuse:** "update the app first" (§5) |
| Checksum mismatch, or checksum missing | **Warn, don't block:** the preview says "This file was changed after it was exported", and Restore needs an extra confirmation (§14-D) |

### 7.3 Upgrade, validate, plan
- **Upgrade** older formats to the current one (§5).
- **Validate** every record (rules in §7.5). Validators build a fresh object
  field by field. Unknown fields are dropped, and `__proto__` and similar keys
  never reach a live object. Records that fail validation are **skipped and
  listed** (decision §14-D). Duplicate keys inside one file: keep the newer
  `updatedAt` and report the other as skipped.
- **Plan** with a **pure function**
  `(localSnapshot, incoming, choices) → ImportPlan`. Every incoming record gets
  one action (§8), and the plan includes summary counts and, for every update,
  the old and new values the preview lists (§1.5). `choices` holds the user's
  settings pick (§8.3). Because the function is pure, the whole merge matrix is
  unit-testable without IndexedDB.

### 7.4 Preview → commit
The preview shows the plan (§12.2). On confirm, **one `rw` transaction** over all
backed-up tables:
1. Re-read the local records and **recompute the plan** with the same choices
   (synchronously).
2. Compare its fingerprint (the sorted `table:key:action` list) with the
   previewed plan. **If it differs, abort** with "Your data changed while you
   were reviewing", and show the new preview. Another tab could have written in
   between.
3. `bulkPut` the inserts and updates.

Any throw, including `QuotaExceededError`, aborts the whole transaction.
IndexedDB rolls back, nothing is written, and the user sees the reason.

### 7.5 Validation rules (format v1)

| Record | Rule |
|---|---|
| Any date field | Matches `YYYY-MM-DD` and is a real calendar date (`2026-02-30` fails). **Not** checked against today: a backup from a timezone ahead of you can legitimately carry "tomorrow". |
| Entry | `weightKg` finite, 0 < x < 1000. `entered` optional; if present, `unit ∈ {kg, lb}`, 0 < value < 1000, and `toKg(entered)` must equal `weightKg` (the app always derives one from the other, so a mismatch means tampering or corruption → invalid). `createdAt`/`updatedAt` finite ≥ 0; missing → 0, which loses every newer-wins comparison. |
| Initiative | `id` non-empty string. `name` non-empty string. `endDate` null or ≥ `startDate`. `goal` null or a valid target weight, entered value, and optional date. |
| Settings | `id === 'app'`. Enum fields within their enums. `chartMinSpanPct` optional (absent on older rows). |

The same validators also guard the export self-check (§6.3), so writes and
backups follow one definition of "valid".

---

## 8. Merge rules

### 8.1 Per record (every table): newer wins, nothing deleted

| Local | Backup | Action |
|---|---|---|
| absent | present | **insert** |
| present | present, canonically identical | **unchanged** |
| present | present, backup `updatedAt` newer | **update** (backup record wins wholesale) |
| present | present, local newer | **keep local** ("newer on this device") |
| present | present, same `updatedAt`, different content | **keep local**, flagged as a tie (ambiguous, so change nothing) |
| present | absent | untouched. **Merge never deletes.** |

How this plays out in the scoped scenarios:
- **S2/S3** (empty or nearly empty device): almost everything is an insert. An
  entry logged before restoring is usually newer than the backup's entry for
  that day, so it's kept.
- **S4** (recover a mistake): the deleted record is absent locally, so it's
  re-inserted. Records edited since the backup are newer locally, so they're
  kept.

### 8.2 Initiatives: an extra constraint step
Initiatives must never overlap. The rule is the existing `validateNoOverlap`,
where an ongoing initiative occupies `[start, ∞)`, so at most one can be ongoing.
A greedy, deterministic pass keeps the merged set valid:

```
merged = local initiatives
pass 1: same id on both sides, sorted by (startDate, id)
   identical                 → unchanged
   backup not newer          → keep local
   overlaps something else   → CONFLICT, keep local version
   otherwise                 → update
pass 2: id only in the backup, sorted by (startDate, id)
   same name + dates + goal as an existing one (only id/timestamps differ)
                             → duplicate, skip quietly
   overlaps something        → CONFLICT, skip
   otherwise                 → insert
```

Updates run before inserts, so a shrunk range can make room for a new one. The
"duplicate" rule covers the case where the same initiative was created by hand on
two devices with different UUIDs.

**Entries never depend on initiatives**: membership is derived from dates. So
an initiative conflict never blocks an entry. This deviates from SPEC §6.3,
which rejects the whole import. See decision §14-A.

### 8.3 Settings: newer wins by default, the user can override
Settings is one record and follows §8.1 by default. But S2 regularly produces a
settings row on the new device that is newer without being a real choice:
tapping the kg/lb toggle on the first weigh-in writes it. Newer-wins would then
silently drop the backup's unit, smoothing and chart scale.

So when the two settings records differ in content (ignoring `updatedAt`), the
preview shows both and offers **Keep this device's / Use the backup's**,
preselected by newer-wins. "Use the backup's" writes the backup's record as-is,
including its `updatedAt`, so restoring the same file again is a no-op (I9). The
choice is an input to the plan, so it's part of the fingerprint.

---

## 9. Undo (deferred)

**Not in the first release** (decision §14-B). It needs IndexedDB tables, which
means the app's first Dexie schema migration, and that risk isn't worth taking
to ship this feature. Until then, the guards are the preview (every value that
would change is listed), newer-wins, and the preview's **Back up this device
first** button.

The design is kept here so adding it later changes nothing else:
- Dexie `version(2)` adds `importJournal: 'id, importedAt'`, with the usual
  migration test and a `versionchange` handler so a stale tab reloads.
- `commit` writes one journal row **in the same transaction** as the import:
  the source file, the summary, and per change `{ table, key, before, after }`.
- Undo runs in one `rw` transaction and only reverts records that are still
  canonically equal to `after`. Anything edited or deleted since is left alone
  and reported. Restored initiatives get the overlap check.
- Keep the last 3 journals. Delete all clears them, because they contain copies
  of health data.
- The journal table goes in `DEVICE_LOCAL` (§13.1), not in backups.

---

## 10. Delivery: getting the file onto disk

### 10.1 Prepare, then deliver
Opening the Back up sheet builds and verifies the file **first**, then shows
"Ready: 214 entries · 3 initiatives · settings ✓". The Save and Share buttons
then call platform APIs synchronously with the prepared `File`. Two reasons:
- Safari's `navigator.share` and Chromium's `showSaveFilePicker` need a fresh
  user gesture. Async DB reads and hashing between the tap and the call can use
  it up.
- The user sees what's in the backup before saving it (S1).

### 10.2 Methods (feature-detected, not user-agent sniffed)

| Method | Where | Do we know it worked? |
|---|---|---|
| `showSaveFilePicker` | Chromium desktop | **Yes**: resolves after `close()` |
| `navigator.share({ files })` | iOS/iPadOS, Android, some desktops | Mostly: resolves when the share completes, `AbortError` on cancel |
| `<a download>` with a blob URL | Everywhere else | **No** |

Order of preference: picker → share (when `canShare({files})`) → anchor. In iOS
home-screen mode (`navigator.standalone === true`), **never use the anchor**:
the known WebKit bug strands the user. Share sheet → "Save to Files" is the
path there. Blob URLs are revoked after about 60 s, not immediately, because
immediate revocation breaks some Firefox and Safari downloads.

### 10.3 Device test matrix (required, on `build && preview`)
Run stories S1–S4, S6 and S7 (§1.4) on each of: Safari tab (iOS), iOS
home-screen app, Android Chrome tab and installed app, desktop Chrome, desktop
Safari, Firefox. **This can't be checked in CI or in this container. Someone has
to do it on real hardware.**

Check first, on the iOS home-screen app: Back up offers **Save or share…**
(the share sheet), i.e. WebKit's `canShare` accepts the `.json` file. No source
documents which file types WebKit allows. If it refuses, the home-screen app has
no way to save a backup (the anchor is off there) and shows "won't let the
installed app save files". The fix, deferred until this is confirmed: retry the
same bytes as `text/plain`. The parser ignores the file type, so the restore
side needs no change beyond the picker (which has no `accept` filter).

### 10.4 Durability status (Settings → Data)
- "Last backup: 23 days ago · 12 entries changed since". If the last backup
  wasn't confirmed: "Last backup started…".
- "Storage: protected" or "Your browser may clear this data. Back up regularly."
  This reads `navigator.storage.persisted()`.
- Delete all's typed-confirmation dialog gets a **"Back up first"** button.
  Delete all also clears the "Last backup" marker. Delete all itself is SPEC
  slice 8 and doesn't exist yet; both land with it.
- Whether to add proactive reminders outside Settings is decision §14-F.

### 10.5 Backup reminder (§14-F)
A quiet card at the top of the Log screen (`BackupReminder`, rule in
`backup/nudge.ts`): "Your N entries are only saved in this browser. Back up to
keep a copy." or "Last backup 34 days ago · 12 entries changed since." with
**Back up** (opens the Back up sheet in place) and **Not now**.
- Shown when 30+ days have passed since the baseline **and** 7+ entries have
  changed since it.
- Baseline = the latest of: last backup, last "Not now", last completed restore
  (that data is already in a file). With none, the oldest entry's `createdAt`.
- "Not now" and restores are stored device-locally beside the "Last backup"
  marker (localStorage, never in backups). They don't count as a backup in the
  status line.

---

## 11. CSV (export only)

SPEC §6.1 stands, with these specifics (stories S6, S7):
- `date,weight,unit`, sorted by date, in the current display unit, formatted
  through `displayWeight` (the typed value verbatim when units match) with
  `toFixed(1)`. Always `.` as the decimal separator, never locale formatting.
- RFC 4180: header row, CRLF line endings. The content is pure ASCII, so no BOM.
- Labeled in the UI as **"Spreadsheet (CSV). Can't be restored; use Back up for
  that."** The risk is a user who thinks the CSV is their backup.
- Future text columns (notes, initiative names) must be quoted and protected
  against formula injection: prefix `'` when a cell starts with `= + - @`, tab,
  or CR.
- Delivered through the same §10 paths, so the share sheet covers sending it to
  a coach.

---

## 12. UI

### 12.1 Settings → Data
```
Back up                          → Back up sheet (§10.1)
Restore from backup              → file picker → preview
Export spreadsheet (CSV)
Last backup: 23 days ago · 12 entries changed since
Storage: protected
```
Above the buttons: "Back up to keep a copy of your data or move it to another
device. Backups don't keep two devices in sync."


### 12.2 Restore preview
```
Backup from Mon, Dec 1, 2026, 6:04 PM (4 days ago)
Entries      12 added · 199 already here · 2 kept (newer here)
             ⚠ 3 entries on this device will change to the backup's values  [show]
                 Nov 28   181.6 → 181.2 lb
Initiatives  1 added · 1 skipped — ‘Cut’ (2026-01-05 → ongoing) overlaps
             ‘Cut 2026’ (2026-01-03 → ongoing) on this device
Settings     This device: lb · 7d avg      Backup: kg · EMA
             (•) Keep this device's   ( ) Use the backup's
⚠ 2 records can't be restored  [details]
⚠ This file was changed after it was exported  [ ] Restore anyway
Nothing on this device will be removed.        [Back up this device first]
                                   [Cancel]  [Restore 16 changes]
```
- The changed-values list is the main guard against restoring the wrong file
  (§1.5). It shows each date with the old and new value, with no thresholds or
  guessing.
- The Settings line only appears when the two records differ (§8.3).
- **Back up this device first** appears only when the restore would change
  something already on this device (updated entries or initiatives, or the
  backup's settings chosen). A restore that only adds can't lose anything.
- When there's nothing to do: "This device already has everything in this
  backup." No Restore button.

### 12.3 After restoring
"Restored 16 changes." Same counts as the preview.

---

## 13. Extensibility

### 13.1 Table registry
One descriptor per backed-up table drives export, validation, and planning:

```ts
interface BackedUpTable<T> {
  name: string                                   // Dexie table name
  keyOf(r: T): string
  validate(raw: unknown): { ok: true; record: T } | { ok: false; reason: string }
  order(a: T, b: T): number                      // deterministic export order
  sameContent?(a: T, b: T): boolean              // duplicate detection (initiatives)
  constraint?(candidate: T, accepted: T[]): T | undefined   // overlap (initiatives)
}
export const BACKED_UP = [entriesTable, initiativesTable, settingsTable]
export const DEVICE_LOCAL: Record<string, string> = {
  // none yet; importJournal joins when undo ships (§9)
}
```
A **completeness test** checks that `db.tables` equals `BACKED_UP ∪ DEVICE_LOCAL`
exactly (I10). Adding a Dexie table without deciding its backup story fails the
build.

### 13.2 Recipes for future changes
- **New optional field** (e.g. `entry.note`): update the type and the validator,
  bump `formatVersion`, add an identity upgrade step, freeze a new fixture. The
  old fixtures must still pass unchanged. No Dexie version unless the field is
  indexed.
- **New table** (e.g. `measurements`): add a Dexie `version(n)` plus a migration
  test, a registry entry, and a format bump. The completeness test enforces it.
- **Key change** (e.g. several weigh-ins per day → entries keyed by id): the
  hardest case. The upgrade step must derive ids **deterministically** (e.g.
  `entry:2026-07-12`) so restoring an old file twice stays idempotent (I9).
- **Another import source** (scenario 8, CSV from another tracker app): write a
  parser that produces the same in-memory `IncomingData`. Validate → plan →
  preview → commit are all reused, so every source gets every guarantee.
- **Binary data** (progress photos): JSON can't carry it efficiently, so add a
  new container (zip with `backup.json` plus `blobs/`). The importer tells them
  apart by the first bytes (`PK\x03\x04` vs `{`). JSON v1 stays importable.
- **Partial exports** (one initiative, a date range): `kind: "partial"`. They're
  safe by construction, because merge never deletes.
- **Automatic backups to a folder** (Chromium's persistent directory handle):
  reuses the snapshot, serialize, and verify steps and only adds a delivery
  method.

---

## 14. Decision record

| | Question | Decided | Why | Revisit if |
|---|---|---|---|---|
| A | Initiative conflicts during a restore | **Entries always restore.** A conflicting initiative from the backup is skipped and listed; this device's is kept. (Deviates from SPEC, which rejected the whole import.) | One initiative created before restoring (S2) mustn't block every weigh-in from coming back. Initiatives are metadata. | Users need the backup's version often enough that "delete local, restore again" is a burden |
| B | Undo for restores | **None for now.** | Undo needs the app's first Dexie migration; not worth that risk to ship. The preview's changed-values list, newer-wins, and "Back up this device first" cover the main risk (wrong file). | Wrong-file or regretted restores show up in practice. Design kept in §9. |
| C | Format versioning | **Strict.** Bump `formatVersion` on any field change; an older app refuses newer files. | A stale or offline device (the S3 old laptop) must never silently drop fields. | — |
| D | Damaged records | **Skip and list**, restore the rest. A checksum mismatch warns and needs a confirmation, but doesn't block. | In S2 the damaged backup may be all the user has. | — |
| E | Deletions | **Merge only. No tombstones, no Replace mode.** A deleted entry comes back if an older backup still has it. | S4 depends on it. It only misbehaves in unsupported scenario 5. "Match a backup exactly" = Delete all → Restore. | Sync ever comes into scope |
| F | Backup reminders | **Included, minimal:** a dismissible banner after 30+ days and 7+ changed entries since the last backup. | Never backing up is the likeliest way to lose data (§2 #1). | — |

---

## 15. Calls made without asking (easy to revisit)
- **Plain JSON**, not a zip container. Revisit only if binary data arrives (§13.2).
- **No encryption.** A forgotten passphrase is an unrecoverable backup, which is
  worse than what it protects against for a weight log. The file is plaintext
  health data; wherever the user stores it is their trust boundary.
- **Hand-written validators**, no zod/valibot. Three record types don't justify a
  dependency in the bundle.
- **Settings merge wholesale**: newer wins by default, and the preview offers the
  backup's version whenever they differ (§8.3). No per-field merge.
- **"Last backup" is device-local** (localStorage) and never in backups.
  Restoring on a new phone mustn't claim that phone was ever backed up.
- **User-facing words are Back up / Restore**, not Export / Import JSON. It sets
  the right expectation: a backup, not sync.
- **The restore file picker has no `accept` filter.** Some pickers grey out a
  `.json` file whose type they don't recognize, which would block a restore.
  Picking the wrong file costs one clear error message from the parser.

## 16. Known limitations
- Newer-wins trusts device clocks. A device with a clock years ahead wins every
  conflict. The preview flags records stamped more than a day in the future;
  nothing more.
- Records win wholesale. Two devices editing different fields of the same
  record don't combine. Fine for one device at a time.
- On the anchor download path, "Last backup" means "handed to the browser",
  not "on disk".
- `persist()` is advisory, and WebKit may report false even for installed apps.
- **iOS keeps a home-screen app's data separate from Safari's** (by design:
  WebKit bug 181849). Data logged in a Safari tab doesn't appear in the app
  after "Add to Home Screen", and vice versa; it is still in Safari. Moving it
  is a back up in one and a restore in the other (S3). Likewise, "open it in
  Safari" is never a fix for the home-screen app: it would show different data.

## 17. Module layout
```
src/backup/
  format.ts      envelope types, FORMAT_VERSION, constants
  registry.ts    BackedUpTable descriptors, DEVICE_LOCAL list
  validate.ts    record validators (shared with export self-check)
  canonical.ts   canonical JSON + SHA-256
  upgrade.ts     formatVersion upgrade chain
  snapshot.ts    one read-only transaction → raw records
  export.ts      serialize + self-verify → PreparedBackup
  parse.ts       bytes → IncomingData | FileError (size, UTF-8, JSON, envelope, checksum, upgrade, validate)
  plan.ts        PURE: (local, incoming, choices) → ImportPlan
  commit.ts      rw transaction: re-plan, fingerprint check, write
  lastBackup.ts  device-local "Last backup" marker + reminder quiet time (localStorage)
  nudge.ts       PURE: when the backup reminder shows
  csv.ts
src/lib/files.ts       availableMethods + deliverFile (picker / share / anchor)
src/components/DataSection.tsx    Settings → Data: buttons, file pick, status lines
src/components/ExportSheet.tsx    prepare-then-deliver sheet (Back up and CSV)
src/components/RestorePreview.tsx preview → commit → done
src/components/BackupSheet.tsx    Back up sheet: ExportSheet + records "Last backup"
src/components/BackupReminder.tsx Log-screen reminder (§10.5)
```
`src/db/*` repositories stay the only writers for normal app flows.
`backup/commit.ts` is the only other module that writes, and only through
registry-described tables.

## 18. Test plan
| Test | Guards |
|---|---|
| Merge matrix: every row of §8.1 × each table | I6, I7 |
| Initiative conflicts: duplicate, update-overlap, insert-overlap, two ongoing, overlaps inside the backup itself, update-makes-room ordering | §8.2 |
| Settings choice: preselected by newer-wins; "use the backup's" is in the fingerprint; restoring the same file again is a no-op | §8.3, I9 |
| S2 shape: restore into a device with only today's entry and a toggled unit → today kept, settings choice offered, everything else inserted | S2 |
| S4 shape: delete an entry, edit another, restore the earlier backup → deleted one returns, edited one kept | S4 |
| Plan lists old and new values for every update | §1.5 |
| Round trip: generated DB states (seeded PRNG) → export → Delete all → import → deep-equal | I2, I5 |
| Self-verify catches a field the validator doesn't know | I2 |
| Golden fixtures per format version → exact DB contents (frozen) | I3 |
| Newer `formatVersion` refused, zero writes | §5 |
| Idempotency: second import is all `unchanged`, zero writes | I9 |
| Atomicity: fault injected mid-commit → DB byte-identical to before | I5 |
| Fingerprint: DB changed between preview and commit → abort | I4 |
| Corruption: truncated JSON, BOM, invalid UTF-8, wrong app, checksum mismatch or absent, impossible dates, `null` weights, duplicate keys | §7 |
| Completeness: `db.tables` = `BACKED_UP ∪ DEVICE_LOCAL` | I10 |
| Delete all clears the "Last backup" marker | §10.4 |
| Export never writes user tables | I1 |
| CSV: display unit, verbatim entered values, `.` decimal, CRLF, header | S6 |
| Manual: stories on the §10.3 device matrix, `build && preview` | §1.4, §10 |

## 19. Build order
No Dexie schema change in any step.
1. **Pure core**: canonical JSON and checksum, validators, registry, `plan`
   (including the settings choice and the changed-values list), upgrade
   scaffolding. Merge-matrix and S2/S4-shape tests. No UI, no DB writes.
2. **Export**: snapshot, serialize, self-verify, CSV, "Last backup" marker.
   Freeze the v1 fixtures from real export output. Round-trip tests.
3. **Import**: parse, commit with fingerprint. Atomicity and idempotency tests.
4. **UI**: Data section, Back up sheet, restore preview with "Back up this
   device first", report, status lines. ("Back up first" in Delete all lands
   with SPEC slice 8.)
5. **Reminder nudge** (§14-F).
6. **Stories on real devices** (§1.4 on the §10.3 matrix) against a production
   build.

## 20. Changes vs SPEC §6
| SPEC §6 | This design |
|---|---|
| Multi-device: "backup-merge" | One device at a time. Two devices in parallel is safe but unsupported, and the UI says so (§1.5) |
| "Export JSON backup" / "Import JSON backup" | "Back up" / "Restore from backup" |
| `schemaVersion` = Dexie version | Independent `formatVersion`, bumped on any record-shape change |
| `settings` as an object | Every table is an array of records |
| No integrity check | Canonical SHA-256 checksum + counts; warn on mismatch |
| Any initiative overlap rejects the whole import | Entries always restore; conflicting incoming initiatives are skipped and listed (§14-A) |
| Settings: newer `updatedAt` wins silently | Newer wins by default; the preview offers the backup's when they differ (§8.3) |
| Merge, no preview specified | Pure plan → preview (including every changed value) → fingerprinted commit |
| No undo | Still no undo (deferred, §9); the preview offers "Back up this device first" |
| Invalid records unspecified | Skipped and listed (§14-D) |
| Export unverified | Every export self-verified through the importer |
| Download only | Save picker / share sheet / download, feature-detected; iOS-installed special case |
