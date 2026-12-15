# Voice commands: what you can say to Siri, Alexa, Android, Hands-free and the wake word

What each voice assistant understands, what Lotties does and what you hear back. The same list is in the app:
**Settings > Voice assistants > Voice commands** (`/settings/voice-commands`), one tab per assistant, in English and
Portuguese, and on the public page `/voice-commands` (no sign-in, linked from the landing footer; same screen and
catalog). Everything here is taken from the code (sources at the end); the drift test
`code/web/src/assistants/voiceCommands.test.ts` fails when an Alexa intent, a Siri phrase, an Android shortcut or an
MCP tool is added or removed without updating the in-app list, and when a hands-free phrase listed here no longer
gives its command through hands-free's strict reading (the in-app hands-free mode of the phone apps, section 5a; its tab
shows only in the phone apps of a build with it); `code/web/src/handsFree/tapPipeline.test.ts` checks that each of them
also logs or answers through the whole hands-free pipeline.

Sample answers are the server's real sentences (the Alexa wording; Siri and Android say the same sentence) with
made-up times and amounts. Without "Say my baby's name in answers" the baby is "the baby" / "o bebê" (pt-BR answers
then simply leave the name out: "Registrei uma fralda de xixi às 15:15.").

## 1. Status per assistant (be honest)

| Assistant | Status | What the user must do |
| --- | --- | --- |
| **Alexa** | Built (skill endpoint, en-US and pt-BR models in `alexa/`). The API side is **off by default** (`Alexa__Enabled=true` turns it on), and the skill only exists for users once the owner creates it in the Amazon console and (for the public) certifies it (docs/ALEXA.md). | Enable the Lotties skill in the Alexa app and link the Lotties account. |
| **Siri** (iPhone) | Built in the iOS app: 8 spoken App Shortcuts (11 phrases) plus about 45 intents in the Shortcuts app and Spotlight, each one an MCP tool call. Needs the MCP server on and the Keycloak client of docs/MCP.md 3.4. | Settings > Voice assistants > Siri and Shortcuts > Connect Siri. |
| **Android** | Built in the Android app: 12 launcher shortcuts (touch and hold the icon, or pin to the home screen); the answer is shown in a Toast and spoken with TextToSpeech. Compiled and unit tested, **not run on a device** (design 37 section 14.4). Needs the Keycloak client of docs/MCP.md 3.5. | Settings > Voice assistants > Voice on Android > Connect voice. |
| **Google Assistant / Gemini** | **Unverified.** `shortcuts.xml` declares the App Action `actions.intent.OPEN_APP_FEATURE` with the 12 shortcuts as inventory ("Hey Google, open wet diaper in Lotties" / "Ok Google, abrir xixi no Lotties"). It needs a Play Console release and Google's review, Google may choose not to surface it, and on phones where Gemini replaced Google Assistant it is not known whether App Actions of third-party apps still run. A log started this way asks for one tap ("Log this now?"). | Nothing beyond the Android setup; may simply not work. |

| **Hands-free** (in the iPhone and Android apps) | **Experimental, unverified on real phones.** Built in the web code of the phone apps (`VITE_VOICE_LAB`, docs/design/49b-hands-free-logging.md): tap and speak inside the app, recognised on the phone (on-device only; English is asked for with the region of the phone's language list, else en-US, and the phone may serve it with another English variant it has), parsed and logged on the phone through the normal local store and outbox, so it works offline. Off by default. Not an assistant: no server, no account linking, no MCP. The native recogniser plugin was never compiled or run on a device here. | Settings > Experimental > Hands-free, read the explainer, Turn on; then the Hands-free button on Now. |

| **Wake word** ("lótis" / "Lotties", Android app; iPhone wake variant) | **Not in any published app; unverified on real phones; the iPhone code has not even compiled yet (UNVERIFIED).** Built behind the web flag `VITE_WAKE_WORD` (not set in `code/web/.env.native`) and the Android Gradle flag `LOTTIES_WAKE_WORD` (docs/design/51-wake-word.md): the Android service listens with the screen locked too and hands what it heard to the page, which parses it with the wake rules and logs through the same local store as hands-free. On the iPhone (design 51 section 17, T10, the "Lotties Wake" TestFlight variant only): the app decides on the phone, locked too, and the command waits in a file until Lotties is open (section 5b); a lock screen widget "Commands" adds Speak, Diaper and Asleep / Woke up without the wake word (section 5b, UNVERIFIED). Never on the web. | In a build that has it: Settings > Experimental > Hands-free > Listen for "lótis" / "Lotties", read the explainer, tick both boxes, download the speech model, allow the microphone and notifications, Start listening. |

What is certain on Android: the launcher shortcuts. Everything that depends on Google is marked unverified.

## 2. Safety facts (shown in the app under "Good to know")

- Answers are facts and estimates from the family's own log, never a diagnosis or medical advice.
- **Why is the baby crying** always ends with the red flags: call the pediatrician or emergency services for a fever
  (babies under 3 months need a call right away), crying you cannot soothe, refusing feeds, unusual sleepiness or
  being hard to wake, a bulging or stiff soft spot.
- **Medicines:** no assistant computes, checks or suggests a dose, or speaks an amount, unit or schedule. Only Alexa
  and the wake word (section 5b, not yet tried on a phone) have medicine commands: record that a dose of a medicine
  registered in Lotties (an active prescription) was given, and read the family's own reminders. Every reminder answer
  ends with "These are reminders of the medicines you registered in Lotties, not recommendations from Lotties. Check the
  prescription, and ask your doctor or pharmacist if you have doubts." (the wake word says "the app" for "Lotties": it
  never says its own wake word). The logged-dose answer of Alexa ends with "Lotties doesn't check or suggest doses."
  Siri, Android, tap and speak and the MCP server have no medicine command or tool by design.
- **Names:** answers say "the baby" unless "Say my baby's name in answers" is on (default off); medicine names only
  with "Say the names of my medicines in answers" (default off). Nothing anyone typed (notes, appointment titles,
  formula names, a doctor's or clinic's name, place, phone) is ever said; an appointment is described only by a known
  specialty ("with a pediatrician") or its kind.
- **Undo** never deletes: it marks the newest entry that *the same assistant* logged in the last 30 minutes as "asked to
  delete", and a person approves or keeps it in the app. If that newest entry is a wake-up, nothing changes ("can't be
  undone by voice"); an entry made by another assistant or in the app is never chosen.
