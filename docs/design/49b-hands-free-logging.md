# 49b. Hands-free logs entries (Phase 1 of the hands-free mode, 2026-11-28)

> **Switched off on 2026-11-29 (owner decision).** The phone builds no longer set `VITE_VOICE_LAB`, so releases built
> from now on hold neither hands-free nor the voice test. Reason: in tests against sentences that must not log, speech
> about a medicine ("5 ml de novalgina") became a bottle, and ordinary talk could end a sleep or log a diaper. Turn it
> back on only after the parser fix passes an independent test. Entries already logged stay and keep their label.
> The text below describes the mode as built.

> **Owner decision of 2026-11-28:** "hands-free now really logs, in the same way as the voice assistants (Alexa) do".
> Tap and speak inside the app: no wake word, no background listening. The commands are what the parser v0 already covers
> (bottle and breast feeding, sleep, diaper, the two questions) plus "undo". Still opt-in, experimental, phone apps only
> (`VITE_VOICE_LAB`), off by default. Design 49 (branch `feat/hands-free-design`) is the product design; 49a is the voice
> test this builds on (the guided test stays as it was and never writes).

## 1. What changed

| Before (49a, policy 18) | Now (49b, policy 19) |
| --- | --- |
| "Try it" showed what Lotties *would* log | **Speak** logs at once (or says why not) and shows what it did, with **Undo** |
| Explainer: "records nothing, changes no baby data" | Explainer: it logs entries for the baby on screen, marked "Added by Hands-free"; it only stops running feeds or sleeps; undo removes only its own last entry within 60 minutes; the guided test logs nothing |
| Opt-in stored as `on` | Stored as `logs`; `on` reads as off with "Hands-free changed: it now logs entries" so nobody is opted in silently |
| No baby data read | Reads the selected baby's local log (running timers, last 30 days) |
| Reached from Settings only | Also a **Hands-free** button at the top of Now, only when the switch is on (nothing changes on Now otherwise) |
| No dry run needed | The guided test is the no-write mode; Speak has no dry-run toggle (one meaning per mode) |

## 2. Behaviour per command (mirrors `Application/Assistants`, design 32 section 5)

All writes go through the local store and outbox (client GUIDs, idempotent upserts, soft delete) and so work offline.
"Nothing" rows write nothing. Times are the tap moment; the baby is the one on screen.

