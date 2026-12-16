# 54. Prediction verdicts: was the estimate right?

Status: built, not deployed. Extends the accuracy tracking of `prediction_outcomes` (docs/design/33-privacy-audit.md
section 20). Nothing here is shown in the app; the records exist so the estimates can be checked and improved. What they
led to in the engine (`heuristic-1.2`) and how a change is measured: docs/design/55-prediction-learning.md.

## 1. Why

An outcome used to hold only the absolute distance in minutes between the expected next start (the median) and the real
one. That number cannot say whether an estimate was right, because the app never shows an instant: it shows a window
("between 13:00 and 16:00") and, for a bottle, a range of millilitres ("60 to 90 ml"). The owner asked for each estimate to
be marked right or wrong against what the family was actually shown, with the size and direction of the error.

## 2. What is stored

Nine nullable columns on `prediction_outcomes` (migration `AddPredictionVerdicts`, in both chains):

| Column | Meaning |
|---|---|
| `earliest_next_start`, `latest_next_start` | the predicted window, stored when the estimate is recorded |
| `window_error_minutes` | signed distance from the window to the real start: 0 inside, negative before, positive after |
| `verdict` | `hit`, `miss` or `not_scored` |
| `amount_low_ml`, `amount_high_ml` | feeding only: the predicted bottle amount range (the engine's 25th to 75th percentile) |
| `actual_amount_ml` | what the baby drank in the feed that resolved the outcome (a finished bottle only) |
| `amount_error_ml` | signed distance from the range: 0 inside, negative below, positive above |
| `amount_verdict` | `hit` or `miss` |

`error_minutes` (absolute distance to the median) stays as it was.

## 3. The rules (`Domain/Predictions/PredictionVerdicts`, pure)

- **Time.** Inside the window is a hit with error 0. Outside, the error is the distance to the nearest bound. Window 13:00
  to 16:00: an entry at 17:00 is `+60`, at 12:00 is `-60`.
- **Logging gap.** When the real interval (anchor to real start) is more than 3 times the longest predicted interval
  (anchor to latest) and more than 180 minutes past it, the outcome is `not_scored`: an entry was most likely never
  logged. The factor is the engine's own `OutlierFactor`. The window error is still stored.
- **Amount.** Judged apart from the time. Range 60 to 90 ml, window 14:32 to 15:00: a feed that starts at 14:15 with 45 ml
  drunk is time `-17` (miss) and amount `-15` (miss). Only a finished bottle with a drunk amount is judged
  (`BottleAmounts.DrunkMl`); a breastfeed leaves the amount columns empty.
- **A person's answer** (`POST /predictions/feedback`) is the verdict as given, with no window error.
- An outcome with no stored window has no verdict.

## 4. When it is written

- Recording an estimate stores the window and, for a feeding, the amount range.
- The event that resolves an outcome sets the window error and the verdict in the same conditional write as the real
  start. A re-resolution by an earlier event clears the amount of the previous one.
- When that event is a finished bottle, or becomes one in a later edit, the amount, its error and its verdict are set on
  the outcomes it resolved (`TrySetActualAmountAsync`, conditional on the same real start); an edit that takes the amount
  away (reopened, amount removed) clears them.

## 5. Rows recorded before this change

`Lotties.PredictionBackfill --judge` (operator tool) fills them. It replays the engine at each entry of the baby to get the
window and amount range, uses a replayed window only when its expected start equals the stored one within one second, and
then applies the same rules. It creates and deletes nothing, changes no row that already has a verdict, and runs in one
transaction. Two extra rules for old data:

- a sleep outcome whose real start is a wake-up or night-waking entry is `not_scored` (see section 6);
- a person's answer keeps no window error: the 24 hour sentinel of "not accurate" is a miss, a real start equal to the
  expected one ("accurate") is a hit.

The API applies the same sleep rule since defect 2 was fixed (section 6): a "woke up" or night waking entry closes the sleep
estimate as `not_scored`, with no error. Sleep rows the API resolved between the first deploy of the verdicts and that fix
were judged hit or miss by such entries; they are not rewritten (a `--judge` run would re-judge them).

`--dry-run` prints the counts and writes nothing; `--before-migration` lets the dry run read a database that does not have
the new columns yet.

## 6. What the first look at real data showed

Aggregate figures from one baby with about 15 weeks of data (no entry-level data is kept in this repository).

Share of judged outcomes inside the window, per kind (the window is the 25th to 75th percentile, so a well calibrated
engine would be near 50%):

| Kind | Inside the window | Not scored |
|---|---|---|
| Feeding (time) | 47% | 3% |
| Feeding (bottle amount) | 60% | n/a |
| Diaper | 45% | 9% |
| Sleep | 45% | 20% |

Against the median, one estimate per anchor, logging gaps left out: median absolute error about 49 min for feeding,
72 min for diaper and 33 min for sleep, with a median signed error within 3 minutes of zero for all three. The engine is
not biased; its windows are a little too narrow and the intervals themselves vary a lot.

Defects found, none fixed by this change:

1. **Duplicate outcomes.** The backfill tool wrote one row per replay point, not per anchor: about 2.4 to 4.3 rows per
   anchor. Long gaps get more replay points, so they weigh more and the stored mean error is inflated (feeding 99 min
   stored against 61 min with one row per anchor; diaper 192 against 89). `GetMaeAsync` reads the inflated number.
   **Tool written, cause fixed:** section 9. The rows stay until the owner runs it.
2. **Sleep resolved by entries that are not a sleep start.** `ResolvePendingAsync` takes any entry of the type, so a
   wake-up or a night waking closes the "next sleep" estimate: about one sleep outcome in five. **Fixed:** the event
   service tells the resolver when a sleep entry is not a start of sleep (`SleepKinds.StartsSleep`), and the outcome is
   closed with `PredictionOutcome.ResolveNotScored` (the time kept, `not_scored`, no error, so it stays out of the MAE).
   It still closes the estimate: a sleep that starts later does not reopen it.
3. **Day phase stored in two spellings.** The backfill tool wrote `day`/`night`, the API writes `Day`/`Night`, and
   `GetMaeAsync` filters by the API's spelling, so backfilled rows never count in a phase bucket. The tool now writes the
   API's spelling; existing rows are not changed. **Fixed on the read side:** `GetMaeAsync` matches both spellings.
4. **`is_retrospective` and `is_top_up` are never filled**, so cluster feeds and late entries cannot be told apart.
5. **Diaper outcomes are per type only.** The app predicts wet and dirty diapers apart; the outcome does not know which.

## 7. Recording an estimate when an entry is logged

At first an estimate was recorded only when the app asked for the predictions (`GET /predictions`), so a day logged by
Alexa, a widget, a shortcut or hands-free with the screen locked left holes. Now every write through `EventService` of an
entry that started or ended in the last 24 hours also records the baby's current predictions
(`Application/Predictions/PredictionCaptureService`), once per type and anchor as before. Older entries (an import, a late
correction) record nothing.

- The engine runs through `PredictionComputation`, the same code the predictions answer uses, so the recorded estimate is
  the one the app would show.
- A logged entry carries no time zone, and the engine reads day and night and the baby's age in local time. The zone is
  the one the writer saved in her notification settings, else the single zone the baby's family members (not her doctors)
  saved. With none, or with members in different zones, nothing is recorded: an estimate computed in a guessed zone would
  not be the one shown, and judging it would measure the wrong thing. Such a family is still recorded when someone opens
  the estimates.
- The estimate is computed at the time of the write, not at the time someone looks. Whichever comes first for an anchor
  is kept.

## 8. Not done

- No accuracy query reads the verdict yet (`GetMaeAsync` is unchanged).
- No route returns these columns; the backup file and the export do not hold them.
- Running the deduplication of section 9 on the real database (an owner decision, after a backup).
- Fixing defects 4 and 5 above.
- A family with no saved time zone is not captured on a logged entry (section 7).

## 9. Removing the duplicate rows (`--dedupe`)

Defect 1: the first backfill skipped a row only when one existed for the same replay instant, so an anchor got a row at
every later entry until its next start. The backfill now keys by anchor (one row per baby, event type and anchor, the first
replay point wins, as the API records them), so a new run adds no duplicate. The rows already stored are removed by a mode
of the same tool, `Lotties.PredictionBackfill --dedupe` (`Infrastructure/Predictions/PredictionOutcomeDeduplicator`).

- **Rule (owner decision, 2026-12-16):** of each baby, event type and anchor keep the row with the oldest `predicted_at`,
  the estimate that stood when the anchor appeared; the lowest id breaks a tie. The other rows of that anchor are deleted,
  also when they predicted another start or hold another actual start or verdict (the counts say how many anchors differ).
- A row that is alone on its anchor is never touched. No row is changed, only deleted.
- **Nothing is written by default.** `--dedupe` prints counts and stops; `--dedupe --apply` deletes, in one transaction
  that rolls back unless exactly the counted rows went and the counted rows are left. A second run finds nothing.
- It prints counts only: rows seen, anchors (rows kept), anchors with duplicates, how many of those differ by predicted
  start, by actual start and by verdict, rows to delete or deleted, rows left. `--baby-id` limits it to one baby.
- It works on the built-in database only, like the rest of the tool; a family's own store is not reached.

Order on the real database: `pg_dump` first, `--dedupe` (read the counts), `--dedupe --apply`, then `--judge` for the rows
left without a verdict. Each write is confirmed by the owner. After it the stored mean error (`GetMaeAsync`) is no longer
inflated by long gaps.