- Voice needs the internet: offline, nothing is logged (Siri and Android say so). Hands-free is the exception: it
  runs on the phone and logs offline; the entries sync later.
- **Hands-free undo** is the one voice command that removes an entry (docs/design/49b section 4): only the last entry
  hands-free itself created on this phone, for the same account, at most 60 minutes old and not changed by anyone
  since; one level (a second "undo" finds nothing) and never a stop, a pause or a resume. The hands-free tab of the app shows its own notes
  under "Good to know" (no medicine, answers on screen only and never the baby's name, its undo, offline, experimental).
- Several babies: choose the one voice commands are about in Settings > Voice assistants.
- Units: what is said follows the person's units setting (Alexa takes ml or ounces for a bottle; temperatures are
  spoken in °F with US units). Siri and Android ask for ml and °C.

## 3. Alexa

Start with "Alexa, open lotties" (pt-BR: "Alexa, abrir lotes") and then the phrase, or in one go: "Alexa, tell lotties
the baby fell asleep" ("Alexa, peça ao lotes: o bebê dormiu"; recognised less often in Portuguese, docs/ALEXA.md 1).
"Help" lists what you can do. A missing value is asked for (diaper content, pain level, temperature, medicine name).

### 3.1 Log

| Intent | English example | Portuguese example | What it does | Sample answer (en) |
| --- | --- | --- | --- | --- |
| SleepStartIntent | the baby fell asleep | o bebê dormiu | Starts a sleep timer; nothing changes if one runs | Got it. The baby fell asleep at 1:10 PM. |
| SleepEndIntent | the baby woke up | o bebê acordou | Ends the running sleep, logs the wake-up | The baby woke up at 2:25 PM, after sleeping 1 hour and 15 minutes. |
| BottleIntent | log a 120 ml bottle of formula | registrar mamadeira de 120 mililitros de fórmula | Bottle now (ml or ounces; formula or breast milk); timer instead with "Time bottle feedings" on | Logged a 120 ml bottle of formula at 3:15 PM for the baby. |
| NursingIntent | start nursing on the left side | começar amamentação no peito esquerdo | Nursing timer; side said, else opposite of the last feed | Nursing started on the left side for the baby at 3:15 PM. |
| DiaperIntent | log a wet diaper (wet, dirty, both) | registrar fralda de xixi (xixi, cocô, os dois) | Diaper now | Logged a wet diaper for the baby at 3:15 PM. |
| BathIntent | log a bath / water was 37 degrees | registrar banho / a água estava a 37 graus | Bath now, water temperature if said | Logged a bath for the baby at 7:00 PM, water at 37 degrees. |
| TummyTimeIntent | start tummy time / log 15 minutes of tummy time | iniciar tempo de bruços / registrar 15 minutos de tempo de bruços | Timer, or a finished session with minutes | Logged 15 minutes of tummy time for the baby. |
| BreastPumpIntent | start pumping / pumped 100 ml on the left | começar a ordenhar / ordenei 100 ml no peito esquerdo | Pump timer with ml per side; minutes = finished | Breast pump session started for the baby at 6:00 AM. |
| BellyMassageIntent | log belly massage / belly massage for 10 minutes | fiz massagem na barriga dela / massagem na barriga por 10 minutos | Timer, or finished with minutes | Logged 10 minutes of belly massage for the baby. |
| FussyIntent | she's fussy / she was fussy for 20 minutes | ela está irritada / ela ficou irritada por 20 minutos | Fussy timer (intensity mild/moderate/intense if said), or finished | Logged 20 minutes of fussy time for the baby. |
| OutdoorIntent | went outside / log 30 minutes of outdoor time | saímos para passear / passeamos por 30 minutos | Timer, or finished with minutes | Logged 30 minutes of outdoor time for the baby. |
| NasalSuctionIntent | used the nasal aspirator | usei o aspirador nasal | Logs it now | Logged nasal suction for the baby at 3:15 PM. |
| NailTrimIntent | trimmed her nails | cortei as unhas dela | Logs it now | Logged a nail trim for the baby at 3:15 PM. |
| SkinCareIntent | put on diaper cream | passei pomada de assadura | Logs it now | Logged skin care for the baby at 3:15 PM. |
| SpitUpIntent | she spit up | ela regurgitou | Logs it now | Logged spit-up for the baby at 3:15 PM. |
| TeethingIntent | she's teething | ela está dentando | Logs it now | Logged teething for the baby at 3:15 PM. |
| MilestoneIntent | she rolled over / baby smiled for the first time | ela virou de bruços / o bebê sorriu pela primeira vez | Milestone from a fixed list (first smile, laughed, held head up, rolled over, sat up, crawled, stood up, first steps, first word) | Logged a milestone for the baby at 3:15 PM. |
| SymptomIntent | she has a cough | ela está com tosse | Symptom from a fixed list (cough, runny nose, congestion, rash, diarrhea, constipation), severity if said; a record only | Logged a symptom for the baby at 3:15 PM. |
| TemperatureIntent | her temperature is 37.5 | a temperatura dela é 37,5 | Reading as said, in the units setting; never judged, no fever threshold | Logged a temperature of 37.5 degrees for the baby at 3:15 PM. |
| BellyPainIntent | belly pain level 3 | dor de barriga nível 3 | Level 1 to 5 as said; a record only | Logged belly pain for the baby at 3:15 PM, intensity 3. |

### 3.2 Ask

