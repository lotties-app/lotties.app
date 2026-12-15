# 55. Learning from the verdicts: heuristic v1.2

Status: built, not deployed. Follows docs/design/54-prediction-verdicts.md, which made every estimate judged right or wrong
against the window the family was shown. This document says where the estimates were wrong, how a change to the engine is
measured, what changed in `heuristic-1.2`, what was tried and rejected, and what the data cannot tell yet.

Every figure here is an aggregate over one baby (ages 3 to 18 weeks, about 3,470 entries). No entry-level data is kept in
this repository. One baby is a small sample: the changes kept are changes of structure that should hold for other babies
(time of day, how a quantile is read), not constants fitted to her.

## 1. How a change is measured

`Lotties.PredictionBackfill --evaluate` (operator tool, read only, `PredictionEvaluationService.cs`) replays a baby's history
against engine variants and prints aggregate scores.

- **No estimate sees its future.** The engine runs at every start and every end of an entry and sees only what was known at
  that instant: an entry that had not ended has no end and no drunk amount.
- **One estimate per event type and anchor**, the first the engine gives. This removes the duplicates of the stored rows
  (design 54 section 6, defect 1).
- **The real next start** is the next entry of the type; for sleep, the next entry that starts a sleep (a wake-up or a night
  waking does not count; defect 2).
- **Scored with the rules of design 54** (`PredictionVerdicts`). Every variant is scored on the same anchors: those the
  baseline judges (not a logging gap) and every variant has an estimate for.
- **Later looks** (`--looks`). The same anchor is estimated again at every later instant something was logged before the
  real start: what is shown when someone looks again. These are scored apart from the first estimates. The instants are
  those of logged entries, not random moments, and an entry is often logged shortly before the next start (the baby woke
  up, then fed); read the hit rate of this table with that in mind.
- **Tuning part and holdout.** The first 60% of the anchors by date were looked at while choosing; the last 40% (from
  2026-11-07) are reported apart. The replay itself is always time ordered.

Columns:

| Column | Meaning |
|---|---|
| hit% | share of real starts inside the window |
| early / late | misses before / after the window |
| medAbs | median absolute minutes between the real start and the expected one |
| medSgn | median signed minutes (positive: the real start came later) |
| width | median window width in minutes |
| interval | mean interval score: `width + 4 x minutes outside the window`; lower is better |

The window is the 25th to 75th percentile, so a calibrated engine hits about 50%. Hit rate alone can be raised by making
every window wider, and width alone lowered by making it narrower. The **interval score** is the proper score of a 50% window:
a wider window pays for its width, a narrower one pays four times for each minute it misses by. A variant counts only when
it lowers the interval score, and the last lines of the output give the range of that change when whole days are resampled
2,000 times (entries of one day are not independent).

Run it (the database variables are the tool's usual ones; use a restored copy, never commit its output if it is not an
aggregate):

```
dotnet run -c Release --project code/api/tools/Lotties.PredictionBackfill -- --evaluate --utc-offset-minutes -180 --details
dotnet run ... -- --evaluate --utc-offset-minutes -180 --variants v11,v11+cal,v11+cal+c120+of5
dotnet run ... -- --evaluate --utc-offset-minutes -180 --looks --variants v11,shipped+noelapsed,shipped
```

`shipped` is the engine's default options, `v11` is heuristic v1.1; changes are joined with `+` (`cal`, `c<minutes>`,
`of<factor>`, `hl<days>`, `lb<days>`, `noband`, `elapsed` / `noelapsed`).

## 2. Where v1.1 was wrong

The replay reproduces the first look of design 54: 47% feeding, 45% diaper, 46% sleep inside the window.

1. **Time of day, not age, is where the errors sit.** v1.1 cuts feeding and sleep in two at 19:00 and 07:00 and does not cut
   diapers at all.
   - Diaper, anchors from 18:00 to 20:59: 22% inside the window, real start a median of 206 minutes later than expected. The
     long night gap was estimated with the day's rhythm.
   - Feeding, anchors from 18:00 to 23:59: 30 to 35% inside, median 24 to 46 minutes late. Anchors from 03:00 to 05:59: 62%
     inside and early, a window wider than needed.
   - Sleep, anchors at night: 32% inside, median 39 minutes early. At night v1.1 reads the awake window from the day's naps.
