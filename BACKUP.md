# Backup, Export & Import — Design

**Status:** proposal, awaiting the decisions in §13. Once accepted, this replaces
SPEC.md §6 and slice 7 of the build order.

Export by itself is read-only. It can't corrupt the database. Data gets lost
around it: a backup that looks fine but can't be restored, an import that
overwrites good data, a format change that makes old files unreadable, or a user
who never exported at all. So this document designs **backup and restore as one
system**. CSV is a separate, simpler export (§10).

---

## 1. What actually loses data (ranked by likelihood)

| # | Failure | Where it bites | Mitigation |
|---|---|---|---|
| 1 | User never exports, then loses the device or the browser clears storage | Always | "Last exported" status, storage-protection status, optional reminders (§9.4, §13-F) |
| 2 | Import overwrites good data with older/bad data | Import | Newer-wins merge, preview before write, undo journal (§6–§8) |
| 3 | Backup looks fine but can't be restored, or restores lossy | Found only when needed | Every export is self-verified through the real importer (§5.3) |
| 4 | App update makes old backups unreadable | Years later | Frozen fixture per format version, upgrade chain (§4) |
| 5 | Import half-applied (crash, quota, tab closed) | Import | Single IndexedDB transaction (§6.4) |
| 6 | File never reaches disk (iOS installed-PWA download bugs) | Export delivery | Share-sheet path, feature detection, device test matrix (§9) |
| 7 | Old app imports a newer backup and silently drops fields it doesn't know | Mixed versions | Strict format versioning: old app refuses (§4) |

Platform facts behind #1 and #6:
- Safari tabs fall under WebKit's 7-day cap on script-writable storage.
  Home-screen web apps have their own usage counter and are generally exempt.
  `navigator.storage.persist()` is granted heuristically, and one 2024 report
  says it always returns false on some WebKit builds. **Storage persistence is
  never guaranteed. Exported files are the only real durability.**
- Blob downloads from an *installed* iOS PWA have a long bug history. A WebKit
  report reproduced on iOS 18.4 says a download leaves the app in a
  navigation-less view, and the only way out is force-quitting.

---

## 2. Invariants

Each of these is a promise to the user, and each one has a test (§17).

| ID | Guarantee |
|---|---|
| I1 | Export reads one consistent snapshot and never writes user data. |
| I2 | Every backup file is proven restorable by this build before the user gets it. |
| I3 | Every backup format version ever shipped stays importable forever. |
| I4 | An import writes nothing until the user has seen exactly what will change. |
| I5 | An import is atomic: either all planned changes land or none do. |
| I6 | An import never replaces a record with an older version of itself. |
| I7 | An import never deletes anything. |
| I8 | An import can be undone, and the undo never overwrites edits made after the import. |
| I9 | Importing the same file twice is a no-op the second time (idempotent). |
| I10 | A Dexie table can't be left out of backups by accident: each one is either backed up or explicitly excluded. |
| I11 | Data leaves the device only through the user's explicit save or share action. No network. |

---

## 3. File format v1

Once the first backup file exists on someone's disk, format v1 is permanent.
Nothing has shipped yet, so this is the one moment the format is free to change.

```json
{
  "app": "everyday-fitness",
  "kind": "backup",
  "formatVersion": 1,
  "exportedAt": "2026-12-05T23:04:00.000Z",
  "exportedBy": { "build": "2026-12-05.12e514f" },
  "about": "Everyday Fitness backup. Restore it in the app: Settings → Data → Import backup. weightKg is the canonical weight; 'entered' is exactly what was typed.",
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
  editor doesn't break it. Changing a value does. Computed with
  `crypto.subtle`, so no dependency.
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
  something else (§5.3 catches this at export time).
- **Filename**: `everyday-fitness-backup-YYYY-MM-DD-HHmm.json`, local time
  (same-day exports don't collide).

---

## 4. Versioning: compatible forever

**`formatVersion` is independent of the Dexie schema version.** The two change
for different reasons. A Dexie version bump can be index-only, with no change to
record shape. And record shape has already changed once without a Dexie bump:
`chartMinSpanPct` was added to settings with no new Dexie version. So the Dexie
version can't describe what's in a backup.

Rules:
1. **Bump `formatVersion` whenever the set of fields, their meaning, or the key of
   any backed-up record changes. That includes adding an optional field.**
   See decision §13-C.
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
   update, then import again." With `autoUpdate`, a reload is usually enough.
   The alternative, where an older app imports what it can, silently drops
   fields it doesn't know about.

---

## 5. Export pipeline

```
snapshot ──► serialize ──► self-verify ──► deliver ──► record lastExport
 (1 read tx)  (sort, hash)  (real importer)  (§9)        (device-local)
