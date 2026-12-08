# 49b. Hands-free logs entries (Phase 1 of the hands-free mode, 2026-11-28)

> **Switched off and back on, 2026-11-29 (owner decisions).** Build 61 shipped without hands-free: in tests against
> sentences that must not log, speech about a medicine became a bottle and ordinary talk could end a sleep or log a
> diaper. Tap and speak now reads speech strictly (section 3a), passed an independent test in Portuguese and English
> (section 3b) and is on again in the phone builds. It has not been verified on a real phone, and the known holes of
> section 3a stand.

> **Safety fix of 2026-11-29 (branch `feat/tap-questions`, section 3c):** the phone's recogniser writes no "?" for a
> question, so a command worded as a statement that could be a question ("ela dormiu", "acordou", "fez xixi", "she woke
> up", "she pooped") now writes nothing in tap and speak and says to say the command alone ("início do sono", "fim do
> sono", "fralda de xixi"; "asleep", "end of sleep", "wet diaper"). Three iPhone mishearings of a bottle and a sleep are
> read in their one position only.

> **Owner decision of 2026-11-28:** "hands-free now really logs, in the same way as the voice assistants (Alexa) do".
> Tap and speak inside the app: no wake word, no background listening. The commands are what the parser v0 already covers
> (bottle and breast feeding, sleep, diaper, the two questions) plus "undo". Still opt-in, experimental, phone apps only
> (`VITE_VOICE_LAB`), off by default. Design 49 (branch `feat/hands-free-design`) is the product design; 49a is the voice
> test this builds on (the guided test stays as it was and never writes).
>
> **Owner decision of 2026-11-28 (later the same day, policy 20):** hands-free gets "pause" and "resume", and both work
> on running timers made by anyone, not only on entries hands-free created. This replaces the note of section 4 rule 2
> that a resume would be allowed only on entries with `via: handsfree`. Section 4a is the design of record for it.
>
> **Safety fix of 2026-11-29 (branch `feat/tap-strict`, section 3a):** tap and speak wrote from sentences that must never
> log (129 of the 310 sentences of the adversarial corpus, among them "5 ml de novalgina" as a bottle, "o papai acordou"
> ending the baby's sleep, "pronto" stopping a breastfeed). It now reads what the phone heard with the strict parser of
> the wake word mode (design 51 section 5.1) and refuses what the wake mode would only write after a spoken "sim". The
> phone builds keep hands-free switched off (`code/web/.env.native`) until the owner turns it on again.

> **Medicine in the wake word mode, 2026-12-07 (owner decision, design 51 section 18.7):** the wake word (not tap and
> speak) logs "dei o remédio" / "gave the medicine" when exactly one medicine with a fixed dose is active, always after a
> spoken "sim", and reads the family's own reminders. It goes through the same runner (`handsFreeRunner.ts`, entries
> `via: handsfree`, the undo rule unchanged, entry kind `medication`). Tap and speak still refuses every medicine
> (`tapRules.ts` `TAP_TIER_B.medication`).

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
| Bottle of 20 ml or less, above 300 ml, or alternatives naming two amounts (section 3a) | Logs it | Nothing: "not logged by voice; add it in the app" / "the phone heard different amounts" |
| Start nursing "peito esquerdo" / "left side" | Timer on the side said, else opposite to the last finished feed; one running: `nursing_already_running` | Same (`suggestedStartSide`, 7 days); one running: nothing, says since when |
| Stop nursing "fim da mamada", "terminar a mamada" / "stop nursing", "end nursing" (a bare "parou" / "done" stops nothing since section 3a: "say what stopped"; "parou de mamar", "done nursing" could be questions and stop nothing since section 3c) | (no Alexa command: stopped in the app) | Stops the one running session as the app's tap does (`stoppedNursingPayload`); none: nothing; several: nothing; refused when the stop would change a value someone set (sides switched) or for a Caregiver on someone else's session (the app's lock) |
| Bare "parou" (any timers running) | n/a | Nothing: says which words to use ("parou de mamar", "acordou"); with nothing running: "nothing running to stop" |
| Fell asleep "início do sono" / "asleep" ("dormiu", "fell asleep": nothing since section 3c) | Sleep timer, kind nap or night (bed time in the last 3 h or 19:00-04:59); no `fell_asleep` marker; one running: `sleep_already_running` | Same (`inferFellAsleepKind`); no marker; one running: nothing |
| Woke up "fim do sono" / "end of sleep" ("acordou", "woke up": nothing since section 3c) | Stops the one running sleep and running night wakings (pause folded), logs `woke_up` at the stop time; none: `no_running_sleep`; several: `several_running_sleeps` | Same; each stop passes the stop rules (section 4) or nothing is written |
| Diaper "fralda de xixi" / "wet diaper" | Instant diaper `WET`/`DIRTY`/`MIXED` | Same (the type's own options) |
| Diaper without a kind | Asks | Nothing: "no diaper kind" |
| Last feed "quando foi a última mamada" | `last_feed` / `no_feeds` (30 days) | Same facts from the local log: bottle with what was drunk, breast with the side, running or not; none in 30 days: says so |
| Milk today "quanto leite hoje" | `bottle_today` | The Now card's rule (`milkFromBottles`): drunk and prepared of today's finished bottles; none: says so |
| Pause "pausar a mamada", "pausa" / "pause nursing", "pause" | (no assistant command) | Pauses the one running timer named, or the only one, exactly as the Pause tap (section 4a); none, already paused, several, or a timer it does not pause: nothing, and says why (with the time) |
| Resume "retomar a mamada", "continuar a mamadeira" / "resume sleep", "resume" | (no assistant command) | Resumes the one paused timer named, or the only one, exactly as the Resume tap (section 4a); never reopens an ended entry; none, not paused, several: nothing |
| Undo "desfazer" / "undo" | Asks to delete (`delete_requested_via`), never deletes | **Deletes** (soft) its own last entry under rule 3; else says why (section 4) |
| Medicine, dose ("dei o remédio", "5 ml of tylenol") | Logs a registered dose (Alexa, and the wake word: design 51 section 18.7) | Nothing in tap and speak, by design: "medicines are not logged by voice" |
| "apagar", "delete" | Asks to delete | Nothing: "hands-free does not delete; say undo right after its own entry" |
| Negation, another day, plan, comment, two commands, unclear number | Not understood | Nothing (parser v0 rules, 49a section 4) |
| Low confidence | n/a | Nothing when the recogniser reports a confidence above 0 and below 0.4 for the alternative used ("say it again"); 0 or none reported counts as "not reported" |

Viewer and Doctor: every write is refused ("you can only ask questions"); the two questions answer. A Doctor's patients
never reach the parents' shell anyway (CLAUDE.md).

## 3. Parser changes (`voice/commandParser.ts`, `lexicon.ts`, vectors)

- New command `undo`: an undo word (`desfazer`, `desfaz`, `desfaça`, `undo`) with only fillers (`isso`, `último`,
  `registro`, `that`, `last`, `entry`...). With any other word: `undo_alone` (nothing). As a question ("desfazer?"):
  `question`.
- New commands `pause` and `resume` with an optional `target` (`nursing`, `bottle`, `sleep`; null when none is said).
  Words, imperative and infinitive only: pt-BR pause `pausar`, `pausa`, `pause`; resume `retomar`, `retoma`, `retome`,
  `despausar`, `despausa`, `continuar`; en pause `pause`; resume `resume`, `unpause`, `continue`. A past or a state
  (`pausou`, `pausada`, `pausando`, `retomou`, `retomado`, `continuou`...; en `paused`, `pauses`, `pausing`, `resumed`,
  `resuming`, `continued`...: `pauseReport`) is a `report`, never a command, and ends the n-best walk. Targets: pt-BR
  `mamada`, `amamentacao`, `peito`, `seio` / `mamadeira` / `sono`, `soneca`, `cochilo`, `soninho`; en `nursing`,
  `breastfeed(ing)`, `breast`, `feed(ing)` (as the stop already reads them: nursing) / `bottle` / `sleep`, `nap`. The
  utterance may hold only the verb, at most one target, articles and `isso`, `timer`, `cronometro`, `por favor`,
  `lotties`, `ok` (en `the`, `it`, `that`, `this`, `timer`, `please`, `lotties`, `ok`), never the general fillers: a
  subject or "is" / "fez" ("ela pausa a mamada", "ela fez uma pausa", "she pause nursing") makes it a statement, so it
  is `pause_alone` like any other word (nothing); both verbs or two targets are
  `conflict`, a number is `stray_number`. Checked after negation, medicine, delete, undo, question, another time, plan
  and duration, so all those still win. `continua` ("still": "continua dormindo", "continua no peito") is left out on
  purpose, and so are `para`/`parar` and every stop word: a bare "parou" keeps its meaning (vector `hf-34`). Vectors
  `hf-17` to `hf-79`, `nb-10` to `nb-13` (`hf-53` on: statements and reports, fix round 1); the earlier vectors are
  unchanged. `isLoggingCommand` counts a pause or resume
  as a write (the guided test counts it as a wrong action where nothing should be logged).
- New reasons `medication` (medicine and dose words, checked first) and `delete` (`apagar`, `excluir`, `delete`,
  `remove`...). Vectors `hf-01` to `hf-16` in `handsFreeCommandVectors.json`; the existing 24 + 10 phrases are unchanged.

## 3a. The strict reading of tap and speak (safety fix of 2026-11-29)

**Why.** The parser v0 reads words by role, so any sentence that holds a command word wrote: "dei 120 ml de amoxicilina"
was a 120 ml bottle, "o cachorro fez xixi no tapete" a wet diaper, "o papai acordou" a wake-up, "pronto" a stop. The
adversarial corpus (`handsFree/adversarialCorpus.json`, 310 sentences that must never write) had 129 such writes.

**What reads now.** `understand` (handsFree/handsFreeRules.ts) and the guided test (`voiceLab/labModel.ts` `evaluate`)
both read the n-best list with `voice/tapParser.ts` `parseTapAlternatives`:

1. Every alternative is read by the strict parser (`voice/strictParser.ts` `parseCommandStrict`, the wake word mode's
   rules without the wake form, design 51 section 5.1): the parser v0 and every one of its refusals, plus a longer
   medicine and dose list (`strictLexicon.ts`; a dose verb with a temperature is a medicine), a closed vocabulary (a word
   no command has: `unknown_word`), states and copulas (`state`), other forms of the request verbs and past feed verbs
   (`report`), a sentence starting with "de", "com"... (`fragment`), a bare stop (`bare_stop`), a number of bottles
   (`count`), a number cut short (`cut_number`), an amount without "mamadeira" / "bottle" or a milk word
   (`bottle_word`), a side without a breast or feed word (`side_alone`), "troquei" without a diaper and a stop word with
   another command (`conflict`).
2. Over the list (`decideAlternatives`): a medicine or a negation in any alternative refuses; the best alternative
   decides and is never skipped for a later one; any other alternative that is a different command or a reason to do
   nothing refuses (`alternatives_disagree`). Tap and speak is stricter than the wake mode in two places: an alternative
   with a word nobody explained agrees only when it names no command at all (`unknownWithSameCommand: false`: "mamadeira
   de 120 com <a name the lexicon lacks>" under "mamadeira de 120" refuses), and an alternative with no command words
   still refuses when it holds a number or a dose verb (`holdsNumberOrDoseVerb`: "dei 5 de <name>" under "mamadeira de
   120"). So a medicine the lexicon does not list never reaches a write as an unexplained word next to a command or as an
   amount nobody explained; a bottle needs a bottle or milk word and nothing unexplained.
3. The bottle rules (what the wake mode would only write after a "sim", design 51 section 4.3 tier B; tap and speak has
   no spoken confirmation and does not get one): a bottle of 20 ml or less (`small_bottle`) or above 300 ml
   (`large_bottle`), and a list naming more than one amount (`amounts_disagree`), write nothing and say "add it in the
   app". The limits are `BOTTLE_ASK_UP_TO_ML` and `BOTTLE_ASK_ABOVE_ML` in strictParser.ts, shared with the wake mode.

**Fix round 1 (an independent tester's sentences, `handsFree/tapReviewVectors.json`).** On top of the strict rules,
every alternative gets the rules of tap and speak (`tapParser.ts` `tapRefusal`):

- `report` for any command that writes, not only a sleep: a comment on how much or how well (the parser's quality words,
  "muito", "demais", "a lot", "so much"; "direito" stays a side, and "bem" right before "molhada" / "suja" says how the
  diaper is) or about the day ("hoje", "today", "tonight"): "ela fez muito xixi hoje", "she pooped a lot today",
  "mamadeira de 150 hoje";
- `cut_short`: the sentence ends on a connector, a preposition or an article ("de", "com", "e", "o", "a", "no", "pra"...;
  "of", "with", "and", "the", "to"...), for every command: the recogniser may have cut it before the word that mattered
  ("mamadeira de 120 com", "dei 100 ml de leite com", "bottle of 120 of");
- `formula_dose`: a dose verb ("dei", "deu", "tomou"..., "gave"...) with "fórmula", no bottle word ("mamadeira",
  "bottle"), no "leite" / "milk" anywhere, and an amount of 30 ml or less (after the unit: 1 fl oz counts as small) or
  none: a compounded medicine is also a "fórmula" ("dei 30 da fórmula", "dei 25 ml da fórmula"). Fix round 2
  (orchestrator decision): a larger amount is how people log a formula bottle, so "deu 120 de fórmula", "dei 90 ml de
  fórmula", "deu 60 de fórmula", "gave 120 ml of formula", "she had 4 ounces of formula" write, as do "mamadeira de 90
  de fórmula" and "90 ml bottle of formula";
- `question`: "já" ("ela já acordou", "ela já fez xixi") and the English "yet", and a question tag at the end ("she woke
  up right", unless it is the side of a breastfeed);
- `instruction`: an order to someone to change a diaper: "troca a fralda" ("troca de fralda" is the noun and writes),
  "troque", "trocar", "change the diaper" ("diaper change" writes); "troquei a fralda de xixi" and "changed a wet diaper"
  still write; the imperatives of pause and resume are untouched.

Over the list, an alternative without command words is noise only with no number, no dose verb and at most one word
outside the closed vocabulary (`NOISE_MAX_UNKNOWN`): "hmm" or a lone unknown name under "fralda de xixi" is noise,
"usei <name> no nariz", "passei <name>", "applied ointment" refuse the list. The medicine list gained the forms and names
the tester used (pomada, creme, nebulizar and inalar forms, termômetro, sachê, atrovent, maresis, daktarin, amoxil,
clavulin, floratil, enterogermina, remedinho, pedialyte...; ointment, cream, shots, nebulizer, thermometer...), and
"cólica" joined "febre" as a dose context ("dei o da cólica"). Fix round 2 added "magnésia" ("leite de magnésia",
"milk of magnesia" hold the milk word, so the name refuses them as a medicine in every position of the list), bactrim,
novamox, hidrafix, tamiflu, cataflam, fluimucil, benzetacil, simeco, klaricid, manipulado / manipulada and compounded;
generic words such as "tosse", "dor" or "sono" are not medicine words (they would break normal commands). "nenê" is a word for the baby, like "neném". Pronouns stay
accepted ("ele acordou"). `tapRunner.test.ts` runs the corpus, his medicine sentences and the tier B cases through
`runHeard` on a real store, with the parser wrapped so a test can make it let a small bottle through: removing `tapGate`
or the strict reading fails it (checked by mutation).

**Known holes (accepted, fix round 2).** A lone word outside the vocabulary in a lower alternative is noise
(`NOISE_MAX_UNKNOWN`), so ["mamadeira de 120", "<a name>"] writes the bottle; trailing fillers ("aí", "então", "so")
and a leading "aí" ("aí acordou") read as fillers, so they do not refuse; pronouns ("ele acordou") were accepted (closed
by section 3c: a subject makes the sentence a possible question); a
recogniser that turns a medicine's name into a vocabulary word in the best alternative cannot be told apart.

**The plan check.** `handsFree/tapRules.ts` `tapGate` runs on the plan before the runner writes: it asks `wakeTier` (the
wake mode's tier, handsFree/wakeRules.ts) and refuses any tier B reason except the two tap and speak was approved to
write at the tap: `undo` (rule 3, also a button) and `others_entry` (stopping, pausing or resuming a timer another origin
or person started, rules 2 and 4a, policies 19 and 20). `TAP_TIER_B` decides every reason; a reason the wake mode adds
later does not compile until it is decided there. `noisy` cannot happen (no wake threshold) and would be
`low_confidence`.

**What the person reads.** Every reason has a sentence in `voiceLab.reason.*` (en, pt-BR), shown as "Nothing logged
(...)": what to say instead where it helps ("parou de mamar", "peito direito", "mamadeira de 120"), the bottle limits in
the person's units, never a medicine name, never advice. `tapPipeline.test.ts` fails for a reason without a sentence.
The screen's hint and the voice commands page say to say only the command.

**What it costs.** 24 of the 152 command vectors (`pt-num-15` "deu 90 de fórmula" refused in fix round 1 and writes
again since fix round 2) of the parser now refuse in tap and speak (states such as "mamando",
"ela está dormindo"; sides alone such as "esquerdo", "left side"; bare stops "parou", "terminou", "stop", "done"; "ela
tomou 120 ml" and "she drank about 90 ml" without a bottle word; "terminou a mamadeira de 120"; the 16 ml and 500 ml
bottles), pinned in `tapPipeline.test.ts` `TAP_REFUSES`; of the tester's 136 normal commands, the 30 that write in
no log are pinned in `NORMAL_REFUSED`; the parser vectors themselves are unchanged. Two of the 35
guided test phrases (pt 9 "mamando no lado esquerdo", en 3 "left side") are now phrases that must log nothing. The voice
commands guide lists "left breast", "done nursing" and "terminou a mamada" instead of "left side", "done" and "parou".

**Tests.** `handsFree/tapPipeline.test.ts`: the whole corpus in every log of `test/handsFreeContexts.ts`, heard alone and
as the best of a list, writes nothing (the allow list is empty, and no medicine sentence may join it); under a clean
best, only corpus sentences with no command word, number or dose verb pass as noise; synthetic medicine-like names the
lexicon cannot know, in every template, write nothing; the 152 vectors; normal commands in both languages still write;
every phrase the voice commands page and the screen's hint advertise logs or answers; the tier B cases; every reason's
sentence. `handsFreeRunner.test.ts` runs the sentences of the safety report against a real local store.

## 3b. Hands-free in English (owner request "make sure hands-free also works in English", branch `feat/handsfree-en`)

**The recogniser's language.** The parser speaks `pt-BR` and `en` (`voice/numberWords.ts` `SpeechLocale`), but a bare
`en` was refused by both phones: Android 13+ matches the tag exactly against `installedOnDeviceLanguages`, iOS against
`supportedLocales`. Two layers now resolve it:

- web (`platform/speechLocale.ts` `recognizerTag`, used by `platform/speech.ts` for the capabilities, the download and
  every listen): English is the first English tag with a region in `navigator.languages` (`en-GB`, `en-AU`...), else
  `en-US`; `pt-BR` is sent as it is. The parser still gets `en`.
- native, when the exact tag is not on the phone: Android `SpeechCodes.resolveLanguage` (pure, unit-tested in
  `SpeechCodesTest.kt`) and iOS `SpeechLocaleMatch.candidates` (pure, in `LottiesSpeechPlugin.swift`) rank the tags of
  the same primary language: the exact tag, then (English only) the device's region, en-US, en-GB and any other English.
  Android takes the best installed one, else the best scheduled for download, else the best downloadable, and uses that
  tag for the support check, the download request and the recognition; iOS takes the best with on-device recognition,
  else the best supported. Never another primary language, never server recognition, and Portuguese is never
  interchangeable: pt-PT never replaces pt-BR (only `en` is in `VARIANTS_INTERCHANGEABLE` / `interchangeable`). Both
  report the tag used as `resolvedLocale` in the capabilities. The reason a phone gives for no on-device recognition is
  shown as a sentence (`voiceLab.capabilities.reasons.*`), never the raw code.

**What English tap and speak reads differently** (`voice/tapParser.ts` `englishReading`; pt-BR and the wake mode keep
the strict reading of section 3a):

- a bottle said without the word "bottle" or "milk": a feed verb ("drank", "drunk", "had", "took", "fed", "finished";
  "gave" is not one, it is a dose verb) and exactly one number with a volume unit right after it ("she drank 90 ml",
  "she had 4 ounces", "she took 3 ounces", "fed 100 ml"), or the number and an ounce unit alone ("four ounce"); every
  word of the closed vocabulary (or a feed verb); more than 30 ml (1 fl oz, `EN_FEED_ABOVE_ML`) and at most 300 ml. Only
  a strict refusal for a missing bottle word is relaxed; a medicine, a dose word, an unknown word, a state, a comment or
  anything else stays refused, and the rules of section 3a and the bottle limits apply after it. "she had 5 ml", "she
  took 1 ounce", "gave 90 ml", "90 ml" log nothing;
- "she finished a 150 ml bottle": "finished" with the word "bottle" and its amount is the bottle, not a stop (with "Time
  bottle feedings" on it starts a timer, as any bottle does);
- "cancel that" and "scratch that", said alone, are "undo" (the same command, the same guards);
- an order to someone ("feed her on the right", "nurse her", "give him"...) is an `instruction`;
- "bottle of 1.20": a decimal with two digits or more and no unit after it is `invalid_number` ("one twenty" written as
  a decimal); "4.5 oz" and "0.25 liters" still read.

Lexicon (both modes, English only): "boob" / "boobs" as breast words of the strict side rule ("left boob"), "dozed
off", "woken up", "ozs", "millis", and "4 and a half" (`numberWords.ts`, English: a half after a number). States ("she's
asleep", "she is awake") stay refused in both languages; the sentence now says what to say ("she fell asleep", "she woke
up"). English medicine and care-product words (calpol, nurofen, gaviscon, infacol, dioralyte, piriton, sudocrem,
bepanthen, metanium, bonjela, abidec, dalivit, dentinox, movicol, lactulose, augmentin, cefdinir, omnicef, pepcid, zantac,
prilosec, desitin, aquaphor, vicks, vaccines, jab(s), mmr, teaspoon(s), tablespoon(s), sachet(s)).

**Ounces as the screen says them.** The small and large limits are compared in fluid ounces with one decimal (what
`formatVolume` shows: 0.7 fl oz or less, more than 10.1 fl oz) when ounces were said, or a bare number was read in US
units; in ml otherwise. So "bottle of 0.7 ounces" (21 ml) is refused like the sentence says.

**Tests.** `handsFree/tapEnglish.test.ts` runs the English audit (`tapEnglishVectors.json`: 259 must-not-write
sentences, 178 normal commands, 60 unit spellings, 31 recogniser lists) through the pipeline in every log and both unit
systems: nothing it must not write writes (no allow list), no sentence writes a wrong entry, and the 35 normal commands
and the unit spellings it refuses are pinned (bare "bottle", "she's asleep", "switched sides", "off the boob", "bottle of
for ounces", "40z"...). `tapRunner.test.ts` runs the must-not-write sentences and the new bottles through `runHeard`.
The pure locale functions: `platform/speechLocale.test.ts`, `SpeechCodesTest.kt` (CI "Android compile check"); the Swift
twin compiles in "iOS compile check" (no Swift test target).

**Not done.** "switched sides" (a new command), and the English recognisers' real n-best lists on a phone (unverified).

## 3c. A command that could be a question, and three iPhone mishearings (safety fix of 2026-11-29, branch `feat/tap-questions`)

**Why.** Tap and speak refused a yes/no question only by the recogniser's "?". A real iPhone test (iOS 27, pt-BR, the
on-device recogniser with `addsPunctuation = true` in `LottiesSpeechPlugin.swift`) heard "quanto leite ela tomou hoje",
"quando foi a última mamada" and "que horas são" with no "?" in any alternative (they were handled only because they start
with a question word). So "ela dormiu?" asked as a question reached the parser as "ela dormiu" and started a sleep; on
main, "ela dormiu" / "she fell asleep" started a nap, "fez xixi", "fez cocô", "she pooped", "she peed" logged a diaper and
"ela acordou" / "woke up" stopped the running sleep.

**The rule (owner approved: "dormiu" and "acordou" now ask).** The wake mode already had it (design 51 section 4.3, fix
round 1 of T4): `statementShaped`, now in `code/web/src/voice/statementShape.ts` (moved from `handsFree/wakePhrasing.ts`;
one copy, read by both modes). A sentence is statement-shaped when it holds a finite past verb (pt-BR -ou/-eu/-iu and the
irregular forms such as "fez", "deu", "dei", "foi", "troquei"; English -ed forms and the irregular past and auxiliaries,
"fell", "woke", "had", "done", "over"), a subject ("ela", "ele", "o bebê", "nenê", "she", "he", "baby", "it") or "já" /
"already" / "just". Noun forms and imperatives are not ("fralda de xixi", "início do sono", "fim do sono", "fim da
mamada", "peito esquerdo", "pausar a mamada", "asleep", "poop", "wet diaper", "stop nursing", "end of sleep", "undo").
Tap and speak strips no request verb (it refuses "marque", "log" as unknown words), so it reads the whole sentence.

**Where it acts.**
- `voice/tapParser.ts` `parseTapAlternatives`: when any alternative of the n-best list is statement-shaped (the one used,
  an agreeing one, or any other: the guard is never weakened by a clean alternative), a command that writes is refused
  with the new reason `may_be_question`. Only the two questions (`ask_last_feed`, `ask_milk_today`), which write nothing,
  still answer ("quanto leite ela tomou hoje"). The rule runs after the strict and tap rules and before the bottle limits,
  so a medicine, a negation, a disagreeing alternative or "já" keep their own reasons. The guided test reads the same
  parser, so it shows the same refusal.
- `handsFree/tapRules.ts` `tapGate`: `understand` now returns `statement`, and the plan check passes it to `wakeTier`, so a
  plan the parser let through is refused again by `TAP_TIER_B.may_be_question` (it was "never reached" before). Tap and
  speak has no confirm-before-write path: every tier B reason it does not write at the tap (all but `undo` and
  `others_entry`) is refused, and so is this one, for every write (create, stop, pause, resume and the undo's delete).
- Undo: the spoken undo words are imperatives ("desfazer", "desfaz isso", "undo", "cancel that", "scratch that"), never
  statement-shaped, so the undo is unchanged; "desfazer" with a subject was already `undo_alone`. A statement-shaped
  delete plan would be refused by the plan check like any other write. The Undo button is no speech and is unchanged.
- The rule's one change: "feed" and "breastfeed" end in -ed but are no past forms, so they no longer count ("pause the
  feed", "resume the feed", "end the feed", "breastfeed" write in tap and speak; in the wake mode they are tier A again).
  Adjectives such as "soiled", "soaked", "mixed" still count (conservative).

**What the person reads.** "Nothing logged (it could be a question; to log it, say only the command, such as “asleep”,
“end of sleep”, “wet diaper” or “stop nursing”)" / "Nada registrado (pode ser uma pergunta; para registrar, fale só o
comando, como “início do sono”, “fim do sono”, “fralda de xixi” ou “fim da mamada”)" (`voiceLab.reason.may_be_question`;
the wake mode gets a sentence for the reason too, `wakeWord.speech.refused.reason.may_be_question`, though it asks
instead). The sentences that suggested a statement now suggest a noun or an order (`state`, `bare_stop`, `instruction`,
`handsFree.nothing.ambiguous`, the screen's hint), and the voice commands guide (docs/VOICE-COMMANDS.md section 5a,
`voiceCommands.say.*`) lists only phrases that write at once: "asleep", "start nap", "end of sleep", "end nap", "end
nursing", "4 ounce bottle"; "início do sono", "começa a soneca", "fim do sono", "fim da soneca", "fim da mamada",
"terminar a mamada", "começa no peito direito".

**What it costs.** Normal commands said with a past verb or a subject now write nothing in tap and speak: "dormiu",
"acordou", "parou de mamar", "terminou a mamada", "fez xixi", "she fell asleep", "woke up", "done nursing", "she
pooped", "troquei a fralda de xixi", "changed a wet diaper", and every bottle said with a feed or dose verb ("she drank
90 ml", "she had 4 ounces", "deu 120 de fórmula", "ela tomou 120 de leite"): the English reading of section 3b now
writes only "four ounce" / "4 ounces" said alone, and fix round 2's formula bottles with "deu" / "dei" refuse. Pinned:
37 more of the 156 command vectors (`TAP_ASKS_FIRST` in `tapPipeline.test.ts`), 51 of the tester's normal commands
(`NORMAL_ASKS_FIRST`), 51 of the English audit's (`QUESTION_REFUSED` in `tapEnglish.test.ts`); nine guided test phrases
(pt 8, 10 to 15; en 6 and 7) are now phrases that must log nothing. The known hole "pronouns are accepted" of section
3a is closed: "ele acordou", "he woke up" write nothing now.

**Three iPhone mishearings (owner approved), pt-BR only** (every strict check applies to the result; "madeira" in tap
and speak only since fix round 1, `voice/tapParser.ts` `tapHeard`; the other two in `voice/tokens.ts`, both modes):
- "madeira de" right before a number (digits or number words) is "mamadeira de" ("Madeira de 210", "A madeira de 100 de
  leite materno"); "madeira" alone or before anything else stays a word no command has ("cadeira de 120", "comprei
  madeira de 2 metros" and "a madeira de 100 reais" log nothing; "madeira de 120" alone is a bottle by this rule);
- "pegou um sono" is "pegou no sono", only as that exact sequence (`PHRASES`); it is statement-shaped, so it refuses
  like "pegou no sono" in tap and speak and asks in the wake mode;
- "de forma" as the last two words right after a bottle amount ("mamadeira de 60 ml de forma", unit optional) is "de
  fórmula"; "de forma" anywhere else ("de forma nenhuma", "de forma errada", "dei 60 ml de forma") stays as it is.

"leite manteiga", "terminou a chamada" and "terminou a aula" still log nothing. No lower n-best alternative ever
rescues a refused best one, and `alternatives_disagree` and the vetoes are unchanged. Vectors `hf-80` to `hf-86`.

**Fix round 1 (an independent tester's findings, same branch).**
- *"acaba de" / "termina de" + a verb.* "acaba de dormir" ("she has just fallen asleep") was read as a stop with its
  object and **ended the running sleep** (anyone's) at once in tap and speak, and at tier A in the wake mode; "acaba de
  mamar" and "termina de mamar" stopped a breastfeed at once. Now (`voice/tokens.ts` `JUST_DID`) "acabou de" and "acaba
  de" + "dormir", "adormecer", "pegar no sono", "acordar", "mamar", "fazer" read as their finite past ("dormiu",
  "adormeceu", "pegou no sono", "acordou", "parou de mamar", "fez"), and "terminou de mamar" / "termina de mamar" as
  "parou de mamar": the meaning is the one the words say (falling asleep starts a sleep, never stops one) and the
  sentence is a statement, so tap and speak refuses it (`may_be_question`) and the wake mode asks a "sim" for that very
  command. Every other form of "acabar" / "terminar" + "de" + a verb ("termina de dormir", "terminou de acordar",
  "acabei de mamar", "acabamos de dormir", "acaba de tomar a mamadeira") is read by nobody (`Tokenized.unreadJustDid`):
  the strict parser refuses it (`report`) in both modes. "termina a mamada", "terminar a mamada", "encerra o sono" and
  "fim do sono" still write at once.
- *Subjects.* The parser's baby fillers "bebezinha", "bebezinho" and "neneca" are subjects too ("neneca peito
  esquerdo" could be a question).
- *English copula left out, and -s forms.* What the diaper is said right after the noun ("diaper wet", "her diaper
  wet", "diaper dirty", "the diaper poopy", "diaper soiled"), "gone" and "down" ("gone to sleep", "down for a nap") and
  the -s forms ("starts nursing", "nursing starts", "nap starts", "stops nursing", "nursing stops") are statements.
  "wet diaper", "dirty diaper", "wet and dirty diaper" and "diaper change wet" still write ("diaper both" too, until fix
  round 2); pt-BR "fralda
  molhada" and "fralda suja" are noun forms (the adjective follows the noun in Portuguese) and still write.
- *-ed adjectives before the diaper.* "soiled", "soaked" and "mixed" right before "diaper" / "nappy" are a noun form
  ("soiled nappy", "mixed diaper" write); after it ("diaper soiled") they stay a statement.
- *"madeira de" in the wake mode.* With the reading in the tokenizer, the wake mode's lenient n-best rule (an alternative
  with an unexplained word agrees when the parser v0 reads the same command in it) wrote ["madeira de 120", "comprei
  madeira de 120"] at once. The reading moved to tap and speak only (`voice/tapParser.ts` `tapHeard`, a rewrite of each
  alternative before every rule reads it; the guided test shares it), the stricter and simpler choice: the wake mode
  never reads "madeira" (its Vosk grammar never holds it), so "lótis, madeira de 120" writes nothing. Tap and speak keeps
  the approved readings and refuses the same lists (`alternatives_disagree`). "de forma" and "pegou um sono" stay in the
  tokenizer, shared.

Pinned changes: one more English audit command refuses ("down for a nap"),
"soiled nappy" and "mixed nappy" write again; vector `hf-80` ("Madeira de 210") is no command of the parser v0 any
more and `hf-81` is refused by the strict parser, both written by tap and speak. Tests: the fix round 1 blocks of
`tapQuestions.test.ts` (both modes, the whole "just did" family and what each one means, every log); 46 of them fail on
the code before the round.

**Fix round 2 (the same tester, last round).**
- *A stop word with a verb never stops anything* (`voice/strictParser.ts` `stopsAVerb`, pt-BR, both modes, one
  structural rule): the parser read any stop word next to "dormir" or "mamar" as the stop of that activity, so "acaba de
  pôr pra dormir" and "termina de pôr pra dormir" ended the running sleep, "acaba de pôr pra mamar" / "acaba de por no
  peito" stopped the breastfeed, and with "de" dropped or changed ("acaba dormir", "termina dormir", "acaba pra / a / e
  dormir", "acabou dormir", "acabou agora de dormir") the sleep ended too. Now a stop sentence (a nursing stop or a sleep
  end) with any infinitive that is not a stop word itself ("pôr", "colocar", "dormir", "mamar"...) is refused
  (`bare_stop`: "say “fim da mamada” or “fim do sono”"), for every stop word the parser knows ("acaba", "termina",
  "encerra", "finaliza", "fim", "pronto", "para"...), except "parar" / "parou" / "para" / "pare" + "de" + "mamar" /
  "dormir", which stop what they say. The "just did" phrases are read before the rule. "pôr" also counts as an
  infinitive for the "just did" check. A stop of an activity noun still writes ("fim do sono", "encerra o sono", "encerrar
  o sono", "termina a mamada", "terminar a mamada", "fim da mamada", "parar de mamar"). "parou de dormir" is the wake-up
  it says, a statement: refused at the tap, asked first in the wake mode. "terminar de mamar" and "acabar de mamar" (a
  stop before fix round 1) stay refused (`report`): they are no reading of the rule and are left out on purpose.
  English needs no such rule: a verb after its stop words ("done putting her down") is outside the closed vocabulary.
  `tapQuestions.test.ts` enumerates every stop word x {de, pra, a, e, nothing} x {dormir, mamar, pôr pra dormir, pôr no
  peito, colocar pra dormir} in every log, both modes.
- *What the diaper holds after the noun* (English): every diaper-kind word of the parser (wet, pee, wee, urine, poop,
  poo, poopy, dirty, soiled, soaked, messy, both, mixed...) right after "diaper" / "nappy" or with one word between is a
  statement ("diaper pee", "nappy poo", "diaper both"); the noun compound "diaper change" is not ("diaper change wet",
  approved in fix round 1 of PR #135, still writes). The parser vector `en-var-14` "diaper both" now refuses in tap and
  speak (pinned in `TAP_ASKS_FIRST`).
- *Wake pt-BR noise with a number*: a later alternative the parser v0 reads no command in but that holds a number or a
  dose verb refuses a command (`wakeParser.ts` `withoutNumberNoise`, tap and speak's noise rule, its number part), so
  ["mamadeira de 120", "madeira de 2 metros"] writes nothing; a lone noise word ("hmm") still does not refuse.

**Tests.** `handsFree/tapQuestions.test.ts`: every question-shaped command of both languages (subject, "já" / "already" /
"just" variants) in every log, with and without running timers, alone and anywhere in the n-best list, writes nothing,
while its noun or imperative form writes at once; the two questions answer; the undo words undo; `tapGate` refuses every
kind of write with the signal; the three mishearings with their negative cases and every strict check. `tapRunner.test.ts`
runs the same sentences through `runHeard` on a store, and makes the parser let one through to show the plan check.
Removing the rule (parser and plan check) fails 77 of the two files' tests; removing only the parser rule fails 5,
only the plan check 10 (checked by mutation).

**Privacy.** No new data flow, store or recipient: the policy is unchanged.

## 4. The command layer and the hard rules

One pure module decides, one module writes:

- `code/web/src/handsFree/handsFreeRules.ts` (pure, no I/O, no clock): `understand` (n-best list to one command through
  the strict reading of section 3a, with the running timers and the confidence) and `planHandsFree` (command + snapshot of the local log to an outcome and a list of
  writes: create, stop, pause, resume, delete). Every rule below is here and is unit-tested (`handsFreeRules.test.ts`,
  `pauseRules.test.ts`).
- `code/web/src/handsFree/handsFreeRunner.ts`: the only writer. In one Dexie transaction it reads the snapshot, plans,
  passes the plan through `tapGate` (section 3a), and applies the plan with `createEvent`, `editEvent` (the stop: end + payload), the app's own `pauseTimer` and
  `resumeTimer` (section 4a; the written payload must equal the planned one or the transaction rolls back) and
  `deleteEvent` only. Guard:
  `handsFree/onlyWriter.test.ts` fails if any other source of `handsFree/`, `voiceLab/` or `voice/` writes (app write
  commands, the store's write calls, the outbox), if the runner uses another command, or if anything but
  `voiceLab/useHandsFree.ts` calls the runner (the guided test never does).
- `code/web/src/handsFree/lastWrite.ts`: what hands-free last wrote on this device, kept per account in the device's
  storage (`settings/handsFreeLastWrite.ts`, key `lotties.hands-free.last-write`: kind, account, baby, event id, entry
  kind, when, edit stamp; never anything said), validated on read (corrupt or foreign data is "nothing to undo"),
  cleared at sign-out and on an account switch (`session/deviceState.ts`) and when hands-free is switched off.

**Rule 1, the origin marker.** Every entry it creates carries `via: "handsfree"` (including the `woke_up` marker). A stop,
pause or resume of an entry another origin made adds `updated_via: "handsfree"` and keeps that entry's `via`; changing
its own entry changes no marker (the assistants' `AssistantOrigin.Changed`). The web shows "Added by Hands-free" /
"Adicionado por Mãos livres" and "Changed by Hands-free" / "Alterado por Mãos livres" (`assistants.origin.*`; it read
"Finished by Hands-free" in policy 19, which would be false on a timer hands-free paused that still runs, or one a person
stopped after it; Alexa's "Finished by Alexa" is unchanged, Alexa only stops; the line shows "Added by ..." when the entry has a `via` (that mark wins), so "Changed by Hands-free" shows only on an entry made in the app; an entry Alexa, Siri or Android made still reads "Added by Alexa") wherever the assistants'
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

**Rule 2, only stops, pauses and resumes on others' entries.** On an entry it did not create, the only changes are
stopping it while it runs, and pausing or resuming it while it runs (section 4a; owner decision of 2026-11-28, which
replaced the earlier note that a resume would be allowed only on entries with `via: handsfree`). Every stop must pass
`stopsOnly`: same type, start and note; the end at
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
marker it logs, is never reverted: `undo_stop`; nor a pause or a resume, `undo_pause`, also when it paused or resumed an
entry it had just created: the last thing was then not a creation, and the slot keeps kind `paused` / `resumed`); same account (the device database name) and same baby; at most 60
minutes since hands-free created it (`undo_expired` after); still marked `via: handsfree` and with the edit time
hands-free wrote, so any edit by a person, here or synced from another phone, refuses it (`undo_edited`); the person's
own entry and one she may change (`undo_not_own`); a role that logs (`not_allowed`). One level: after an undo the slot is
empty, so a second undo says "nothing to undo" and never walks back to older entries; an entry already deleted is
"nothing to undo". The slot survives the app being closed or killed by the phone, so the 60 minutes are real; it is
forgotten at sign-out, on an account switch and when hands-free is switched off. This is a deliberate
exception for hands-free; the remote assistants still never delete (design 32 section 5.3, CLAUDE.md).

## 4a. Pause and resume (owner decision of 2026-11-28, policy 20)

**What the app itself pauses.** Every running timer card on Now (`RunningNow` `RunningCard`: sleep, night waking, a
running bottle and any other timer), the nursing card (`NursingCard`), the mini bar and the timer sheet have Pause and
Resume (`useTimerCommands` -> `pauseTimer` / `resumeTimer`). Hands-free reaches four of them: a running **breastfeed**
(feeding type, `method: breast`), a running (timed) **bottle** (feeding type, `method: bottle`), a **sleep** timer (nap, night or no kind) and a **night waking**. A night waking is a timer of
its own while the night sleep keeps running (the app's Night waking action, `now/sleepToggle.ts`), so "sono" / "sleep"
names the sleep only; a waking has no word and is reached only by a bare "pausar" / "retomar" when it is the only
running timer. **Excluded:** every other running timer (pump, tummy time, a custom type): no word names them, so they are
never written; they still count as possible meanings of a bare command (so they make it ambiguous instead of being
silently skipped), and when one is the only candidate the answer is `pause_unsupported` ("use the app"). Nothing is
invented: no kind gets a pause the app does not have. An ended or deleted entry is never a candidate, so a resume never
reopens a stopped one.

**Which one.** With a kind named, candidates of a pause are the running timers of that kind that are not paused, of a
resume the paused ones. Without a kind (bare "pausa" / "retomar"), it acts only when exactly one timer runs at all, paused
or not and of any kind (other timers included): it never picks by pause state, so with a paused breastfeed and a running
sleep a bare "pausa" writes nothing, and "pausa o sono" then "pausa" never reaches the night waking. Exactly one is
written. Otherwise nothing, with the reason:

| Situation | Outcome (nothing written) |
| --- | --- |
| No running timer of that kind (none at all for a bare command) | `pause_nothing_running` ("no breastfeed is running") |
| The only one of that kind is already paused (pause) / not paused (resume) | `already_paused` with the pause start / `not_paused` with the start time |
| Several of the kind named, all in the other state | `none_to_pause` / `none_to_resume` |
| Two or more candidates of the kind named | `several_timers` with the count |
| Bare: two or more running timers, whatever their state or kind | `several_timers` with the count: "say which, such as “pause nursing”" |
| Bare: the only running timer is one hands-free does not pause | `pause_unsupported` |
| Bare: the only running timer is already paused / not paused | `already_paused` / `not_paused`, with the time |
| The app's lock (below) | `locked` |
| The write would change a value someone set (below) | `pause_changes_entry` ("do it in the app") |

**What is written: exactly the tap.** The payload comes from the pure functions the taps use,
`code/web/src/timers/pausePayload.ts` (`pausedPayload`, `resumedPayload`, now also called by `pauseTimer` /
`resumeTimer`), over `timers/pauseMath.ts` and `events/bottleSegments.ts`; the runner applies it with the app's own
`pauseTimer` / `resumeTimer` (given the origin mark as `updatedVia`), inside the transaction that planned it, and throws
(rolling back) if the stored result is not the planned payload. Members written per kind (besides the local edit stamp,
`updatedAt` / `clientUpdatedAt`, as every edit):

| Kind | Pause writes | Resume writes |
| --- | --- | --- |
| Breastfeed | `paused_at` (the moment of the command) | `paused_at` removed; `paused_seconds` + the pause (at most 86 400); `pause_count` + 1 (at most 100); `side_since` moved forward by the pause (the open side's clock never counts paused time) |
| Bottle (built-in feeding type) | `paused_at`; `segments`: the open drinking stretch closed with its level unknown (appended, or the last extended at the cap of stretches), as the tap; the level is asked in the app, never by voice | `paused_at` removed; `paused_seconds`; `pause_count` |
| Bottle of a baby's own feeding type | `paused_at` (the tap writes no stretches there) | as above |
| Sleep (nap, night) and night waking | `paused_at` | `paused_at` removed; `paused_seconds`; `pause_count` |
| Every kind, on another origin's entry | + `updated_via: "handsfree"` (only where it was empty) | + `updated_via: "handsfree"` (only where it was empty) |

**The guard (`pausesOnly`, pure).** Same type, start and note; still running (no end); a pause: not paused before,
`paused_at` after, at or after the start and at most 5 minutes past now; a resume: paused before, no `paused_at` after.
`paused_seconds` and `pause_count` never decrease (read and raw values). A bottle's `segments` stay present and only grow
(`historyOnlyExtends`: no stretch but the last changes its time or begin), and only a bottle may change them. On a
resume, `side_since` stays present and only moves forward. Every other member stays exactly as stored, present or
absent, empty values included (nothing is filled); `updated_via` may only appear as `handsfree` where it was empty. So a
pause or resume that would change a value someone set is refused (`pause_changes_entry`): a stored `updated_via` of
another origin, or a stored `paused_seconds` above the bound (the tap's fold would lower it). Tests in
`pauseRules.test.ts` (every member, every direction) and `pauseRunner.test.ts` (the same payload as a tap on a twin
store, for a bottle and a breastfeed).

**Roles.** The app's lock for the Pause and Resume buttons (`canControlTimer`, the `EventAccess.controlLockedBy` of
Now), then the API's rule for this very write (`canChangeEvent` or `isRunningControlChange`, the API's
`RunningEventControl`). A Caregiver pauses and resumes someone else's sleep, night waking and bottle, never someone else's
breastfeed (its resume moves `side_since`, so the app locks both buttons), and her own anything; Viewer and Doctor write
nothing (`not_allowed`). The server accepts these writes unchanged: `RunningEventControl` allows the pause keys and the
stretches and the filling of `updated_via`, and `AppOrigin.Sanitize` lets `updated_via` become `handsfree` on a stored
event (`Lotties.Domain/Assistants/AppOrigin.cs`; no server code changed, only its comment).

**Undo and stop.** A pause or resume is never reverted by "undo" (`undo_pause`, rule 3). "Stop nursing", a bare "parou"
and "woke up" on a paused timer work as before: the stop folds the open pause (`stopsOnly` allows the pause keys).

**Opt-in.** The stored opt-in value is now `logs-pauses`; `on` (policy 18) and `logs` (policy 19) read as off with
"Hands-free changed: it now logs entries and can pause and resume running timers, also ones someone else started. Turn
it on again if you want to use it." A person who agreed to "it only stops others' timers" is not silently widened to
pausing them; she reads the new explainer and turns it on again.

## 5. Privacy

Policy 19 (minor, consent `2026-11-28.2`), audit section 22, `legal/dataFlows.ts` (`savedEntries: 'spokenCommands'`).
Pause and resume: policy 20 (minor, consent `2026-11-28.3`), audit section 23: the policy now says it can stop a running
breastfeed or sleep and pause or resume a running breastfeed, bottle, sleep or night waking, including one another person
started, without changing anything else someone logged, and marks such an entry "changed by hands-free".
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
- Pause and resume (section 4a): night wakings are reached only by a bare command when nothing else runs; a bare
  command needs a single running timer in total (fix round 1: never picks by pause state); other timers are never
  written and make a bare command ambiguous; past forms and statements are reports; "feed" / "mamada" name the breastfeed (as the stop reads them); a pause or resume word
  with any other word writes nothing; the origin line reads "Changed by Hands-free" in every state (only where no
  `via` wins); the opt-in is asked
  again; the bottle's level is never asked by voice (left unknown, as when the tap's question is dismissed).

## 8. Checking it

| What | How |
| --- | --- |
| Rules, runner, guard, the strict pipeline and the corpus | `npx vitest run src/handsFree` |
| Parser vectors | `npx vitest run src/voice` |
| Page, route, opt-in, Now button, build switch | `npx vitest run src/voiceLab` |
| Origin line | `npx vitest run src/events/assistantOrigin.test.tsx` |
| Server origin rule | `dotnet test code/api/Lotties.sln --filter AppOriginTests` |
| Catalog drift (phrases parse to their command) | `npx vitest run src/assistants` |

## 8a. Phrases added by an admin (design 53)

Tap and speak also reads the admin-published voice phrases (docs/design/53-voice-synonym-catalog.md, cached by
`voice/phrases/useVoicePhrases.ts`), but only questions and trusted phrases (`phrasesForTap`): it has no spoken "yes", so
an untrusted phrase that writes gets the built-in refusal (`TAP_TIER_B.added_phrase` is the guard). Phrases only map to
existing commands; medicine, undo, negation and delete stay locked, and every entry still goes through
`handsFreeRunner.ts` with `via: handsfree`. The Voice commands page lists them under "Also understood".

## 9. Unverified

Everything on a real phone: the recogniser's confidences (the 0.4 threshold), its n-best lists in noise, the native
plugin (never compiled here, 49a section 9), the time from speech to the written entry, and how a synced edit from
another phone arrives before an undo. Pause and resume: how the recognisers write "pausa" / "pause" and "retomar" /
"resume" (never heard on a device), and a pause that crosses a sync with a stop or a pause from another phone (the
last-write-wins rule of the sync contract applies; only tested on one local store). The phrases in the catalog ran only against the parser, the pipeline tests and a scripted recogniser. The strict
reading (section 3a): how often a real recogniser's n-best list holds an alternative that makes a clear command refuse (a
homophone with an unknown word and the same command, a stray number) is unknown, so tap and speak may refuse more on a
phone than the tests show. The question rule (section 3c): which questions each phone's recogniser writes without a
"?" is known only for the three iPhone sentences of the report; the three mishearings were heard on one iPhone only.