| Intent | English example | Portuguese example | Sample answer (en) |
| --- | --- | --- | --- |
| LastFeedIntent | when was the last feed | quando foi a última mamada | The baby's last feed was a 120 ml bottle of formula, at 3:15 PM, 2 hours ago. |
| LastDiaperIntent | when was the last diaper change | quando foi a última troca de fralda | The baby's last diaper was a wet diaper, at 3:15 PM, 40 minutes ago. |
| SleepStatusIntent | is the baby sleeping | há quanto tempo ela está dormindo | The baby has been sleeping since 1:10 PM, for 45 minutes. |
| DiapersTodayIntent | how many diapers today | quantas fraldas hoje | The baby has had 6 diapers today: 5 wet and 2 dirty. |
| FeedsTodayIntent | how many feeds today | quantas mamadas hoje | The baby has had 7 feeds today: 4 bottles and 3 nursing sessions. |
| BottleTodayIntent | how much did she drink today | quanto ela tomou de mamadeira hoje | The baby drank 480 ml in 4 bottles today. |
| SleepTodayIntent | how much did she sleep today | quanto ela dormiu hoje | The baby has slept 4 hours and 30 minutes today, with 3 naps. |
| DaySummaryIntent | how was her day | como foi o dia dela | So far today, the baby slept 4 hours and 30 minutes with 3 naps, had 6 feeds with 480 ml in bottles, and 5 diapers. |
| WeekSummaryIntent | how was her week | como foi a semana dela | In the 7 days up to November 3, the baby slept ... with ... naps, had ... feeds with ... ml in bottles, and ... diapers. |
| NextNapWindowIntent | when is the next nap | quando é a próxima soneca | The baby's next nap window is probably between 2:10 PM and 3:00 PM. |
| NextFeedIntent | when is the next feed | quando é a próxima mamada | The baby's next feed is expected around 5:30 PM, usually between 5:00 PM and 6:00 PM. |
| NextDiaperIntent | when is the next diaper change | quando é a próxima troca de fralda | The next wet diaper is expected around 4:00 PM, usually between 3:30 PM and 4:30 PM. |
| DiapersAverageIntent | how many diapers does she use a day | quantas fraldas ela usa por dia | Over the last 7 days with diapers, the baby used about 7.3 diapers a day: about 6 wet and 2.1 dirty. |
| BottleAverageIntent | how much does she usually drink | quanto ela costuma tomar de mamadeira | The baby's last 5 bottles averaged 130 ml, and the last one was 120 ml. (Facts, not a recommendation; also matches "how much should I make for the next bottle".) |
| NextAppointmentIntent | when is the next appointment | quando é a próxima consulta | The baby's next appointment is with a pediatrician, tomorrow at 9:00 AM. |
| DueVaccinesIntent | which vaccines are due | quais vacinas estão pendentes | By the vaccine schedule, the baby has 2 vaccine doses due, 1 of them overdue: (names). You can see them in the app. |
| CryReasonsIntent | why is the baby crying | por que o bebê está chorando | From what is logged for the baby: hunger looks likely: the last feed was 3 hours ago, and the usual gap is about 2 hours and 30 minutes. This is not a diagnosis or medical advice. Call your pediatrician or emergency services if there is (red flags). |
| BabyProfileIntent | how old is the baby | qual a idade dela | The baby is 4 months old. |
| ListBabiesIntent | list my babies | listar meus bebês | You have 2 babies in Lotties. To choose the one voice commands are about, open the app, then Settings, Voice assistants. (Names only with the name setting on.) |
| SetBabyHelpIntent | switch baby | trocar de bebê | To choose the baby voice commands are about, open the Lotties app, then Settings, Voice assistants. |
| PanelIntent | show the night panel | abrir o painel noturno | Echo with a screen: the night panel (sleep, last feed and next estimate, last diaper, next nap window), no sentence. Speaker: a short spoken summary (sleep, last feed, last diaper). |

Note for Portuguese: "ela está dormindo" / "ele está dormindo" are samples of **SleepStartIntent** (they log a sleep);
ask "há quanto tempo ela está dormindo" to hear the status.

### 3.3 Undo

| Intent | English | Portuguese | Sample answer (en) |
| --- | --- | --- | --- |
| RequestDeleteLastIntent | undo the last entry | desfazer o último registro | I asked to delete the baby's last diaper change, at 3:15 PM. Nothing was deleted: open the Lotties app to approve it or keep it. Other answers: "I can't find an entry you logged by voice in the last 30 minutes, so nothing was changed."; for a wake-up: "... That can't be undone by voice, so nothing was changed." |

### 3.4 Medicines (Alexa; the wake word has its own two, section 5b)

| Intent | English | Portuguese | Sample answer (en) |
| --- | --- | --- | --- |
| MedicationIntent | gave her (medicine name as registered) | dei (nome do remédio) para ela | I recorded that a medication dose was given to the baby at 8:00 AM, as you told me. Lotties doesn't check or suggest doses. If the name is not an active prescription: "I can't find that medicine among the active prescriptions registered for the baby in Lotties, so nothing was recorded. Check the app." |
| MedicationReminderIntent | is any medicine due | tem algum remédio para dar | One medicine reminder you registered in Lotties is due now for the baby. The next one is today at 8:00 PM. These are reminders of the medicines you registered in Lotties, not recommendations from Lotties. Check the prescription, and ask your doctor or pharmacist if you have doubts. |

## 4. Siri (iPhone)

iOS allows ten spoken App Shortcuts per app; Lotties registers 8 (11 phrases). Siri understands **only these
phrases** (ending in "in Lotties" / "no Lotties"); a number cannot be inside a phrase, so Siri asks for it next.
Every other action (about 45 in all) is in the Shortcuts app and Spotlight: run it there, or put it in a shortcut of
your own and say that shortcut's name.