```

### 5.1 Snapshot
All backed-up tables are read in **one read-only Dexie transaction**, so an edit
from another tab can't land between tables. Nothing is written.

### 5.2 Serialize
Sort each table, compute counts, compute the checksum **outside** the
transaction, and build the JSON text.

> Implementation gotcha: awaiting anything that isn't Dexie inside a Dexie
> transaction (`crypto.subtle`, `fetch`, timers) lets IndexedDB auto-commit the
> transaction mid-flight. Hashing, parsing, and file I/O always happen outside
> transactions. Only Dexie calls and synchronous code go inside.

### 5.3 Self-verify (I2)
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

### 5.4 Deliver and record
See §9. On success, write `lastExport = { at, method, counts, confirmed }` to the
device-local `meta` table. `confirmed` is true only when the platform reports
that the file was written (save picker) or handed off (share).

---

## 6. Import pipeline

```
pick ─► read ─► parse ─► upgrade ─► validate ─► plan ─► PREVIEW ─► commit(+journal) ─► report(+undo)
        └─────── pure, no DB writes, any failure stops here ────────┘   one rw tx
```

### 6.1 Read
- Refuse files over 25 MB before reading them ("this doesn't look like a
  backup"). Real backups are under 1 MB.
- Decode with `new TextDecoder('utf-8', { fatal: true })`, **not** `file.text()`.
  `file.text()` silently replaces invalid bytes with U+FFFD, which would corrupt
  initiative names. The fatal decoder rejects them. It also strips a UTF-8 BOM,
  which Windows editors add and which `JSON.parse` would otherwise choke on.
- `<input type="file" accept=".json,application/json">`. List both, because iOS
  filters on them inconsistently.

### 6.2 Parse and check integrity
Three kinds of outcome:

| Check | Result |
|---|---|
| Not JSON, wrong `app`, no `formatVersion` | **Refuse:** "Not an Everyday Fitness backup" / "File is damaged" |
| `formatVersion` > current | **Refuse:** "update the app first" (§4) |
| Checksum mismatch, or checksum missing | **Warn, don't block:** the preview says "This file was changed after it was exported", and Import needs an extra confirmation (§13-D, minor) |

### 6.3 Upgrade, validate, plan
- **Upgrade** older formats to the current one (§4).
- **Validate** every record (rules in §6.5). Validators build a fresh object
  field by field. Unknown fields are dropped, and `__proto__` and similar keys
  never reach a live object. Records that fail validation are **skipped and
  listed** (decision §13-D). Duplicate keys inside one file: keep the newer
  `updatedAt` and report the other as skipped.
- **Plan** with a **pure function**
  `(localSnapshot, incoming) → ImportPlan`. Every incoming record gets one
  action (§7), and the plan includes summary counts. Because it's pure, the
  whole merge matrix is unit-testable without IndexedDB.

### 6.4 Preview → commit
The preview shows the plan (§11.2). On confirm, **one `rw` transaction** over all
backed-up tables plus the journal:
1. Re-read the local records and **recompute the plan** (synchronously).
2. Compare its fingerprint (the sorted `table:key:action` list) with the
   previewed plan. **If it differs, abort** with "Your data changed while you
   were reviewing", and show the new preview. Another tab could have written in
   between.
3. `bulkPut` the inserts and updates.
4. Write the undo journal entry (§8) **in the same transaction**, so the changes
   and their undo record either both exist or neither does.

Any throw, including `QuotaExceededError`, aborts the whole transaction.
IndexedDB rolls back, nothing is written, and the user sees the reason.

### 6.5 Validation rules (format v1)

| Record | Rule |
|---|---|
| Any date field | Matches `YYYY-MM-DD` and is a real calendar date (`2026-02-30` fails). **Not** checked against today: a backup from a timezone ahead of you can legitimately carry "tomorrow". |
| Entry | `weightKg` finite, 0 < x < 1000. `entered` optional; if present, `unit ∈ {kg, lb}`, 0 < value < 1000, and `toKg(entered)` must equal `weightKg` (the app always derives one from the other, so a mismatch means tampering or corruption → invalid). `createdAt`/`updatedAt` finite ≥ 0; missing → 0, which loses every newer-wins comparison. |
| Initiative | `id` non-empty string. `name` non-empty string. `endDate` null or ≥ `startDate`. `goal` null or a valid target weight, entered value, and optional date. |
| Settings | `id === 'app'`. Enum fields within their enums. `chartMinSpanPct` optional (absent on older rows). |

The same validators also guard the export self-check (§5.3), so writes and
backups follow one definition of "valid".

---

## 7. Merge rules

### 7.1 Per record (every table): newer wins, nothing deleted

| Local | Backup | Action |
|---|---|---|
| absent | present | **insert** |
| present | present, canonically identical | **unchanged** |
| present | present, backup `updatedAt` newer | **update** (backup record wins wholesale) |
| present | present, local newer | **keep local** ("newer on this device") |
| present | present, same `updatedAt`, different content | **keep local**, flagged as a tie (ambiguous, so change nothing) |
| present | absent | untouched. **Merge never deletes.** |

### 7.2 Initiatives: an extra constraint step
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
"duplicate" rule covers the common case where the same initiative was created
by hand on two devices with different UUIDs.

**Entries never depend on initiatives**: membership is derived from dates. So
an initiative conflict never blocks an entry. This deviates from SPEC §6.3,
which rejects the whole import. See decision §13-A.

---

## 8. Undo journal

Every import writes an `importJournal` row in the same transaction:

```ts
interface ImportJournal {
  id: string                 // uuid
  importedAt: number
  source: { fileName: string; exportedAt: string | null; formatVersion: number;
            integrity: 'verified' | 'mismatch' | 'absent' }
  summary: PlanSummary
  changes: { table: string; key: string; before: object | null; after: object }[]
  undoneAt: number | null
}
```

**Undo** runs in one `rw` transaction. For each change: if the current record is
still canonically equal to `after`, restore `before` (or delete the record if
`before` is null). Otherwise **leave it alone**: the user edited or deleted it
after the import. Restored initiatives go through the same overlap check, and
anything that would now overlap is left alone and reported. Result: "Reverted
214 entries. 2 entries edited since the import were kept as they are."

This rule ("revert only what's untouched") is what makes undo safe weeks later
and after a second import. Without it, undo is either unsafe or needs an
expiry. Retention: the last 3 journals; the UI offers undo for the most recent
one only. Size: about 200 bytes per changed record, so a full restore of 10
years is about 0.7 MB, and about 2 MB with 3 journals kept.

**Delete all data clears the journals too.** They contain copies of health
data, and someone deleting everything means everything.

---

## 9. Delivery: getting the file onto disk

### 9.1 Prepare, then deliver
Opening the export sheet builds and verifies the file **first**, then shows
"Backup ready · 214 entries · 3 initiatives · settings · checked ✓". The Save
and Share buttons then call platform APIs synchronously with the prepared
`File`. Two reasons:
- Safari's `navigator.share` and Chromium's `showSaveFilePicker` need a fresh
  user gesture. Async DB reads and hashing between the tap and the call can use
  it up.
- The user sees what's in the backup before saving it.

### 9.2 Methods (feature-detected, not user-agent sniffed)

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

### 9.3 Device test matrix (required, on `build && preview`)
Safari tab (iOS), iOS installed, Android Chrome tab and installed, desktop
Chrome, desktop Safari, Firefox. Each one: export → open the file somewhere →
Delete all → import → identical dashboard. **This can't be checked in CI or in
this container. Someone has to do it on real hardware.**

### 9.4 Durability status (Settings → Data)
- "Last exported: 23 days ago · 12 entries changed since". If the last export
  wasn't confirmed: "Last export started…".
- "Storage: protected" or "Your browser may clear this data. Back up regularly."
  This reads `navigator.storage.persisted()`.
- Delete all's typed-confirmation dialog gets an **"Export a backup first"**
  button.
- Whether to add proactive reminders outside Settings is decision §13-F.

---

## 10. CSV (export only)

SPEC §6.1 stands, with these specifics:
- `date,weight,unit`, sorted by date, in the current display unit, formatted
  through `displayWeight` (the typed value verbatim when units match) with
  `toFixed(1)`. Always `.` as the decimal separator, never locale formatting.
- RFC 4180: header row, CRLF line endings. The content is pure ASCII, so no BOM.
- Labeled in the UI as **"Spreadsheet (CSV). Can't be imported back; use Back
  up for that."** The risk is a user who thinks the CSV is their backup.
- Future text columns (notes, initiative names) must be quoted and protected
  against formula injection: prefix `'` when a cell starts with `= + - @`, tab,
  or CR.