2. **The long night stretch was thrown away as an outlier.** An interval longer than 3 times the plain median of the bucket
   is dropped. A feed at 18:30 is "day", where a 9 hour stretch is an outlier of a 3 hour rhythm. That is why feeding misses
   were late so often (313 late against 257 early).
3. **The quantile leans short and narrow.** The weighted quantile returned the first sample whose cumulative weight reaches
   the quantile. That is the lower of the two candidate samples at both ends of the window, and with few samples the 25th to
   75th percentile of the samples holds fewer than half of the next starts. Result: 45 to 47% instead of 50%, and more late
   misses than early ones.
4. **By age** the hit rate is flat (43 to 49% in every 4-week band for feeding) and the median signed error stays within 16
   minutes of zero. The 4 day half-life of the recency weight already follows the baby as she grows. There is no age band in
   which the engine is wrong in a way the other bands are not.

## 3. What changed in `heuristic-1.2`

All in `Domain/Predictions`, pure, no I/O.

1. **Time-of-day weighting for every type** (`ClockKernel`, `SampleSelector.SelectByTimeOfDay`). The day/night cut of the
   intervals is gone. An interval weighs by recency as before, times a Gaussian of the distance around the 24 hour clock
   between the time it began and the anchor's time: 1 at the same time of day, about 0.6 two hours away
   (`TimeOfDayBandwidth`, 120 min), 0.14 four hours away. When the intervals near that time of day are worth fewer than 5
   samples the width doubles once; when they still are, the weighting is dropped. Diapers and custom types get it too.
2. **Outliers against the weighted median, factor 5** (`TimeOfDayOutlierFactor`). The median is the one under the same
   weights, so the evening is compared with evenings, and the night stretch stays.
3. **Calibrated quantiles** (`WeightedStatistics.CalibratedQuantile`). Sample `i` sits at `i/(n+1)` (weighted: cumulative
   weight over total weight times `1 + 1/n`, `n` the effective sample count), values in between are interpolated. The
   expected share of next starts below the returned value is then the quantile asked for. With few samples the window
   reaches further out; with many it is the same as before.
4. For feeding and sleep, `PredictionReason.Phase` (and the `phase` stored with an outcome) is now the phase of the anchor's
   time of day when the weighting applies: which part of the day the intervals lean to, no longer a cut. Other types keep
   no phase.

5. **The time already passed counts** (`ConditionOnElapsed`, `TypePredictor.StillPossible`). Once time has passed since
   the anchor and the next start did not happen, the window is read only from the intervals at least that long: after 2
   hours without a feed, the intervals of under 2 hours no longer apply. At the anchor nothing changes. When fewer than 3
   such intervals remain (later than nearly every past one) the window stays where it was, in the past. The reason text
   and `medianGap` still tell the rhythm of every interval. Reminders do not use it (`NotificationPlanInputLoader`): they
   are planned ahead from one fixed expected start per anchor.

Not changed: confidence (still by the number of intervals read), the age-band narrowing, the 14 day look-back, the 4 day half-life, durations, the bed time, the wake window,
the diaper wet/dirty estimates, the bottle amount range, cold start. `TimeOfDayBandwidth = 0` with
`CalibratedQuantiles = false` and `ConditionOnElapsed = false` is v1.1 exactly.

## 4. Before and after

One baby, same 2,221 anchors, 52 logging gaps left out.

| Kind | Engine | hit% | early / late | medAbs | medSgn | width | interval |
|---|---|---|---|---|---|---|---|
| Feeding (1,075) | v1.1 | 47.0 | 257 / 313 | 51 | +3 | 103 | 220 |
| | v1.2 | 49.4 | 266 / 278 | 49 | +4 | 99 | 212 |
| Diaper (565) | v1.1 | 45.1 | 145 / 165 | 75 | +11 | 132 | 374 |
| | v1.2 | 52.6 | 139 / 129 | 73 | -5 | 148 | 336 |
| Sleep (581) | v1.1 | 46.0 | 183 / 131 | 32 | -4 | 53 | 140 |
| | v1.2 | 52.2 | 154 / 124 | 30 | -2 | 60 | 134 |

Change of the interval score, days resampled:

