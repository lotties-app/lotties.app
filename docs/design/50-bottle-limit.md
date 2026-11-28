# 50. Bottle limit: until when a running bottle may still be used

Status: built on `feat/bottle-limit` (2026-11-28). Approved by the project owner. Facts only: the app shows the
time the family's rule gives, it never says a bottle is safe, good or "can be used".

## 1. What it shows

On a running bottle of the built-in feeding type (method `bottle`, still running or paused):

- the Now screen's "Running now" card (`now/ui/RunningNow.tsx`; the night view uses the same cards),
- the timer sheet (`timers/TimerSheet.tsx`), with a short source note.

| Situation | Line |
| --- | --- |
| Before the limit | quiet: clock icon, "Limit: 14:05 · 25 min left" / "Limite: 14:05 · faltam 25 min" |
| At or after the limit | highlighted, calm: info icon, semibold text on a soft warning tint with an edge bar, "Limit passed at 14:05" / "Limite passou às 14:05" (icon, words and weight change, never colour alone) |
| Breast milk, running | "Limit: 2 h after the baby finishes" (no clock time yet) |

Minutes left are rounded up, so the line never says "0 min left" before the limit. The line is plain text (no live
region); a hidden polite live region announces "Bottle limit passed at 14:05" once, when the limit passes while the
line is on screen. The "usual drinking time" (`TargetBar`, flag icon and progress bar) is unchanged and separate.
The header timer pill (`RunningTimerPill`) has no room for it and does not show it.

Source note (timer sheet only), one short paragraph:

- default in use: "Reference: CDC. Follow your pediatrician and the formula label." (breast milk: "Reference: CDC.
  Follow your pediatrician.");
- the family changed the value: "This is the limit set by your family." (never attributed to CDC);
- a formula label value: "This is the limit on the label of {name}, as entered by your family." (never CDC);
- formula and unknown content add "It counts from the start of the feeding. Time since the bottle was prepared is not
  tracked."; breast milk adds "It counts from when the baby finishes. A pause counts as finishing."; unknown content
  adds "The bottle content is not set, so the formula limit is used."

## 2. Rules (pure: `code/web/src/timers/bottleLimit.ts`, tests `bottleLimit.test.ts`)

- **Formula** (`bottle_feeding_type: formula`, or a bottle that names a `formula_id`): limit = `startedAt` + minutes,
  wall clock; pauses never extend it. Minutes: the label value of the bottle's own formula (`formula_id`; never
  another formula; an archived formula still counts, one not on the device falls through) > the baby's family setting > 60 (CDC).
- **Breast milk** (`bottle_feeding_type: breast_milk`, wins over a stray `formula_id`): limit = finish + minutes.
  Running: no finish yet ("2 h after the baby finishes"). Paused: the finish is the start of the current pause
  (`paused_at`). After a resume it goes back to "after the baby finishes". Minutes: family setting > 120 (CDC).
- **Unset or unknown content**: the formula rule without a label (family formula setting, else 60), the shorter one.
- **Which instant is "feeding started"**: the stored `startedAt`. Adjusting the start in the timer sheet, or a bottle
  logged with a past start, moves the limit with it (a past start can show the limit as already passed). The bottle
  stretches in `segments` (design 20 section 5, design 44) count their `begin` from that same `startedAt`, so they never
  change it, and their pauses do not extend a formula limit.
- Not shown for a stopped bottle, nursing, a custom feeding type, or while the baby or the formulas are still loading
  from the device database (so a label value never flashes after a default).

## 3. CDC references (checked 2026-11-28)

- Infant formula: <https://www.cdc.gov/infant-toddler-nutrition/formula-feeding/preparation-and-storage.html> — use
  prepared formula within 2 hours of preparation and within one hour from when feeding begins; throw out what is left
  in the bottle after the feeding. The app tracks only the second (from the start of the feeding) and says so.
- Breast milk, leftovers: <https://www.cdc.gov/breastfeeding/recommendations/faq.html> — leftover breast milk can
  still be used within 2 hours after the baby is finished feeding, then thrown away.