| Command (pt-BR / en examples) | What Alexa does | What hands-free does |
| --- | --- | --- |
| Bottle "mamadeira de 120 ml" / "bottle of 120 ml" | Instant bottle, all drunk; with "Time bottle feedings" a running bottle with `amount_ml`; formula names the current formula; several may run | Same, from the device's copy of the setting (`presets/timeBottlesStorage.ts`); payload checked with `validatePayload` like the Feed tray |
| Bottle without an amount / outside 1-500 ml | Asks for the amount / `invalid_amount` | Nothing: "say the amount" / "outside the amounts accepted by voice" |
| Start nursing "peito esquerdo" / "left side" | Timer on the side said, else opposite to the last finished feed; one running: `nursing_already_running` | Same (`suggestedStartSide`, 7 days); one running: nothing, says since when |
| Stop nursing "parou de mamar", bare "parou" with only a feed running / "stop nursing", "done" | (no Alexa command: stopped in the app) | Stops the one running session as the app's tap does (`stoppedNursingPayload`); none: nothing; several: nothing; refused when the stop would change a value someone set (sides switched) or for a Caregiver on someone else's session (the app's lock) |
| Bare "parou" with a feed and a sleep running | n/a | Nothing: ambiguous, says which words to use |
| Fell asleep "dormiu" / "fell asleep" | Sleep timer, kind nap or night (bed time in the last 3 h or 19:00-04:59); no `fell_asleep` marker; one running: `sleep_already_running` | Same (`inferFellAsleepKind`); no marker; one running: nothing |
| Woke up "acordou" / "woke up" | Stops the one running sleep and running night wakings (pause folded), logs `woke_up` at the stop time; none: `no_running_sleep`; several: `several_running_sleeps` | Same; each stop passes the stop rules (section 4) or nothing is written |
| Diaper "fralda de xixi" / "wet diaper" | Instant diaper `WET`/`DIRTY`/`MIXED` | Same (the type's own options) |
| Diaper without a kind | Asks | Nothing: "no diaper kind" |
| Last feed "quando foi a última mamada" | `last_feed` / `no_feeds` (30 days) | Same facts from the local log: bottle with what was drunk, breast with the side, running or not; none in 30 days: says so |
| Milk today "quanto leite hoje" | `bottle_today` | The Now card's rule (`milkFromBottles`): drunk and prepared of today's finished bottles; none: says so |
| Undo "desfazer" / "undo" | Asks to delete (`delete_requested_via`), never deletes | **Deletes** (soft) its own last entry under rule 3; else says why (section 4) |
| Medicine, dose ("dei o remédio", "5 ml of tylenol") | Logs a registered dose (Alexa only) | Nothing, by design: "medicines are not logged by voice" |
| "apagar", "delete" | Asks to delete | Nothing: "hands-free does not delete; say undo right after its own entry" |
| Negation, another day, plan, comment, two commands, unclear number | Not understood | Nothing (parser v0 rules, 49a section 4) |
| Low confidence | n/a | Nothing when the recogniser reports a confidence above 0 and below 0.4 for the alternative used ("say it again"); 0 or none reported counts as "not reported" |

Viewer and Doctor: every write is refused ("you can only ask questions"); the two questions answer. A Doctor's patients
never reach the parents' shell anyway (CLAUDE.md).

## 3. Parser changes (`voice/commandParser.ts`, `lexicon.ts`, vectors)

- New command `undo`: an undo word (`desfazer`, `desfaz`, `desfaça`, `undo`) with only fillers (`isso`, `último`,
  `registro`, `that`, `last`, `entry`...). With any other word: `undo_alone` (nothing). As a question ("desfazer?"):
  `question`.
- New reasons `medication` (medicine and dose words, checked first) and `delete` (`apagar`, `excluir`, `delete`,
  `remove`...). Vectors `hf-01` to `hf-16` in `handsFreeCommandVectors.json`; the existing 24 + 10 phrases are unchanged.

## 4. The command layer and the hard rules

One pure module decides, one module writes:

- `code/web/src/handsFree/handsFreeRules.ts` (pure, no I/O, no clock): `understand` (n-best list to one command, with the
  running timers and the confidence) and `planHandsFree` (command + snapshot of the local log to an outcome and a list of
  writes: create, stop, delete). Every rule below is here and is unit-tested (`handsFreeRules.test.ts`).
- `code/web/src/handsFree/handsFreeRunner.ts`: the only writer. In one Dexie transaction it reads the snapshot, plans,
  and applies the plan with `createEvent`, `editEvent` (the stop: end + payload) and `deleteEvent` only. Guard:
  `handsFree/onlyWriter.test.ts` fails if any other source of `handsFree/`, `voiceLab/` or `voice/` writes (app write
  commands, the store's write calls, the outbox), if the runner uses another command, or if anything but
  `voiceLab/useHandsFree.ts` calls the runner (the guided test never does).
- `code/web/src/handsFree/lastWrite.ts`: what hands-free last wrote on this device, kept per account in the device's
  storage (`settings/handsFreeLastWrite.ts`, key `lotties.hands-free.last-write`: kind, account, baby, event id, entry
  kind, when, edit stamp; never anything said), validated on read (corrupt or foreign data is "nothing to undo"),
  cleared at sign-out and on an account switch (`session/deviceState.ts`) and when hands-free is switched off.

**Rule 1, the origin marker.** Every entry it creates carries `via: "handsfree"` (including the `woke_up` marker). A stop
of an entry another origin made adds `updated_via: "handsfree"` and keeps that entry's `via`; stopping its own entry
changes no marker (the assistants' `AssistantOrigin.Changed`). The web shows "Added by Hands-free" / "Adicionado por Mãos
livres" and "Finished by Hands-free" / "Finalizado por Mãos livres" (`assistants.origin.*`) wherever the assistants'
origin shows (day row, event sheet, read-only sheet); the editor keeps the members through a normal edit, as for
assistant entries. Sync and backup carry the payload as is (no change needed). **Server:** `PUT /events/{id}` now
sanitizes the origin members (`Lotties.Domain/Assistants/AppOrigin.cs` `Sanitize`, called by
`EventService.UpsertFromAppAsync`): on a new event `via` and `updated_via` may be absent or `handsfree` and there is no
delete request; on a stored event `via` and the delete request (`delete_requested_via`, `delete_requested_at`) stay as
stored or are removed (Keep), and `updated_via` may also become `handsfree`. Any other value is **replaced by the stored
one, or dropped** when the stored event (or a new one) has none; a write is never refused for it. So the app can never
claim Alexa, Siri, Android or an AI assistant nor create a deletion request, and no real change is lost: the web outbox
dead-letters a 400 (`sync/failures.ts`: 4xx is permanent) and the app has a path that copies a whole payload into a new
event (`restoreDeletedEvent`, the Undo of a delete, `now/nightEndsWakeUp.ts`), which now stores the copy without the
assistant's marks instead of failing. The sanitized payload is what is stored and returned; an allowed request keeps its
exact representation; a replay gives the same sanitized payload (same representation, no new timestamp); a stale write
is still ignored by the last-write-wins rule, so a Keep followed by an older offline edit carrying the request keeps the
request removed, and a newer edit carrying it is applied without it (`AppOriginTests`). Before this change the server
accepted any client value. The assistant adapters (command layer), the demo and a backup restore write through
`UpsertAsync` and are not sanitized. Alexa and MCP behaviour is unchanged.

**Rule 2, only stops on others' entries.** On an entry it did not create, the only change is stopping it while it runs
(there is no pause or resume command in this version; when one is added, a pause follows the stop rule and a resume is
allowed only on entries with `via: handsfree`). Every stop must pass `stopsOnly`: same type, start and note; the end at
or after the start and at most 5 minutes ahead; a bottle's history only grows; every stored value that is not empty stays
equal, except the timer's own running state: `paused_at`, `paused_seconds`, `pause_count` (the folded pause, as Alexa's
stop), `segments` (a bottle's stretches, as Alexa's stop) and `side_since` (the open nursing segment, removed when it
closes). New members may fill what was empty. Exactly what each stop writes:

- Sleep and night waking stop: `endedAt`; the pause folded (Alexa sets the same); `updated_via` when another origin made
  it. Nothing else.
- Nursing stop: `endedAt`; the pause folded; `side_since` removed; `breast_left_seconds` and `breast_right_seconds`
  filled (they are absent until a side switch); `last_side` filled; `side` set to the sides used, which equals the stored
  `side` unless the sides were switched; `updated_via`. When the sides were switched, the stop would change `side`
  (to `both`) and the running side's seconds, values that are not empty: **refused** (`stop_changes_entry`, "stop it in
  the app"). Alexa has no nursing stop, so these values are the app tap's, limited to the empty ones.
- No amount, time or field of an existing entry is ever edited, and a finished entry is never touched.

Roles: the app's lock applies (`canChangeEvent`, else the running-event exception `isRunningControlChange`, the API's
`RunningEventControl`): a Caregiver may stop someone else's sleep but not someone else's nursing (its `side_since` must
change), exactly as the Now screen locks it. The server enforces the same rule on the synced write.

**Rule 3, the only delete.** "Undo" (spoken, or the Undo button: the same plan) soft-deletes the last entry hands-free
created, only when all hold: the last thing hands-free did on this device was that creation (a stop, and the wake-up
marker it logs, is never reverted: `undo_stop`); same account (the device database name) and same baby; at most 60
minutes since hands-free created it (`undo_expired` after); still marked `via: handsfree` and with the edit time
hands-free wrote, so any edit by a person, here or synced from another phone, refuses it (`undo_edited`); the person's
own entry and one she may change (`undo_not_own`); a role that logs (`not_allowed`). One level: after an undo the slot is
empty, so a second undo says "nothing to undo" and never walks back to older entries; an entry already deleted is
"nothing to undo". The slot survives the app being closed or killed by the phone, so the 60 minutes are real; it is
forgotten at sign-out, on an account switch and when hands-free is switched off. This is a deliberate
exception for hands-free; the remote assistants still never delete (design 32 section 5.3, CLAUDE.md).

## 5. Privacy

Policy 19 (minor, consent `2026-11-28.2`), audit section 22, `legal/dataFlows.ts` (`savedEntries: 'spokenCommands'`).
The audio is never kept, the recognised text stays in page memory, the entries are ordinary events with the marker. No
legal approval is claimed.

## 6. Screens

- **Settings > Experimental > Hands-free (experimental)**: the switch, the new explainer (5 points), "Open hands-free";
  an earlier opt-in shows "Hands-free changed: it now logs entries. Turn it on again if you want to use it."
- **Now**: a "Hands-free" outlined button with a microphone icon at the top, only in the phone app of a build with
  `VITE_VOICE_LAB` and only when the switch is on; lazily loaded behind the inline flag (`NowScreen.tsx`,
  `voiceLab/HandsFreeEntry.tsx`), so other builds and people with it off see Now unchanged. It opens `/lab/voice`.
- **`/lab/voice` "Hands-free (experimental)"**: "What you say is logged for {baby}, marked 'Added by Hands-free'."; modes
  **Speak** (default, real) and **Guided test** (never writes); Speak shows what the phone heard, what was done or why
  not, and Undo on the newest result while the undo rules allow it (last five results, memory only). No spoken answer
  (the voice test never spoke). The voice commands page gets a Hands-free tab in the phone apps that have it.

Screenshots (pt-BR, 360 px, generated from `/dev/voice-lab`): `docs/design/screenshots/hands-free-*.png` (gitignored).

## 7. Decisions taken here (not specified by the owner)

- Undo after a stop refuses (`undo_stop`) instead of removing an older creation: "the last record" is read as the last
  thing hands-free did, so "stop nursing" then "undo" never deletes an unrelated bottle.
- A nursing stop that would change a non-empty value (sides switched) is refused rather than relaxed.
- Low confidence: above 0 and below 0.4 for the alternative used; 0 and missing are "not reported" (engines differ).
- One undo slot for the device (not per baby); undo for another baby than the slot's says "nothing to undo".
- The slot is stored per account on the device (coordinator review: the phone often kills the app at night), with
  the same refusals after a restart.
- No dry-run toggle in Speak; the guided test is the dry mode.
- "apagar"/"delete" and medicine words get their own reasons instead of "no command words".
- The Hands-free tab of the voice commands page shows only in the phone apps of a build with it.
- The Now button sits at the top of Now (both day and night layouts), above the cards.

## 8. Checking it

| What | How |
| --- | --- |
| Rules, runner, guard | `npx vitest run src/handsFree` |
| Parser vectors | `npx vitest run src/voice` |
| Page, route, opt-in, Now button, build switch | `npx vitest run src/voiceLab` |
| Origin line | `npx vitest run src/events/assistantOrigin.test.tsx` |
| Server origin rule | `dotnet test code/api/Lotties.sln --filter AppOriginTests` |
| Catalog drift (phrases parse to their command) | `npx vitest run src/assistants` |

## 9. Unverified

Everything on a real phone: the recogniser's confidences (the 0.4 threshold), its n-best lists in noise, the native
plugin (never compiled here, 49a section 9), the time from speech to the written entry, and how a synced edit from
another phone arrives before an undo. The phrases in the catalog ran only against the parser and a scripted recogniser.