| Shortcut | English phrase | Portuguese phrase | What it does |
| --- | --- | --- | --- |
| Diaper | Log a {wet/dirty/both} diaper in Lotties; Log a diaper in Lotties; Diaper change in Lotties | Registrar fralda de {xixi/cocô/os dois} no Lotties; Registrar fralda no Lotties; Troca de fralda no Lotties | Diaper now (wet when the content is not said) |
| Bottle | Log a bottle in Lotties | Registrar mamadeira no Lotties | Asks "How many ml?", logs a **formula** bottle (the shortcut's default content) |
| Breastfeed | Start a breastfeed in Lotties | Iniciar mamada no Lotties | Nursing timer, side opposite of the last feed |
| Sleep | Baby {fell asleep/woke up} in Lotties | O bebê {dormiu/acordou} no Lotties | Starts a sleep, or ends the running one |
| Activity | Log {activity} in Lotties; Start {activity} in Lotties | Registrar {atividade} no Lotties; Iniciar {atividade} no Lotties | Bath, tummy time, belly massage, nasal suction, nail trim, skin care, outdoor time, fussy, spit-up, teething, breast pump; the five timed ones ask "How many minutes? Say zero to start a timer." |
| Health | Log {temperature/symptom/belly pain} in Lotties | Registrar {temperatura/sintoma/dor de barriga} no Lotties | Asks the °C or the level 1 to 5; the symptom is logged without saying which |
| Ask | Ask {topic} in Lotties | Perguntar {assunto} no Lotties | Last feed, next nap window, next feed, next diaper change, last diaper, diapers today, bottles today, feeds today, sleep today, day summary, week summary, next appointment, vaccines due |
| Undo | Undo the last entry in Lotties | Desfazer o último registro no Lotties | Asks to delete the last entry Siri logged (see section 2) |

Answers: the same sentences as Alexa (section 3). Failures are local: "Connect Siri in Lotties: Settings, Voice
assistants.", "Cannot reach Lotties now. Nothing was logged.", "Lotties did not answer. Try again."
In the Shortcuts app only (no phrase): why is the baby crying, is the baby asleep, diapers per day, usual bottle, baby
profile, my babies, milestone, and one intent per log (bath, symptom, ...). No medicine shortcut, no timer stop.

## 5. Android (launcher shortcuts; Google Assistant unverified)

Touch and hold the Lotties icon (the launcher shows the first four or five), or pin any of them to the home screen.
Launcher shortcuts log at once; a choice is a list (no free text). The answer is the server's sentence, shown in a
Toast and spoken aloud in the app language.

| Shortcut id | English label | Portuguese label | What it does |
| --- | --- | --- | --- |
| diaper_wet / diaper_dirty / diaper_both | Log a wet diaper / dirty / wet+dirty | Registrar fralda de xixi / de cocô / xixi e cocô | Diaper now |
| bottle | Log a bottle | Registrar mamadeira | Pick 30 to 240 ml (step 30); logs a bottle without content |
| breastfeed | Start a breastfeed | Iniciar amamentação | Nursing timer |
| fell_asleep / woke_up | Baby fell asleep / Baby woke up | O bebê dormiu / O bebê acordou | Starts / ends a sleep |
| activity | Log an activity | Registrar atividade | Pick one of the 11 activities; the five timed ones offer Start timer, 5, 10, 15, 20, 30, 45, 60 minutes |
| health | Log a health item | Registrar item de saúde | Temperature (pick 36.0 to 40.0 °C by 0.2), belly pain 1 to 5, or symptom |
| ask_last_feed | When was the last feed? | Quando mamou por último? | Says the last feed |
| ask | Ask about the baby | Perguntar sobre o bebê | Pick one of the 13 questions of the Siri "Ask" list |
| undo | Undo the last entry | Desfazer último registro | Asks to delete the last entry Android voice logged |

Google Assistant (unverified, see section 1): "Hey Google, open {label} in Lotties" / "Ok Google, abrir {rótulo} no
Lotties", matching the long or short label of a shortcut (for example "wet diaper", "xixi"). No medicine shortcut.

## 5a. Hands-free (in-app, experimental, unverified on real phones)

On Now, tap **Hands-free**, then **Tap to speak** and say one thing. It logs at once for the baby on screen (no
confirm step, like Alexa), marks the entry "Added by Hands-free" (`via: handsfree`), and shows what it did with an
**Undo** button; nothing is spoken back. Ambiguous, incomplete or low-confidence input (a recogniser confidence above 0
and below 0.4) logs nothing and says why, with what to say instead where it helps. **Say only the command**: hands-free
reads strictly (docs/design/49b section 3a, `code/web/src/voice/tapParser.ts` over the strict parser of the wake word
mode): a sentence with any word no command has (a name, "o papai acordou", "o cachorro fez xixi no tapete", a medicine
the app does not know), a description ("ela está dormindo", "she's asleep", "mamando"), a bare stop ("parou",
"acabou", "pronto", "stop", "done"), a side without a breast word ("esquerdo", "left side"), an amount without
"mamadeira" / "bottle" or "leite" / "milk" ("dei 120 ml"), a number of bottles, a number cut short, a sentence that ends
on "de", "com", "e", "of", "with"... (it may have been cut), a comment ("fez muito xixi hoje", "she pooped a lot today"),
"já" ("ela já acordou", asked without the question mark), an order to someone ("troca a fralda de cocô", "change the
diaper"), "dei" / "gave" with "fórmula", no "mamadeira" / "leite" and 30 ml or less ("dei 30 da fórmula": say "mamadeira de
30 de fórmula"), or recogniser
alternatives that disagree (another command, a medicine or a negation in any of them, or a number, a dose verb or more
than one unknown word in one that names no command) all log nothing. Other phrasings with the command words of the table still work.

**A sentence that could be a question logs nothing** (docs/design/49b section 3c): the phone's recogniser often writes no
question mark (an iPhone in Portuguese wrote none for "quanto leite ela tomou hoje", "quando foi a última mamada" or "que
horas são"), so "ela dormiu?" asked by intonation reaches Lotties as "ela dormiu". Hands-free has no spoken "yes" to ask
with, so a command worded as a statement (a past verb such as "dormiu", "acordou", "fez", "parou", "terminou", "tomou",
"deu", "troquei", and "acaba de dormir", "acabou de mamar"; "fell", "woke", "pooped", "peed", "had", "drank", "done",
"finished", "changed", "over", "gone", "starts", "stops"; what the diaper is said after it, "diaper wet"; a subject such
as "ela", "ele", "o bebê", "bebezinha", "she", "he", "baby"; or "já", "already", "just") logs nothing and the screen says to say the
command alone. Say it as a noun or an order: "início do sono", "fim do sono", "fralda de xixi", "fim da mamada";
"asleep", "end of sleep", "wet diaper", "stop nursing". The two questions still answer, and "undo" / "desfazer" still
undo. The wake word mode (section 5b) asks a spoken "yes" for the same sentences instead.

| Command | English | Portuguese | What it does | Answer (example) |
| --- | --- | --- | --- | --- |
| Bottle | "bottle of 120 ml", "120 ml bottle of formula", "4 ounce bottle" | "mamadeira de 120 ml", "mamadeira de 60 ml de fórmula" | A bottle now, all drunk; with "Time bottle feedings" on, a running bottle with the prepared amount (Alexa's rule). The word "bottle" / "mamadeira" (or "milk" / "leite") and the amount are required: more than 20 ml and up to 300 ml; "four ounce" said alone also logs. A bottle said with a past verb ("she drank 90 ml", "she had 4 ounces", "fed 100 ml", "deu 120 de fórmula", "ela tomou 120 de leite") could be a question and logs nothing; "gave 90 ml", "she had 5 ml" log nothing either. A bottle of 20 ml or less or above 300 ml (in ounces: 0.7 fl oz or less, more than 10.1 fl oz), recogniser alternatives naming two amounts, or "bottle of 1.20" (a decimal with no unit, likely "one twenty"): nothing, "add it in the app" (there is no spoken confirmation to ask first) | "Logged a bottle of 120 ml at 3:15 PM." |
| Breastfeed | "left breast", "left boob", "start nursing on the right" ("feed her on the right", an order to someone, logs nothing) | "peito esquerdo", "começa no peito direito" ("começou no peito direito" could be a question: nothing) | Nursing timer on the side said, else opposite to the last feed; one running already: nothing | "Started a breastfeed on the left at 3:15 PM." |
| Stop breastfeed | "stop nursing", "end nursing" ("done nursing" could be a question: nothing) | "fim da mamada", "terminar a mamada" ("parou de mamar", "terminou a mamada": nothing) | Stops the running session (none or several: nothing); refused when it switched sides or is someone else's a Caregiver may not stop. A bare "parou" / "done" stops nothing and says to name what stopped | "Stopped the breastfeed at 3:30 PM, after 15 min." |
| Pause | "pause nursing", "pause the bottle", "pause sleep", "pause" (only one timer running) | "pausar a mamada", "pausar a mamadeira", "pausar o sono", "pausa" | Pauses the running breastfeed, timed bottle or sleep, also one someone else started, exactly as the Pause button (a bottle closes its drinking stretch, its level asked in the app). Bare "pause": only when a single timer runs at all, paused or not (a night waking included); two or more running timers (whatever their state), already paused, or none: nothing, and it asks you to say which. Same locks as the button (a Caregiver never pauses someone else's breastfeed) | "Paused the breastfeed at 3:20 PM." |
| Resume | "resume nursing", "continue the bottle", "resume sleep", "resume" (only one timer running) | "retomar a mamada", "continuar a mamadeira", "retomar o sono", "retomar" | Resumes the paused one, also someone else's, exactly as the Resume button; never reopens a stopped entry; bare "resume": only when a single timer runs at all; two or more running, not paused, or none: nothing | "Resumed the breastfeed at 3:25 PM." |
| Fell asleep | "asleep", "start nap" ("fell asleep", "she dozed off" could be questions, "she's asleep" is a state: nothing) | "início do sono", "começa a soneca" ("dormiu", "pegou no sono": nothing) | Sleep timer (nap or night); one running already: nothing | "Nap started at 1:05 PM." |
| Woke up | "end of sleep", "end nap" ("woke up", "she woke up" could be questions, "she's awake" is a state: nothing) | "fim do sono", "fim da soneca" ("acordou", "ela acordou": nothing) | Stops the one running sleep and night wakings, logs the wake-up (none or several: nothing) | "Woke up at 2:20 PM, after 1 h 15 min of sleep." |
| Diaper | "wet diaper", "dirty diaper", "wet and dirty diaper" ("she pooped", "changed a wet diaper": nothing) | "fralda de xixi", "fralda de cocô", "xixi e cocô" ("fez xixi", "troquei a fralda de xixi": nothing) | A diaper change now | "Logged a wet diaper at 3:15 PM." |
| Last feed | "when was the last feed" | "quando foi a última mamada" | Reads this phone's log | "Last feed: a bottle of 120 ml at 3:15 PM, 40 minutes ago." |
| Milk today | "how much milk today" | "quanto leite hoje" | Reads today's finished bottles | "Milk today: 340 ml drunk, of 360 ml prepared." |
| Last diaper (new, not yet tried on a phone) | "when was the last diaper", "when was the last wet diaper", "when was the last dirty diaper" | "quando foi a última fralda", "quando foi a última fralda de xixi", "quando foi a última fralda de cocô" | Reads this phone's log: the last diaper change, of the kind said if one was said (a wet and dirty diaper counts as both) | "The last diaper was dirty, at 3:15 PM, 40 minutes ago." |
| Last sleep (new, not yet tried on a phone) | "when was the last nap", "when did she wake up", "how long has she been sleeping", "is she asleep" | "quando foi a última soneca", "quando ela acordou", "há quanto tempo ela está dormindo" | Reads this phone's log: the running nap or night sleep, else the last one that ended ("ela está dormindo", a state, is not a question: nothing) | "The last nap was from 1:05 PM to 2:20 PM, it ended 40 minutes ago." |
| Undo | "undo", "cancel that", "scratch that" (said alone) | "desfazer" | Removes hands-free's own last entry (rules above); refused when the last thing it did was a stop, a pause or a resume | "Removed the diaper of 3:15 PM that hands-free logged." |
| Medicines | (anything about a medicine or dose) | (remédio, dose, gotas...) | Nothing, by design | "Nothing logged (medicines are not logged by voice)." |

Also logs nothing: "apagar" / "delete" (hands-free never deletes on request), a negation, a question other than the
four, another time ("ontem", "yesterday"), a plan, a comment ("dormiu bem"), two commands at once, a pause or resume
word said with anything but what to pause ("pausa pra trocar a fralda", "ela fez uma pausa", "ela pausa a mamada"),
both words or two things named, and a pause or resume said as something that happened or a state ("ela pausou", "a
mamada está pausada", "it is paused", "she resumed"). "Sono" /
"sleep" never means a night waking; other timers (pump, tummy time...) are never paused by voice. A pause or resume
of an entry another origin made keeps its mark and adds `updated_via: handsfree`; the line shows "Added by ..." when the entry has a `via` (that mark wins), so "Changed by Hands-free" shows only on an entry made in the app; an entry Alexa, Siri or Android made still reads "Added by Alexa". A Viewer can only
ask the four questions; a Doctor never reaches it. Unverified: every phrase above has run only against the parser, the
pipeline tests and a scripted recogniser, never a real phone's recogniser, and how often a real recogniser's alternatives
make the strict reading refuse a clear command is unknown.

## 5b. Wake word "lótis" / "Lotties" (Android app and iPhone wake variant, not published, unverified on real phones)

Only in the Android app of a build with `VITE_WAKE_WORD` (and the native `LOTTIES_WAKE_WORD`), under Settings >
Experimental > Hands-free, and only where the plugin reports the service. Say the wake word, then the command, in one
breath or after the tone: Portuguese "lótis" (also "peça ao lótis", "lótis, marque..."), English "Lotties" (also "hey
Lotties", "ask Lotties to log..."). The session runs in one language, chosen in its settings (the app's language by
default); the phrases, the parser and the spoken answers are that language's. It reads as strictly as hands-free (the
strict parser, section 5a's rules, and the wake word only at the start), and the phone **speaks** a short answer (tones
only in night mode). Undo, a stop, pause or resume of a timer someone else started, a bottle of 20 ml or less or above
300 ml, a bottle the recogniser heard two amounts for, or any command heard while the room is noisy is **asked first**
("Diga sim para anotar uma mamadeira de 350 mililitros." / "Say yes to log a bottle of 350 milliliters.") and logged
only after "sim" / "yes" (also "pode", "confirmo"; "yeah", "confirm"), on a plan made again; "não" / "no", silence or
anything else logs nothing. Listen only (test) logs and says nothing. **A sentence that could also be a question
asks first**: speech recognition writes no question mark (Vosk never does), so "lótis, dormiu", "lótis, ela acordou",
"lótis, fez cocô", "lótis, já tomou mamadeira de 120", "Lotties, she woke up", "Lotties, she pooped" or "Lotties, she
drank 90 ml" may be a question asked by intonation: each is logged only after a "sim" / "yes". Say it as a command
("lótis, fralda de cocô", "lótis, marque que dormiu", "Lotties, log that she woke up", "Lotties, wet diaper") to log it at
once. A question opener without its mark ("será que...", "quando ela...", "did she...", "has he...", "is she...") logs
nothing. **An entry like one logged a moment ago asks first**: the same kind, created for the baby by
anyone (a tap, Alexa, hands-free) within 2 minutes, with no value that differs ("mamadeira de 120" and "mamadeira de
120 de fórmula" either way; another amount is another bottle): "Já existe uma mamadeira anotada agora há pouco. Diga
sim para anotar de novo." / "There is already a bottle logged just now. Say yes to log it again." A repeat after a
missed answer never logs twice without a yes. "Sleep over", "nap over", "nursing over" ask first too. **English: if someone at home is called Lottie (or
the baby is), talk to or about them can be taken as a command; do not turn it on then** (design 51 section 16.4).

| Command | English | Portuguese | What it does | Answer (example) |
| --- | --- | --- | --- | --- |
| Bottle | "Lotties, bottle of 120 ml", "Lotties, log a bottle of 120 ml" | "lótis, mamadeira de 120 ml", "lótis, marque uma mamadeira de 120 ml" | As hands-free; above 300 ml, 20 ml or less, or two amounts heard: asked first | "Bottle of 120 milliliters logged." / "Mamadeira de 120 mililitros anotada." |
| Breastfeed | "Lotties, left breast", "Lotties, start nursing on the right" | "lótis, peito esquerdo", "lótis, começou no peito direito" (asked first: it could be a question) | As hands-free | "Breastfeed on the left started." |
| Stop breastfeed | "Lotties, stop nursing" | "lótis, marque que parou de mamar", "lótis, parou de mamar" (asked first) | As hands-free; someone else's: asked first | "Breastfeed stopped, after 15 minutes." |
| Pause / resume | "Lotties, pause nursing", "Lotties, resume sleep" | "lótis, pausa a mamada", "lótis, retoma o sono" | As hands-free; someone else's timer: asked first | "Breastfeed paused." |
| Fell asleep / woke up | "Lotties, log that she fell asleep", "Lotties, log that she woke up"; "Lotties, fell asleep", "Lotties, she just fell asleep", "Lotties, woke up", "Lotties, she just woke up" (asked first) | "lótis, marque que dormiu", "lótis, marque que acordou"; "lótis, dormiu", "lótis, acaba de dormir", "lótis, acordou", "lótis, acaba de acordar" (asked first) | As hands-free; a statement or stopping someone else's sleep: asked first | "Nap started." / "Woke up, after 1 hour and 15 minutes of sleep." |
| Diaper | "Lotties, wet diaper", "Lotties, dirty diaper"; "Lotties, she pooped" (asked first) | "lótis, fralda de xixi", "lótis, fralda de cocô"; "lótis, fez cocô" (asked first) | A diaper change now; the same one again within 2 minutes: asked first | "Wet diaper logged." |
| Last feed / milk today | "Lotties, when was the last feed", "Lotties, how much milk today" | "lótis, quando foi a última mamada", "lótis, quanto leite hoje" | Reads this phone's log | "The last feed was a bottle of 120 milliliters, at 15:15, 40 minutes ago." |
| Last diaper / last sleep (new, not yet tried on a phone) | "Lotties, when was the last diaper", "Lotties, when was the last dirty diaper", "Lotties, when was the last nap", "Lotties, when did she wake up" | "lótis, quando foi a última fralda", "lótis, quando foi a última fralda de cocô", "lótis, quando foi a última soneca", "lótis, quando ela acordou" | Reads this phone's log, as hands-free | "The last diaper was dirty, at 15:15, 40 minutes ago." / "A nap is running since 13:05, 40 minutes ago." |
| Undo | "Lotties, undo" | "lótis, desfazer" | Asked first, then hands-free's undo | "Say yes to remove the last diaper hands-free logged." |
| Stop listening | "Lotties, stop listening" | "lótis, pare de ouvir" | Ends the session (start it again in the app) | "Listening stopped." / "Parei de ouvir." |
| Pause listening | "Lotties, pause listening" | "lótis, pausa a escuta" | Pauses 30 minutes (the notification can resume; on the iPhone the microphone closes and listening comes back when Lotties is opened after that) | "Listening paused for 30 minutes." |
| Medicine given (new, not yet tried on a phone) | "Lotties, gave the medicine" | "lótis, dei o remédio" | Always asked first, whatever "Ask before logging" says; then logs the dose as the app's "Give now" button does (the registered medicine, prescription and dose, copied; nothing computed, checked or suggested). Only with exactly one active medicine with a fixed dose: none, two or more, or a dose per kg log nothing and say to use the app | "This phone may not know about doses given by someone else. Say yes to log that the medicine dose was given." then "I recorded that a medication dose was given, as you told me. The app doesn’t check or suggest doses." |
| Medicine reminders (new, not yet tried on a phone) | "Lotties, is any medicine due" | "lótis, tem algum remédio para dar", "lótis, tem remédio para dar" | Reads the family's own reminders, as the app computes them: how many are due now and the next time within 12 hours. Always ends with the reminder notice | "1 medicine reminder is due now. The next one is at 20:00. These are reminders of the medicines you registered in the app, not recommendations from the app. Check the prescription, and ask your doctor or pharmacist if you have doubts." |
| Anything else about medicines | (a medicine name, an amount, a dose, "didn't give", "gave the medicine?") | (um nome, "dei 5 ml", "não dei o remédio", "dei o remédio?") | Nothing, by design | "I didn't log it. For a medicine, say only: gave the medicine." |

Medicines in the wake word mode (design 51 section 18.7): only the exact sentences above, and every alternative the
recogniser heard must be that sentence; a name, a number, a negation, a question or any other word logs nothing. The
answers never say a medicine's name, an amount, a unit or an interval. Every dose question, the first one and the one
after a dose logged just now, starts with "This phone may not know about doses given by someone else." / "Este celular
pode não saber de doses dadas por outra pessoa.", never shortened. A dose queued on a locked iPhone is checked again
when Lotties opens: still exactly that one medicine and prescription, unchanged (a code of the prescription and the
medicine is kept with the command and compared: a changed dose, unit or medicine logs nothing), and no dose of it logged
since it was spoken; otherwise it is listed under "Voice commands not logged". The iPhone's file of what the phone knows
holds only the medicine ids, a code that changes when the prescription or the medicine changes, whether a dose is per
kg, the day that list is valid for, and the reminder count and next time, never a name or an amount. From local
midnight until Lotties is opened again, the locked iPhone logs no dose ("I can't tell which medicines are active now")
because a prescription may have ended or started. Tones only (night): the dose is not logged, the notification says so.

The answers never say the wake word (the phone would wake on its own voice), the baby's name, a formula's, a person's
or a medicine's name. **A question it cannot answer** says so and names what it can: "I can't answer that yet. I can
tell you the last feed, the milk today, the last diaper and the last sleep." / "Ainda não sei responder isso. Sei a
última mamada, o leite de hoje, a última fralda e o último sono." **When the recogniser is unsure** (its alternatives
are fragments, near words like "frauda" for "fralda", or disagree only in small words), the wake mode reads the whole
list together (design 51 section 18): a question all of them agree on is answered; a command is never logged that way
without a "sim" / "yes" first (with tones only, it is not logged), and any number, medicine word, negation, other
command or other question in the list refuses. Portuguese bottles (design 51 section 18.9): when the other alternatives are only the same
bottle with its number cut or split ("mamadeira de cento e vinte e", "mamadeira cinco e vinte"), the bottle is asked
about first ("sim" before it is logged); when the alternatives name two amounts and only one of them is a usual amount
(30 to 240 ml in steps of 30), the question names that one. Unverified on a phone. The Speak button of hands-free stays off while a session runs (the two would fight for the
microphone). Unverified: every phrase above has run only against the wake parser, the host tests with a fake service
and a real local store, and the Android service's JVM tests, never a real phone's microphone or recogniser.

**On the iPhone (UNVERIFIED: the Swift code has not compiled or run; design 51 section 17, owner checklist
docs/IPHONE-WAKE-LOGGING-TEST.md).** Only in the "Lotties Wake" TestFlight variant, under the same setting. The same
phrases and answers, with these differences: the phone itself understands and answers (Vosk and the shared TypeScript
rules on the phone, screen locked too); the command waits on the phone and is logged when Lotties is open, checked
against the log first; a command that can no longer be logged as said goes to "Voice commands not logged" / "Comandos de
voz não anotados". **"Ask before logging"** ("Perguntar antes de anotar", both platforms, on by default): every command
asks for a yes; with it off, the rules above apply. After a question the iPhone gives a double beep: answer **after** it
(an answer said over the beep, or right as it ends, is not taken). The phone's own speaker only: AirPods and other Bluetooth headsets
are not supported yet. Tones only (night) or no offline voice: with "Ask before logging" on, nothing is logged. A call,
Siri or an alarm pauses listening; it may come back only when Lotties is opened. No guided test or listen-only mode on
the iPhone. "lótis, acaba de dormir" / "Lotties, she just fell asleep" are statements, so they always ask first.
**Tones only (night) on the iPhone: what the phone did not say is shown as one quiet notification on the phone** (the
answer, the refusal, "logged", or "Nothing logged: in night mode I can't ask you to confirm. Please log it in the app.");
each one replaces the previous one, it makes no sound, it is local to the phone (no push, no server), and it is shown
only if Lotties may post notifications (the night session asks iOS quietly, without a dialog; the iPhone settings can
turn it off). Its text follows the spoken rules (no baby name unless turned on, never an amount of medicine). It is
removed at sign-out, account switch and opt-out. Whether it shows on the lock screen and with what preview is the
iPhone's own setting. UNVERIFIED: not compiled or run.
**Lock screen on the iPhone (design 51 section 18.10, UNVERIFIED on a device).** While listening, a Live Activity on the
lock screen and in the Dynamic Island shows "Ouvindo" / "Listening" with "Diga “Lótis”" / "Say “Lotties”"; after the
wake word it shows "Pode falar" / "Go ahead" instead of the beep; a question shows the command ("Mamadeira 120 ml?",
"Responda sim ou não"); then "Na fila" / "Queued" until Lotties writes it, "Anotado" / "Logged" once written, or "Não
anotei" / "Not logged" with the reason, for 30 seconds or until the next wake. No buttons, no sound, never a name or what
was heard; a medicine dose shows only "Dose de remédio dada" / "Medicine dose given". The wake beep plays only with
**"Bipe ao ouvir" / "Beep when listening"** on (off by default), or when no Live Activity shows (iOS before 16.2, Live
Activities turned off for Lotties, or ended). The phone now speaks with the best installed voice of the session language
(premium, then enhanced, then the default one); the settings show which, and with the default voice suggest downloading
a better one in the iPhone's Settings (Accessibility > Spoken Content > Voices).
**Lock screen widget "Comandos" / "Commands" on the iPhone (design 51 section 18.11, T13; UNVERIFIED: not compiled or
run).** Only in the "Lotties Wake" TestFlight variant (iOS 17; the widget extension needs it). Add it from the lock screen's
widget gallery (rectangular: three buttons; round: Speak only). It works without the wake word, whether listening for
"lótis" / "Lotties" is on or off:

| Button | English | Portuguese | What it does | Answer |
| --- | --- | --- | --- | --- |
| Speak | Speak | Falar | Opens Lotties (a widget cannot use the microphone, so the iPhone asks to unlock first) on the hands-free page, which listens for one command at once, with hands-free's rules (section 5a). Hands-free must be on: if it is off, Settings > Experimental opens with a line saying so. If listening for the wake word is on, it pauses for that one command and listens again after it (also after Cancel, an error or leaving the page); a pause you set stays as it is. | What hands-free shows: what it heard and what it logged. |
| Diaper | Diaper | Fralda | Logs a wet diaper now, as the home screen widget's Diaper button (saved on the iPhone, synced when Lotties opens). | None on the widget. |
| Asleep / Woke up | Asleep, Woke up | Dormiu, Acordou | Starts or ends a sleep now, as the home screen widgets' sleep button; it shows Woke up while the baby sleeps. | None on the widget; the button changes. |

The widget shows only these words: no baby name (whatever "hide names on the lock screen" says), no person, no
medicine, no text that was heard. Diaper and Asleep / Woke up use the existing widget actions; whether iOS runs them
without unlocking the iPhone is not yet known (not tried on a phone).

## 5c. Phrases added by Lotties (hands-free and the wake word; not published, unverified on real phones)

Between app updates, a Lotties admin (Keycloak realm role `lotties-voice-admin`, behind the server flag
`VoicePhrases:Enabled`, off by default) can publish extra ways to say the commands above (docs/design/53-voice-synonym-catalog.md).
The phone apps of a hands-free build download the one global list from the Lotties server (`GET /api/v1/voice-phrases`),
keep it on the phone and check every phrase again with their own parser before using it. The in-app page shows them
under "Also understood" on the Hands-free and wake word tabs, in the app's language, only when the phone has any.

- **What a phrase can do.** One whole sentence in one language mapped to one existing command with fixed values
  ("fralda de caca" = diaper, dirty), or a bottle sentence with one amount spoken in it. Nothing before, between or after
  the words; it never changes how a sentence the app already understands is read, and never lifts a refusal the app
  makes on purpose (rule T in design 53 section 2.5).
- **Locked, never by an added phrase.** Medicine (logging a dose or the reminders), undo or delete (also said as
  "cancela", "esquece isso", "deixa pra lá", "foi engano", "errei", "oops", "wrong one"), negation, other days, report
  words, time units, the wake word, the yes/no words, the session controls, words about another person ("a mãe",
  "grandma", "a vizinha") and measures a bottle does not read (scoops, cups, spoons, "colheres", "medidas"; right
  after the amount only ml, oz or words such as "de" or "of" may follow). A phrase cannot add a new command.
- **Asks first.** In the wake mode, a phrase that writes asks for a spoken "yes" until an admin marks it trusted (on
  top of "Ask before logging", which is on by default). Tap and speak has no "yes", so it reads only questions and
  trusted phrases; an untrusted phrase that writes is refused there. Questions are answered at once.
- **Off.** An admin can republish an older list or turn every phrase off; phones follow at their next check (at most
  hourly while online, and at the start of a wake session). Offline, the phone uses its last copy; without one, only
  the built-in sentences.
- Nothing you say is sent: the phone only downloads the list.

UNVERIFIED: none of this has run on a real phone or with a real speech model (design 53 section 10), and the phrases
are only heard by the wake word's offline model when every word is in that model.

## 6. What is not possible by voice

- Medicine doses, amounts or advice, on any assistant; medicine commands at all on Siri, Android, tap and speak and
  MCP (the wake word has only "gave the medicine" and "is any medicine due", section 5b).
- Deleting anything: assistants only ask, a person approves in the app. Hands-free's "undo" of its own last entry
  (section 5a) is the only exception.
- Free text (notes, names, titles): every value is a number or an option of the event's own field.
- Stopping or pausing a running timer by voice (except ending a sleep, and, with hands-free, stopping a breastfeed
  and pausing or resuming a breastfeed, a timed bottle, a sleep or a night waking): do it in the app. Alexa, Siri,
  Android and MCP have no pause or resume command.
- On Siri, a number inside the phrase ("15 minutes of tummy time"): Siri asks for it after.

## 7. Not confirmed from the sources

- Google Assistant / Gemini App Actions: nothing confirms they run (design 37 section 14.2 to 14.4).
- Android as a whole has not run on a device; the Alexa night panel has not run on a real Echo (design 42).
- Hands-free has not run on a real phone: the on-device recogniser plugin was never compiled here, and the phrases
  were checked only by the parser's vectors and a scripted recogniser (docs/design/49b section 9).
- Whether the Alexa skill is live for a given user depends on the owner's Amazon console setup and certification,
  which the repository cannot show.
- Sample answers are rendered from the code's sentence templates by hand (example times and amounts); the exact
  duration wording of long totals (week summary) was not run.

## Sources

`alexa/interaction-model.en-US.json`, `alexa/interaction-model.pt-BR.json`;
`code/api/src/Lotties.Api/Assistants/Alexa/AlexaSkill.cs`, `EnglishAlexaLanguage*.cs`, `PortugueseAlexaLanguage*.cs`;
`code/api/src/Lotties.Api/Assistants/Mcp/McpToolCatalog.cs`; `code/api/src/Lotties.Application/Assistants/AssistantService.cs`
(undo rule); `code/mobile/ios/App/App/LottiesShortcuts.swift`, `LottiesSiriIntents.swift`, `en.lproj` and `pt-BR.lproj`
`AppShortcuts.strings`, `pt-BR.lproj/Localizable.strings`; `code/mobile/android/app/src/main/res/xml/shortcuts.xml`,
`res/values*/voice_strings.xml`, `java/app/lotties/app/voice/VoiceCatalog.kt`, `VoiceActivity.kt`, `VoiceRunner.kt`;
docs/design/32-assistants.md, docs/design/37-widgets-siri.md (sections 8 and 14), docs/design/42-echo-show-panel.md,
docs/ALEXA.md, docs/MCP.md; hands-free: `code/web/src/voice/commandParser.ts`, `lexicon.ts`, `strictParser.ts`,
`strictLexicon.ts`, `tapParser.ts`, `handsFreeCommandVectors.json`, `code/web/src/handsFree/handsFreeRules.ts`,
`tapRules.ts`, docs/design/49b-hands-free-logging.md.