- Breast milk storage and preparation: <https://www.cdc.gov/breastfeeding/breast-milk-preparation-and-storage/handling-breastmilk.html>
  — if the baby did not finish the bottle, use the leftover milk within 2 hours.

No page contradicted the defaults (60 min from the start for formula, 120 min after finishing for breast milk).

## 4. Settings

**Per baby** (both parents see the same time), columns on `babies` (control plane, like the vaccine profile):
`formula_limit_minutes`, `breast_milk_limit_minutes` (`smallint`, `null` = default). `Domain/Babies/BottleLimits`
validates 30-240 whole minutes (`formulaLimitMinutes`, `breastMilkLimitMinutes`; 400 `validation_failed` with the
field). `PUT /api/v1/babies/{id}/bottle-limits` (Owner, Parent: `BabyPolicies.Write`, never a Doctor, so no scope),
full state, `null` restores the default; the answer is the `BabyResponse`. Every member reads both values in
`GET /babies` and `GET /babies/{id}`; a Doctor only with the `daily_log` section (`SectionView`), though she never
runs timers. The web caches them on the Dexie baby row (`fromBabyDto`, `settings/bottleLimitsApi.ts`), so the limit
works offline. Editor: Settings > Feeding > "Bottle limit" (`settings/BottleLimitsSection.tsx`): two steppers in
15-minute steps (any whole minute may be typed), "Restore default", the CDC note; read-only summary for Caregiver and
Viewer; saving needs a connection (like the vaccine profile).

**Per formula**: `formulas.label_limit_minutes` (`smallint`, `null` = not entered), `FormulaTerms.LabelLimitMinutes`
(same 30-240 rule, field `labelLimitMinutes`). The family copies it from the can in the formula sheet
(`formulas/FormulaSheet.tsx`, "Use within, from the label", empty by default, stepper starting at 60, Clear). The app
never looks it up or infers it.

**Older clients never erase the label value.** A formula `PUT` is full-state, but app versions from before this field
send no `labelLimitMinutes`. `UpsertFormulaRequest` records whether the member was in the body (its init setter, which
System.Text.Json calls only for a member it read, sets `HasLabelLimitMinutes`); without it `ToTerms(stored)` keeps the
stored value (create: none; the concurrent-create path re-reads the winner). JSON `null` clears it. A replay without the
member is a no-op (equal terms). The web sends the member only when the device knows the value (`labelLimitMinutes`
`undefined` on rows from an older server, `toFormulaUpsertRequest`). Tests: `BottleLimitEndpointTests`.

## 5. Backup, bring your own database, erasure

- Backup file (design 24, `schemaVersion` stays 1, the fields are additive): `baby.formulaLimitMinutes`,
  `baby.breastMilkLimitMinutes` and each formula's `labelLimitMinutes` (the formula section is `FormulaResponse`).
  A restore sets them on the new baby (an out-of-range value is the file's one baby issue, as for the vaccine profile).
  A merge into an existing baby leaves the baby's limits alone (like the vaccine profile) and applies a formula's label
  value only when the file carries one (a file without it, older files included, keeps the stored value). Older files
  import with the defaults. Tests in `Lotties.Api.Tests/Backups`.
- Bring your own database: `babies` is control plane (the limits stay in the Lotties database); `formulas` is a data
  plane table, so the new column has a migration in both chains (control `AddBottleLimits`, data
  `AddFormulaLabelLimit` in `Persistence/DataMigrations`, applied to each family store by the store migrator). The
  copier and the wipe work on whole entities, so nothing else changes.
- Account erasure: no new table and no column that points at a baby or a user (values on rows already erased).

## 6. Privacy

Two stored values in existing categories (the baby profile, design 33 row 3; formulas, row 5): a feeding setting the
family chose and a number copied from a label. No new recipient, third party, log, sensor or data flow: nothing leaves
the API but the existing baby and formula answers to the family's own members. The policy text, `legal/dataFlows.ts`
and the policy and consent versions are unchanged; the audit rows name the fields.

## 7. Not done

- Voice assistants and MCP do not read or speak the limit.
- No reminder or notification when the limit passes.
- Time since preparation is not tracked (the sheet says so).