- Delivered through the same §9 paths.

---

## 11. UI

### 11.1 Settings → Data
```
Back up data                → export sheet (§9.1)
Export spreadsheet (CSV)
Import backup               → file picker → preview
Undo last import (Dec 5, 6:04 PM)   [only while undoable]
Last exported: 23 days ago · 12 entries changed since
Storage: protected ✓
```

### 11.2 Import preview
```
Backup from Mon, Dec 1, 2026, 6:04 PM (4 days ago)
Entries      12 new · 3 updated from backup · 199 already here · 2 kept (newer here)
Initiatives  1 new · 1 skipped — ‘Cut’ (2026-01-05 → ongoing) overlaps
             ‘Cut 2026’ (2026-01-03 → ongoing) on this device
Settings     kept this device's (newer)
⚠ 2 records can't be imported  [details]
⚠ This file was changed after it was exported  [ ] Import anyway
                                   [Cancel]  [Import 15 changes]
```
When there's nothing to do: "This device already has everything in this
backup." No Import button.

### 11.3 After import
"Imported 15 changes." with **[Undo]**. Same counts as the preview.

---

## 12. Extensibility

### 12.1 Table registry
One descriptor per backed-up table drives export, validation, planning, and undo:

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
export const DEVICE_LOCAL = {
  importJournal: 'undo data for this device only',
  meta: 'device-local state (lastExport)',
}
```
A **completeness test** checks that `db.tables` equals `BACKED_UP ∪ DEVICE_LOCAL`
exactly (I10). Adding a Dexie table without deciding its backup story fails the
build.

### 12.2 Recipes for future changes
- **New optional field** (e.g. `entry.note`): update the type and the validator,
  bump `formatVersion`, add an identity upgrade step, freeze a new fixture. The
  old fixtures must still pass unchanged. No Dexie version unless the field is
  indexed.
- **New table** (e.g. `measurements`): add a Dexie `version(n)` plus a migration
  test, a registry entry, and a format bump. The completeness test enforces it.
- **Key change** (e.g. several weigh-ins per day → entries keyed by id): the
  hardest case. The upgrade step must derive ids **deterministically** (e.g.
  `entry:2026-07-12`) so re-importing an old file stays idempotent (I9).
- **Another import source** (CSV from another tracker app): write a parser that
  produces the same in-memory `IncomingData`. Validate → plan → preview →
  commit → journal → undo are all reused, so every source gets every guarantee.
- **Binary data** (progress photos): JSON can't carry it efficiently, so add a
  new container (zip with `backup.json` plus `blobs/`). The importer tells them
  apart by the first bytes (`PK\x03\x04` vs `{`). JSON v1 stays importable.
- **Partial exports** (one initiative, a date range): `kind: "partial"`. They're
  safe by construction, because merge never deletes.
- **Automatic backups to a folder** (Chromium's persistent directory handle):
  reuses the snapshot, serialize, and verify steps and only adds a delivery
  method.

---

## 13. Decisions that need your call

Facts are in the "cost" columns. The **Recommendation** lines are my opinion.

### A. Initiative conflicts: block the whole import, or not?
| Option | Benefit | Cost |
|---|---|---|
| A1 (SPEC): any overlap rejects the entire import | The timeline is never silently reconciled | **Any two devices that each created "Cut 2026" by hand can't merge at all.** Weigh-ins can't be restored until the user edits dates, re-exports, and re-imports. Initiative metadata blocks the data that matters. |
| A2: local initiative wins, the incoming one is skipped and listed in the preview; entries always import | Weigh-ins always restore. Nothing local is ever lost. | A skipped initiative only shows up in the preview and report. To get the backup's version, delete the local one and re-import (idempotent, so that's safe). |

**Recommendation: A2.** Initiatives are metadata. Entries are the irreplaceable
part.

### B. Undo journal: adds the first schema migration
| Option | Benefit | Cost |
|---|---|---|
| B1: undo journal in IndexedDB (Dexie v2 adds `importJournal` and `meta` tables) | Every import is reversible with one tap, and undo never clobbers later edits | The first schema version bump. Additive and low-risk, but needs a migration test plus `versionchange` handling so a stale tab reloads instead of failing writes. About 1.5 MB worst case. |
| B2: auto-download a backup before each import | No schema change | Unreliable on iOS installed (§1 #6), clutters Downloads, and restoring takes manual steps |
| B3: nothing; rely on preview plus newer-wins | Simplest | A wrong import has no way back |

**Recommendation: B1.** Preview plus newer-wins already makes a bad import
unlikely. B1 makes one cheap to fix.

### C. How strict is format versioning?
| Option | Benefit | Cost |
|---|---|---|
| C1: bump `formatVersion` on **any** field change; an older app **refuses** newer files | An older app can never silently drop data it doesn't understand | Every new field means a version bump, an upgrade step, and a fixture (about 15 minutes each). A user on a stale app is told to reload. |
| C2: bump only on breaking changes; an older app imports what it understands | Fewer version bumps | **Silent data loss** when a stale or offline device imports a newer backup |

**Recommendation: C1.**

### D. Damaged records inside an otherwise good file
| Option | Benefit | Cost |
|---|---|---|
| D1: skip the invalid records, list them in the preview, import the rest | One bad record doesn't block 2,999 good ones | A partial restore, but visible and acknowledged |
| D2: reject the whole file | Never a partial restore | One typo from a hand edit makes the backup unusable until fixed by hand |

**Recommendation: D1.** Related and smaller: on a checksum mismatch, **warn and
require a confirmation; don't block.** Blocking would make every hand-edited
file unimportable.

### E. Merge only, no tombstones, so deletions can come back
Merge never deletes (I7) and doesn't track deletions. **If you delete an entry
and later import an older backup that still has it, it comes back.** Making
deletions stick needs tombstones: soft-delete rows that every query filters and
that grow without bound. That changes every delete path in the app.
- There's no "Replace" mode in v1. "Restore exactly this backup" = Delete all →
  Import. That already works with the planned features, and the delete dialog
  offers to export first.

**Recommendation: accept this.** A deleted entry coming back is easy to spot
and fix. Tombstones only pay off with sync, which is out of scope.

### F. Scope: backup reminders in this slice?
"Last exported" and the storage status in Settings (§9.4) cost almost nothing
and are in the design either way. The open question is a **proactive nudge**,
e.g. a dismissible banner on the Log screen after 30+ days and 7+ changed
entries since the last export. Failure #1 in §1 is the most likely way anyone
loses data in this app, and only a nudge addresses it.
**Recommendation: include it, minimal, in the same slice.**

---

## 14. Calls made without asking (easy to revisit)
- **Plain JSON**, not a zip container. Revisit only if binary data arrives (§12.2).
- **No encryption.** A forgotten passphrase is an unrecoverable backup, which is
  worse than what it protects against for a weight log. The file is plaintext
  health data; wherever the user stores it is their trust boundary.
- **Hand-written validators**, no zod/valibot. Three record types don't justify a
  dependency in the bundle.
- **Settings merge wholesale by `updatedAt`**, like every other record. No
  per-field merge.
- **Backups exclude device-local tables** (journal, meta). Restoring on a new
  phone mustn't claim that phone was ever backed up.

## 15. Known limitations
- Newer-wins trusts device clocks. A device with a clock years ahead wins every
  conflict. The preview flags records stamped more than a day in the future;
  nothing more.
- Records win wholesale. Two devices editing different fields of the same
  record don't combine. Single-user, so acceptable.
- On the anchor download path, "Last exported" means "handed to the browser",
  not "on disk".
- `persist()` is advisory, and WebKit may report false even for installed apps.

## 16. Module layout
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
  plan.ts        PURE: (local, incoming) → ImportPlan
  commit.ts      rw transaction: re-plan, fingerprint check, write, journal
  undo.ts        journal-based revert
  csv.ts
src/lib/files.ts       saveFile (picker / share / anchor), pickFile
src/components/ExportSheet.tsx, ImportPreview.tsx
```
`src/db/*` repositories stay the only writers for normal app flows.
`backup/commit.ts` and `undo.ts` are the only other modules that write, and
only through registry-described tables.

## 17. Test plan
| Test | Guards |
|---|---|
| Merge matrix: every row of §7.1 × each table | I6, I7 |
| Initiative conflicts: duplicate, update-overlap, insert-overlap, two ongoing, overlaps inside the backup itself, update-makes-room ordering | §7.2 |
| Round trip: generated DB states (seeded PRNG) → export → Delete all → import → deep-equal | I2, I5 |
| Self-verify catches a field the validator doesn't know | I2 |
| Golden fixtures per format version → exact DB contents (frozen) | I3 |
| Newer `formatVersion` refused, zero writes | §4 |
| Idempotency: second import is all `unchanged`, zero writes | I9 |
| Atomicity: fault injected mid-commit → DB byte-identical to before | I5 |
| Fingerprint: DB changed between preview and commit → abort | I4 |
| Undo: import → undo → DB equals pre-import; import → edit one → undo keeps the edit; undo vs. a new overlapping initiative | I8 |
| Corruption: truncated JSON, BOM, invalid UTF-8, wrong app, checksum mismatch or absent, impossible dates, `null` weights, duplicate keys | §6 |
| Completeness: `db.tables` = `BACKED_UP ∪ DEVICE_LOCAL` | I10 |
| Dexie v1 → v2 migration: seeded v1 data survives untouched | CLAUDE.md rule |
| Export never writes user tables | I1 |
| Manual §9.3 device matrix on `build && preview` | §9 |

## 18. Build order
1. **Pure core**: canonical JSON and checksum, validators, registry, `plan`,
   upgrade scaffolding. Merge-matrix tests. No UI, no DB writes.
2. **Export**: snapshot, serialize, self-verify, CSV. Freeze the v1 fixtures
   from real export output. Round-trip tests.
3. **Dexie v2** (`importJournal`, `meta`), migration test, `versionchange`
   reload.
4. **Import**: parse, commit with fingerprint, journal, undo. Atomicity,
   idempotency, and undo tests.
5. **UI**: Data section, export sheet, import preview, report with undo, status
   lines, "Export first" in Delete all.
6. **Device matrix** (§9.3) against a production build.
7. **Reminder nudge**, if §13-F is accepted.

## 19. Changes vs SPEC §6
| SPEC §6 | This design |
|---|---|
| `schemaVersion` = Dexie version | Independent `formatVersion`, bumped on any record-shape change |
| `settings` as an object | Every table is an array of records |
| No integrity check | Canonical SHA-256 checksum + counts; warn on mismatch |
| Any initiative overlap rejects the whole import | Entries always import; conflicting incoming initiatives are skipped and listed (§13-A) |
| Merge, no preview specified | Pure plan → preview → fingerprinted commit |
| No undo | Journal-based undo (§13-B, needs Dexie v2) |
| Invalid records unspecified | Skipped and listed (§13-D) |
| Export unverified | Every export self-verified through the importer |
| Download only | Save picker / share sheet / download, feature-detected; iOS-installed special case |