| Kind | Change | 90% range | Better in |
|---|---|---|---|
| Feeding | -8.5 (-3.9%) | -13.6 to -3.4 | 99.7% of resamples |
| Diaper | -37.9 (-10.1%) | -52.4 to -24.2 | 100% |
| Sleep | -6.1 (-4.3%) | -10.9 to -1.5 | 98.3% |

Holdout only (anchors from 2026-11-07): feeding 199 to 192 (hit 45.1 to 47.8%), diaper 375 to 306 (44.5 to 53.8%, width 124
to 125), sleep 119 to 113 (45.3 to 49.2%).

The diaper and sleep windows are wider over the whole history (132 to 148, 53 to 60 minutes): part of the gain in hit rate
is width, and the interval score already charges for it. In the holdout the diaper width is the same and the hit rate still
rises 9 points.

By age (interval score, v1.1 to v1.2; hit% in brackets):

| Age | Feeding | Diaper | Sleep |
|---|---|---|---|
| 0-3 weeks (n 57 / 24 / 24) | 188 to 192 (44 to 49) | 413 to 397 (38 to 33) | 167 to 151 (46 to 71) |
| 4-7 weeks | 220 to 216 (49 to 51) | 334 to 347 (46 to 55) | 192 to 186 (48 to 55) |
| 8-11 weeks | 259 to 246 (47 to 49) | 387 to 357 (47 to 51) | 125 to 124 (48 to 52) |
| 12-15 weeks | 190 to 170 (47 to 52) | 372 to 312 (47 to 57) | 127 to 120 (43 to 49) |
| 16-19 weeks (n 170 / 99 / 84) | 222 to 227 (45 to 43) | 400 to 319 (41 to 49) | 112 to 100 (46 to 49) |

By phase of the anchor: feeding at night 310 to 288, by day 169 to 168; diaper at night 384 to 298, by day 367 to 362; sleep
at night 158 to 139 (hit 32 to 48%, median signed error -39 to -20 minutes), by day 135 to 132.

Not better: feeding in the first and the last age band (a few points worse, each under 200 anchors), and diapers at 4 to 7
weeks.

### Later looks

9,079 later looks at the same anchors (`--looks`), scored against the same real starts. "v1.2 fixed" is v1.2
without the fifth change.

| Kind | Engine | hit% | early / late | medAbs | medSgn | width | interval |
|---|---|---|---|---|---|---|---|
| Feeding (3,272) | v1.1 | 49.0 | 320 / 1,350 | 53 | +37 | 102 | 255 |
| | v1.2 fixed | 50.4 | 338 / 1,285 | 50 | +38 | 97 | 235 |
| | v1.2 | 43.9 | 1,247 / 588 | 39 | -15 | 79 | 200 |
| Diaper (3,609) | v1.1 | 45.6 | 503 / 1,459 | 80 | +43 | 136 | 447 |
| | v1.2 fixed | 52.7 | 482 / 1,224 | 78 | +37 | 153 | 380 |
| | v1.2 | 49.3 | 1,107 / 722 | 67 | -12 | 151 | 340 |
| Sleep (2,198) | v1.1 | 47.9 | 342 / 804 | 29 | +17 | 51 | 138 |
| | v1.2 fixed | 52.8 | 285 / 752 | 27 | +15 | 53 | 130 |
| | v1.2 | 51.0 | 584 / 493 | 24 | -3 | 47 | 112 |

Interval score of v1.2 against v1.1 at later looks: feeding -21.4% (90% range -66.8 to -42.2 points), diaper -24.0%
(-137.8 to -78.3), sleep -19.2% (-34.3 to -19.3); better in every resample. Against "v1.2 fixed": -15.5%, -13.3%, -14.1%.
The median distance to the real start falls by a fifth to a quarter (53 to 39, 80 to 67, 29 to 24 minutes) and the windows
are narrower. It is better in every 4-week age band for all three kinds.

What it costs: fewer real starts inside the window for feeding (49 to 44%), and the misses turn from late to early. A fixed
window that has already passed can only be missed late; a window read from what is still possible starts after now, and an
entry logged just before the next start (see section 1) then falls before it. The interval score counts both and is lower.

## 5. Tried and rejected

Each was measured the same way and lost to the variant kept, or did not beat v1.1.

| Idea | Result |
|---|---|
| Time-of-day weighting alone, v1.1 quantiles and outlier factor 3 | Diaper and sleep better; feeding worse (+1.5%): the windows got narrower and the night stretch was still dropped |
| Calibrated quantiles alone | Hit rate +1 to +2 points for all three, interval score within 0.5% |
| Bandwidth 60, 90, 150, 180 minutes | Within noise of 120 for diaper and sleep; feeding best at 120 |
| Outlier factor 4 or 6 | Within noise of 5; 3 loses the feeding gain |
| Routine instead of rhythm: each past interval shifted by the difference between its time of day and the anchor's, so the next start is expected at the time of day it used to happen (pull 0.25, 0.5, 0.75, 1) | Hit rate up to 59 to 67%, by widening (feeding 99 to 143 min, sleep 60 to 124): interval score worse at every pull but 0.25 for feeding (-0.5%, noise). This baby follows a rhythm, not the clock |
| Half-life 2, 6, 7, 10 days; look-back 21 and 28 days | Within 1% either way; 2 days is worse. Not changed |
| No age-band narrowing | Same scores. Kept as it was |
| **Learning from the engine's own past windows.** For each past interval, where the real start fell inside the estimate the engine would have given then; the quantiles of the new estimate moved to where the past ones really fell, weighted by recency and time of day | Hit rate +1 to +3 points, by widening: interval score worse for all three (feeding 212 to 216-220, diaper 336 to 347-374, sleep 134 to 136-141). With calibrated quantiles the windows are already near 50%, so what was left to learn was noise |
| Weighting intervals by a similar bottle amount (feeding) or a similar length of the sleep before (awake window) | Worse for both (feeding 212 to 215-221, sleep 132 to 140-142) |
| Bottle amount range weighted by recency and time of day, calibrated quantiles | 93.6 to 92.8 over the whole history, 99.2 to 100.0 in the holdout: no gain. Amount range not changed |

On "learning from what was wrong against what was right, by age": the verdicts did teach where the engine was wrong, and
that is what v1.2 fixes. A second layer that corrects the windows from the past verdicts while it runs was built and
measured and does not help this baby: once the quantiles are read properly there is no steady error left for it to remove,
by age or otherwise. The engine already follows age through the recency weight. The verdicts stay the measure: the
evaluation above is how the next change is judged.

## 6. What the data cannot tell yet

- **One baby.** Every number is hers. Another baby with a different routine (breastfed on demand, no fixed bed time) may gain
  less from the time of day; the fallbacks (wider bandwidth, then none) keep v1.2 at v1.1 behaviour when the time of day
  carries no pattern. The second real baby has one week of entries; the test baby is synthetic and proves nothing.
- **Under 4 weeks and over 16 weeks**: 24 to 170 anchors per band. Differences there are not reliable.
- **The 3 month age-band edge** was crossed once. Whether the narrowing helps or hurts at an edge cannot be measured.
- **Feeding in the evening** is still the weakest point (anchors from 18:00 to 20:59: about one third inside the window). The
  next gap is either short or the whole night, and nothing known when the feed starts tells which. A window of two bounds
  cannot say "either". Not solved.
- **Bottle amount**: bottles are poured in steps (30 ml), so a 25th to 75th percentile range of 60 ml already holds 62%.
  Nothing tried made it sharper.
- **Diapers wet and dirty apart** are not in the outcomes (design 54 defect 5), so the per-content estimates were not
  measured.
- **Stored outcomes of v1.2** will only exist after it is deployed. The stored rows still have the defects of design 54
  section 6; the evaluation does not read them.

## 7. After a deploy

- New outcome rows carry `engine_version = heuristic-1.2`. Old rows are not rewritten. An estimate first recorded when
  someone opens the app some time after the anchor is now the moved window (what she was shown), not the one of the anchor;
  the capture on a logged entry (design 54 section 7) records at the anchor for most entries.
- Alexa and the MCP tools read the same moving estimate ("next feed"); reminders keep the fixed one. Compare versions only with one row
  per anchor and with sleep rows resolved by a real sleep start.
- No migration, no new stored data, no new data flow: the privacy policy is unchanged.
- The web app shows what the API returns; no web change is needed.
- To check on real use after some weeks: run `--evaluate` on a restored copy again (both engines are replayed from the
  entries, so the comparison does not depend on which engine was live).
