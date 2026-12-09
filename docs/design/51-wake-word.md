# 51. Wake word "lótis": always-listening hands-free, screen locked included (design, 2026-11-28)

Status: **design only, nothing built.** Research from primary sources on 2026-11-28 (sources in section 14). Anything not
read on a primary source, or not run, is marked UNVERIFIED. UI and visual design are the orchestrator's: section 9 lists
screens and states only. Builds on docs/design/49b-hands-free-logging.md (tap and speak, writes real entries, policy 19),
docs/design/49a-voice-lab.md (the guided test) and the product design 49 (branch `feat/hands-free-design`, sections 3.1 to
3.5, 6, 8, 11). Assumes the pause and resume commands of branch `feat/handsfree-pause` (nursing, bottle and sleep timers).
**Update 2026-11-29**: the owner decided English ships too, wake word "Lotties" (overrides Q17); its model, data,
parser, rules, vectors, corpus and the Android contract are in **section 16** (section 15 is the iPhone prototype).

**Owner decisions (2026-11-28, final).** (1) The person can opt in to listening all the time for a wake word, **including
with the screen locked**. (2) Wake phrase **"lótis"** ("lótis, marque uma mamadeira de 120 ml") and the form **"peça ao
lótis ..."**; Alexa pt-BR almost never recognised "lotties". (3) First version: **everything that can be logged in the app
except medicines** (never), plus what hands-free does (two questions, undo, pause, resume); the 49b safety rules stay
(only stop, pause or resume on others' running entries, guarded undo, no delete, no advice, no dose, no free text stored,
audio never stored or sent). (4) **Build it directly** as an experimental feature, with the tests and measurements needed
to validate and improve recognition over time.

## 0. Recommendation in short

1. **Two stages on the phone, no audio leaves it.** The continuous listening never leaves the Lotties process; only the
   few seconds after a wake word may go to the phone's own on-device recogniser, as tap and speak does today. Stage 1 is
   a **keyword spotter: Vosk** (Apache-2.0,
   `vosk-model-small-pt-0.3`, Apache-2.0, 31 MB) in grammar mode, fed by our own 16 kHz microphone stream with a 3-second
   ring buffer. Stage 2 is the **command recogniser**, fed from the ring buffer at the end of the wake word, so "lótis,
   marque..." in one breath loses nothing. Same parser and rules as tap and speak (`voice/commandParser.ts`,
   `handsFree/handsFreeRules.ts`), extended (section 5).
2. **Android** (first to ship): a `microphone` foreground service with a permanent notification. Stage 2 is the phone's
   on-device `SpeechRecognizer`, fed **our** audio through `EXTRA_AUDIO_SOURCE` (Android 13+). Where the system service
   does not take our audio, stage 2 is Vosk with a command grammar. The command is decided and written by the **live
   WebView** (the same runner as Speak). Locked-screen listening on Android is **feasible**: the platform documents this
   exact use (Play's microphone foreground service use case "capturing audio for voice commands without saving").
3. **iOS** (second): background audio mode with a recording session started in the foreground. While locked, **Vosk does
   both stages** (Apple's recogniser in the background is doubtful), the command is decided by the same TypeScript code
   run in **JavaScriptCore**, kept in a small **native queue of parsed commands** (never text, never audio), and written
   by the web runner when the app comes back. Locked-screen listening on iOS is **technically possible but risky**: no
   public Vosk iOS build (we build it ourselves), App Review 2.5.4 risk, interruptions (a phone call) that developers
   report cannot be resumed in the background, spoken answers that may pause while locked. Recommendation: ship Android first; build iOS
   locked mode behind its own switch, with a screen-on fallback ready if review or measurements fail (section 3.2).
4. **"lótis" is not in the Vosk model's vocabulary; "lotes", "lote", "lótus", "peça" and "ao" are** (section 2.3).
   In Brazilian Portuguese "lotes" sounds like "lótis" (unstressed final e is [i] and t before i is "tch" in most
   accents), so the engine listens for **"lotes" / "lótus" / "peça ao lotes"** while the person says "lótis". A word
   missing from the vocabulary is silently dropped by Vosk's grammar code, so CI and the app check every grammar word
   and **fail closed**.
5. **Safety**: nothing is written unless a wake word is followed within 1.5 s by a full valid command; a spoken
   confirmation after every write and Undo; a spoken **"sim"** is required for undo, any change to another person's
   entry, and health observations (temperature, symptom, pain, vomit, milestone); a session limit (default 12 h); a
   visible state (Android notification, iOS microphone indicator); never a medicine (section 4).
6. **Validation is part of the feature**: parser vectors and an adversarial corpus in CI, a CI vocabulary check against
   the real model, an in-app guided wake test (hits and misses, no writes), a **listen-only soak** that counts false wakes
   and would-be writes per hour without writing, a battery and CPU meter, an export the person shares on purpose (never
   audio), acceptance targets (section 6).
7. **Privacy**: a minor policy version (no new data reaches Lotties, no new recipient) plus a **separate optional consent
   `wake_word`** recorded when the person turns it on (precedent: `alexa`, `mcp`, `byo_database`), so nobody is forced to
   update the app; store forms and the Play foreground service declaration are the owner's (section 7). No legal approval
   is claimed.

## 1. What exists and what changes

| Today (49b, policy 19) | Wake word mode (this design) |
| --- | --- |
| Tap Speak on `/lab/voice` or the Now button, one phrase per tap, `listenOnce` | Opt-in mode started on a tap, then listening until stopped, paused or the session limit, screen locked included |
| Microphone open for one phrase (Android: the system recogniser opens it; iOS: the plugin's audio engine) | Microphone owned by Lotties' own capture (Android service, iOS audio engine) for the whole session |
| Recogniser: phone's on-device recogniser (Android `createOnDeviceSpeechRecognizer`, iOS `requiresOnDeviceRecognition`) | Stage 1: Vosk in the app. Stage 2: the same on-device recognisers where they work with our audio, else Vosk |
| Parser v0 + rules: bottle, nursing start/stop, sleep start/end, diaper, two questions, undo (+ pause/resume on the other branch) | Same, plus wake prefixes and "marque/anote" verbs (step 1), then every loggable kind except medicines (steps 2 and 3, section 5) |
| Page memory only; listening stops when the page hides (`visibilitychange`, `pagehide`) | Runs while hidden. Android: the page decides and writes while it lives. iOS: JavaScriptCore decides, a native queue keeps parsed commands until the page drains them |
| No spoken answer | Spoken answers (native TTS, offline voices) and short tones |
| No foreground service, no background mode | Android `FOREGROUND_SERVICE_MICROPHONE` + notification; iOS `UIBackgroundModes` `audio` |

What does not change: the runner (`handsFree/handsFreeRunner.ts`) stays the **only writer**; `via: "handsfree"` /
`updated_via: "handsfree"`; the stop-only rule on others' entries; the guarded undo (own last creation, 60 minutes,
unedited, one level); `AppOrigin.Sanitize` on the server; no medicine, no dose, no advice, no free text, no baby name
spoken; on-device only, never a server recogniser (49a decision of 2026-11-28).

## 2. Engines (question A)

### 2.1 What the engine must do

Run continuously on the phone, in pt-BR, offline, inside an app distributed under AGPL-3.0 on both stores: no
non-commercial model licence, no commercial key, nothing GPL-incompatible, no online activation. With the screen locked
it must run without a visible UI, on the CPU (iOS limits GPU work in the background; Apple's speech frameworks in the
background are doubtful, section 2.4).

### 2.2 Vosk, checked

| Question | Finding | Source |
| --- | --- | --- |
| Licence | Code Apache-2.0; `vosk-model-small-pt-0.3` Apache-2.0 ("Lightweight wideband model for Android and RPi", 31 MB, WER 32.60 Common Voice test, 68.92 CORAA dev). The big pt model (FalaBrasil, 1.6 GB) is **GPLv3: never** | [W1] |
| Android artifact | Maven Central `com.alphacephei:vosk-android`, latest **0.3.75 (2025-12-08)**; AAR 13,472,638 bytes (all ABIs); POM licence Apache-2.0, one dependency `net.java.dev.jna:jna` 5.18.1 (JNA is dual LGPL-2.1 / Apache-2.0: we take Apache-2.0) | [W6] |
| Maintenance | Commits on `master` up to 2026-10-15; 2026-06-04 "Add SpeechService constructor accepting a caller-supplied AudioRecord" (not in 0.3.75; we feed `Recognizer.acceptWaveForm` from our own `AudioRecord` anyway) | [W7] |
| iOS | Install page: iOS "**Available on request**" (mail with organisation and project purpose); `ios/README`: the demo "requires a build of a Vosk-API library, mail ... for the details"; no iOS script in `travis/` (Linux, Windows, manylinux, musl only). **Confirmed: no public iOS build.** A community wrapper (react-native-vosk, MIT) commits a `libvosk.xcframework` with no note of who built it or from which version: not usable (supply chain, licence notice) | [W2], [W8], [W11] |
| Building iOS ourselves | Vosk needs the alphacep Kaldi fork, OpenFST and BLAS/LAPACK (the install page's Linux recipe: OpenBLAS + CLAPACK). For iOS: cross-compile OpenFST and the Kaldi subset Vosk uses as static arm64 libraries (device and simulator) with Apple's Accelerate as BLAS/LAPACK, build `vosk-api/src`, `xcodebuild -create-xcframework`, wrap as a local SPM binary target (the iOS project is SPM-only). Effort **L** (4 to 8 days, UNVERIFIED estimate, macOS CI minutes at ten times Linux); the Android build script of vosk-api is the template. Alternative: ask Alpha Cephei for the build (terms unknown: owner decision Q8) | [W2], [W8] |
| Grammar mode | `vosk_recognizer_new_grm(model, rate, grammar)`: JSON list of phrases, `[unk]` for "anything else", "**Only recognizers with lookahead models**"; `vosk_recognizer_set_grm` switches at run time. The grammar is compiled as a **bigram language model** estimated from the phrases (`ngram_order = 2`, `discount = 0.5`) and composed with the model's HCLr graph, so phrases bias recognition rather than force one phrase per utterance | [W3], [W4] |
| Does pt-0.3 support grammar? | The models page says "Most small model allow dynamic vocabulary reconfiguration"; a log in vosk-api issue 1361 shows `HCLr.fst` and `Gr.fst` loading for this model (lookahead; seen in a search result summary, issue not opened), and the vocabulary list below was extracted from its `Gr.fst`. **Strong evidence, not run**: the CI check of section 6.2 confirms it on the real file | [W1], [W9] |
| Results | `set_max_alternatives` (n-best with a likelihood), `set_words` (per word `conf`, start and end times), `set_partial_words`; endpointer modes and delays (`t_start_max`, `t_end`, `t_max`) | [W3], [W4] |
| Vocabulary check API | `int vosk_model_find_word(VoskModel*, const char* word)`: the word's symbol, or -1. The model reads its words from the HCLG or G FST's output symbols, else `graph/words.txt` | [W3], [W5] |

### 2.3 "lótis" and the vocabulary (the finding)

The model's vocabulary is inside a binary FST, so it is not readable on the models page. A text extraction exists:
`rhasspy/vosk-models` on Hugging Face holds `_vocab/vosk-model-small-pt-0.3.txt` (958 kB, 99,101 lines), produced by a
script that prints the labels of `Gr.fst` with `fstprint` (or `words.txt` when present) [W9]. I read that text file (a
word list, not the model) and looked up words:

| Word | In the list? |
| --- | --- |
| `lótis`, `lotis`, `lôtis`, `lóttis`, `lottis`, `lotties`, `loti` | **no** |
| `lotes`, `lote`, `lótus`, `lotus`, `loto` | yes |
| `peça`, `peca`, `pede`, `ao`, `pro`, `pra`, `para`, `marque`, `marca`, `anote`, `anota`, `registre`, `registra` | yes |
| Command words: `mamadeira`, `fralda`, `xixi`, `cocô`, `peito`, `esquerdo`, `direito`, `mamar`, `mamada`, `dormiu`, `acordou`, `banho`, `bruços`, `febre`, `temperatura`, `graus`, `vírgula`, `vômito`, `golfada`, `tosse`, `pausar`, `retomar`, `desfazer`, `sim`, `não`, numbers `um` to `quinhentos`, `mililitros`, `ml`, `onças` ... (about 200 checked) | yes |
| `mamando`, `golfou`, `engatinhou`, `engatinha`, `coriza`, `assaduras`, `hidratei` | **no** |
| `[unk]` | **not in this list** (the list holds the words on G's arcs; whether the symbol table has `[unk]` is UNVERIFIED) |

For English, the small en-us 0.15 list has `lottie`, `lotty`, `lotus`, `[unk]`, not `lotties` (confirmed on the real
model by CI on 2026-11-29; English wake word: section 16).

Caveat: this list is a third party's extraction, not the official file; it is strong evidence, and CI confirms it on the
real model with `find_word` (section 6.2).

**What an out-of-vocabulary word does.** In `UpdateGrammarFst`, a phrase word missing from the symbol table is skipped
with the warning "Ignoring word missing in vocabulary" and **the rest of the phrase is kept** [W4]. So a grammar
`["lótis", "[unk]"]` would never wake, and `"peça ao lótis"` would silently become `"peça ao"` and wake on any "peça ao
...". If `[unk]` itself were missing, every sound would be forced towards the wake word. Hence two hard rules: the CI job
fails when any grammar word (wake, confirmation, command grammar) is missing, and the native code checks every word
with `vosk_model_find_word` at start and **refuses to listen** (state "model problem") instead of degrading. Without
`[unk]`, the garbage path is a list of the 500 most frequent words of the vocabulary as distractor phrases.

**Adding "lótis" to the model** needs a rebuilt graph (lexicon and compiled HCLr); the adaptation page describes graph
rebuilding only for other languages' big models, and no Portuguese compile package is listed [W10]. Not feasible now.

**Stand-ins that are in the vocabulary.**

| Spelling for the engine | Sound in pt-BR | Pro | Con |
| --- | --- | --- | --- |
| `lotes` | [ˈlɔ.tʃis] in most accents (final unstressed e is [i]; t before [i] palatalised), [ˈlɔ.tis] where it is not: **the same as "lótis"** | Best acoustic match, if the model's lexicon gives it the Brazilian pronunciation (UNVERIFIED: the lexicon is not published) | A common word on TV and in talk ("lotes de vacina", "lote de terreno") |
| `lótus` | [ˈlɔ.tus] | Rare word | Last vowel and t differ from "lótis" |
| `lote` | [ˈlɔ.tʃi] | | Common word; misses the s |
| `peça ao lotes` (and `pede pro lotes`, `pede ao lotes`) | | Three words: far rarer in TV and talk | Longer; the person must say the whole form |

Recommendation: ship the wake list `lotes`, `lótus`, `peça ao lotes`, `pede pro lotes`, `pede ao lotes` (with `[unk]` or
the distractors) as **data** (`handsFree/wakeConfig.json`, versioned, both platforms read it), let the guided test of
section 6.3 report hits per spelling on the owner's phones, and drop a spelling that adds false wakes without hits. The
person always says "lótis"; the app never writes "lotes" anywhere she sees. Stage 2's recogniser (Google's, Apple's) will
write "lótis" in its own way ("lotes", "Lótus", "Lotties", "lote"): the parser strips any of a measured list of spellings
at the start of the command, and the guided test records which ones each phone produces.

### 2.4 The other options

| Option | Continuous, on device | pt-BR | Licence and terms | Android / iOS | Locked screen | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **Vosk grammar spotter** (2.2) | yes, our process, CPU | yes (small pt 0.3) | Apache-2.0 code and model | AAR on Maven / **build it ourselves** | yes wherever our capture runs | **Stage 1, both platforms** |
| **Vosk command grammar** (bigram LM from generated command phrases) | yes | yes; the free-form WER 32.6 is the worst case, a closed grammar should do far better (UNVERIFIED until measured) | Apache-2.0 | same | yes | **Stage 2 fallback (Android), stage 2 while locked (iOS)** |
| Android on-device `SpeechRecognizer` fed with our audio | `EXTRA_AUDIO_SOURCE` (API 33): "an already opened audio source for the recognizer to use ... If this extra is not set or the recognizer does not support this feature, the recognizer will open the mic"; `EXTRA_SEGMENTED_SESSION` (API 33): results in segments, "the session will end when and only when the audio is closed" | language pack per phone (49a) | OS | Android 13+ | our service holds the microphone; the recogniser only reads our pipe | **Stage 2 primary on Android 13+ if the system service accepts our audio** (UNVERIFIED for Google's on-device service: the first Android task checks it) |
| Android `SpeechRecognizer` in a loop as the spotter | the class says it "is not intended to be used for continuous recognition, which would consume a significant amount of battery and bandwidth" (written for the default, server one) | | OS | | two capturers: "Two ordinary apps can never capture audio at the same time" [W28] | No: continuous transcription of the room, battery, gaps |
| iOS `SFSpeechRecognizer` on-device | Apple, WWDC19: server recognition "has limits on number of requests and audio duration. With on-device recognition, these limits do not apply" [W15] | `supportsOnDeviceRecognition` per phone (49a) | OS | iOS 13+ | **doubtful**: developer reports of error 1700 when recognising in the background with the audio mode on, no Apple statement found (search result summaries, threads 78067, 53784, 684059, not opened) | **Stage 2 while the app is in the foreground only** |
| iOS 26 `SpeechAnalyzer` + `SpeechTranscriber` | "By default, the analyzer won't terminate its result streams and will wait for additional audio" (long-form); locales at run time (`supportedLocales`, `installedLocales`); a third-party write-up says it runs mainly on the Neural Engine [W16], [W34] | pt-BR UNVERIFIED | OS | iOS 26 | UNVERIFIED | Later stage 2 option in the foreground on iOS 26 |
| sherpa-onnx keyword spotting | yes | **no**: the three published KWS models are Chinese, English, Chinese+English; keywords as English phonemes or BPE pieces [W12] | Apache-2.0 engine; the models page states no model licence | Kotlin, Swift | yes | No for now. A phoneme approximation ("L OW1 T IY0 S") on an English model is a possible experiment, not a plan |
| livekit-wakeword (train our own "lótis") | yes | any language from synthetic speech; pt quality UNVERIFIED | code Apache-2.0; **model and encoder licence not stated** in the README | Python, Swift, browser JS, ESP32: **no Android** | yes (our process) | **The path to a true "lótis" model (v2)** if Vosk's false wakes are too high. Training needs a **LiveKit Cloud project and credentials** (its TTS makes the data), a CUDA GPU or an Apple silicon Mac, about 11 minutes on a data-centre GPU (37 + 22 minutes on an M4 Pro), about 4 GB of noise and speech data; models 7 MB (ONNX) or 451 KB (micro TFLite); the vendor's own bench: 89 % recall at 0.5 false accepts per hour for "hey livekit" ("may favor our models") [W13]. Only the phrase "lótis" goes to LiveKit, never user data; the account and its cost (LiveKit Cloud pricing not read: UNVERIFIED) are the owner's decision (Q9); a maintainer runs the training on a rented GPU or a Mac; Android needs a port with ONNX Runtime (MIT) |
| openWakeWord | yes | "Currently, only English models are supported" | code Apache-2.0, pre-trained models **CC BY-NC-SA 4.0** [W14] | | | No |
| Picovoice Porcupine / Rhino | yes | Portuguese | commercial, online AccessKey (design 49 [S20]) | | | Blocked |
| whisper.cpp tiny/base | batch after the speech, not streaming (design 49 [S16]) | yes | MIT | both | yes (CPU) | Not now (latency and battery unknown on phones) |
| Android `HotwordDetectionService` / assistant role | only for the app the person sets as her digital assistant (general knowledge, not read) | | | Android | | Not credible: she would replace Google Assistant |

No source read gives battery or CPU figures for Vosk, or for any of these engines, on a phone (searched; Vosk only says
the small models are sized for Android and Raspberry Pi). Expected cost, to be measured (section 6.5): the acoustic
network runs on every frame that passes the energy gate, so a quiet night costs little and a TV evening costs the most.

### 2.5 Recommended design per platform

```
 microphone 16 kHz mono (Android AudioRecord VOICE_RECOGNITION / iOS AVAudioEngine input tap)
   │
   ├─► ring buffer, last 3 s, memory only
   ▼
 energy gate (frames above the noise floor + 6 dB for 150 ms open it, 500 ms pre-roll)
   ▼
 STAGE 1  Vosk grammar: wake list (2.3) + [unk] or distractors; wake = final or stable partial with word conf ≥ T1
   │  wake word end time t_w (Vosk word times)
   ▼
 STAGE 2  command audio = ring buffer from t_w + live audio until end of speech (max 8 s)
   │   Android: on-device SpeechRecognizer via EXTRA_AUDIO_SOURCE pipe (13+), else Vosk command grammar
   │   iOS:     app in the foreground: SFSpeechRecognizer on-device buffer request; locked: Vosk command grammar
   ▼  n-best texts (memory only)
 CORE (TypeScript, one source): understand + plan (parser, rules, sentences)
   │   Android: the live page (same runner as Speak)          iOS locked: JavaScriptCore + snapshot + native queue
   ▼
 tier A: write, then spoken answer       tier B: spoken question, STAGE 3 Vosk ["sim","não",...] 4 s, then write or not
   ▼
 back to STAGE 1 (spotter muted while the phone speaks)
```

| | Android | iOS |
| --- | --- | --- |
| Stage 1 | Vosk 0.3.75 + small pt 0.3, grammar | Vosk from our own xcframework build (same model and grammar) |
| Stage 2 | On-device `SpeechRecognizer` with our audio (13+, if accepted), else Vosk command grammar | Foreground: `SFSpeechRecognizer` on-device (existing plugin code path, buffers appended by us). Locked: Vosk command grammar |
| Confirmation | Vosk yes/no grammar | same |
| Decides and writes | the live page (`HandsFreeWakeHost`, runner) | foreground: the page; locked: JavaScriptCore plans, native queue, the page's runner writes at the next foreground |
| App size | engine about 13.5 MB for all ABIs in the AAR, a fraction per device in the Play bundle (UNVERIFIED per-ABI size) + JNA | static library size UNVERIFIED |
| Model | 31 MB zip, downloaded **on opt-in from Lotties' own server** (same origin as the web app, SHA-256 pinned in the build, unzipped with a path check, kept in app-private storage, excluded from backup), never bundled for everyone | same |
| Minimum | Android 13 for stage 2 on the system recogniser; older versions (the app's minimum is API 24) use Vosk for stage 2 | iOS 16 target unchanged; iOS 26 transcriber later |

If the iOS Vosk build fails its timebox (task T9), iOS gets **screen-on wake mode only** (app open, keep-awake while
charging), with Apple's on-device recogniser as a streaming spotter in the foreground, and the locked iOS mode waits.

## 3. Locked screen and background (question B)

### 3.1 Android

| Topic | What applies | Design |
| --- | --- | --- |
| Service type | `foregroundServiceType="microphone"`, permission `FOREGROUND_SERVICE_MICROPHONE`, runtime prerequisite `RECORD_AUDIO`; purpose "Continue microphone capture from the background, such as voice recorders or communication apps" [W25] | `LottiesWakeService` (Kotlin, `code/mobile/android/.../wake/`), plus `FOREGROUND_SERVICE` |
| Start restrictions | Android 12+: no FGS start from the background except listed cases; a while-in-use FGS (microphone) cannot be **created** from the background "even if the app falls into one of the exemptions"; Android 14+ throws `SecurityException` when created without the permission in use; exemptions for while-in-use: started from a **notification** interaction, a **widget**, a system component, a visible app's PendingIntent [W26] | Started only from a tap in the app (visible). The notification's Resume action can restart it after a pause (exempt). A widget "Listen" button is possible later (exempt) |
| After reboot | "you cannot launch a `microphone` foreground service from a `BOOT_COMPLETED` receiver" [W25] | **Off after a reboot** until she opens Lotties and taps Start; the app shows "Listening stopped: phone restarted" |
| Notification | Required for every FGS; Android 13+ hides it from the drawer if `POST_NOTIFICATIONS` is refused (it stays in the Task Manager) | Ask `POST_NOTIFICATIONS` at opt-in (new: the manifest comment says the app never asks today). Text: "Lotties is listening for 'lótis'" / state; actions Pause 30 min, Stop. **Never** an entry, an amount, a baby name; `VISIBILITY_PUBLIC` with the same generic text |
| Phone call | "The call always receives audio"; an ordinary app gets silence; `AudioRecordingCallback.isClientSilenced` reports it [W28] | State "paused during a call" (notification), resume when unsilenced; nothing is spoken during a call |
| Other capturers | "Two ordinary apps can never capture audio at the same time"; the one on top or started last wins; the Assistant may share unless the other source is privacy-sensitive [W28] | Our `AudioRecord` is not privacy-sensitive (so Google Assistant keeps working); silenced = paused, shown |
| Spoken answers in the background | Android 17: audio playback and focus from a non-visible app need an FGS that is not `shortService`; for apps targeting 17, an FGS **with while-in-use capability** (started while visible or from a notification); otherwise playback is silenced without an error [W29] | Our FGS is started visibly or from the notification, so TTS and tones keep working; when the target moves to 37 this is re-checked with `adb shell cmd audio set-enable-hardening throw` |
| Battery optimisation, OEM killers | FGS processes run; some manufacturers stop them anyway (general knowledge, not measured) | In-app guide to the phone's battery settings (no `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, a Play-restricted permission, UNVERIFIED policy detail); the soak measures stops |
| The WebView while locked | Capacitor's `Bridge` lifecycle methods only forward to plugins: no `webView.onPause()` or `pauseTimers()`; the WebView is destroyed only when detached [W31]. Chromium may throttle a hidden page's timers (UNVERIFIED, design 37b section 12) | The page reacts to plugin events (no timers on the path). If it does not answer within 3 s the service says "I could not log that now, open Lotties" and writes nothing |
| Swiping the app away | The Activity and its WebView are destroyed | `onTaskRemoved` stops listening (recommended, Q12) |
| Killed by the system | A restarted service could not get the microphone without the while-in-use start (exemption "A system component starts the service" is listed, its use for a sticky restart UNVERIFIED) | `START_NOT_STICKY`; listening is off; the app shows "Listening stopped at 03:12" (a native last-state file, time only) |
| Play Console | Apps targeting 14+ declare each FGS type (Policy > App content): description, user impact if deferred or interrupted, **a video link** (microphone: "Show the user initiate the microphone actively recording audio or receiving voice commands"), use case **Background Audio Access** with the example "capturing audio for voice commands without saving" [W27] | Owner task (section 8): text drafted by T7, video recorded by the owner on a phone |

### 3.2 iOS

T10 (section 17, 2026-12-01) changes parts of 3.2 to 3.4: see 17.1.3.

| Topic | What applies | Design |
| --- | --- | --- |
| Can it record while locked? | Apple DTS (forum, April 2025): Apple allows "apps that start an audio recording session in the foreground to continue recording indefinitely in the background", shown by "the orange pill in the status bar"; whether App Review accepts it is a policy question DTS "can't give definitive answers" on [W18]. Starting a recording from the background fails (`!rec`, developer reports) | `UIBackgroundModes` gains `audio`; `AVAudioSession` `.playAndRecord`, options `.mixWithOthers` (a white-noise app keeps playing) and `.defaultToSpeaker`, activated on the Start tap in the foreground; one `AVAudioEngine` input tap feeds the ring buffer |
| What runs while locked | The app process (audio engine, our CPU code). The WKWebView's web-content process is suspended (community reports, WebKit and Cordova trackers; not an Apple statement) [W33]; Apple's recogniser in the background is doubtful (2.4) | Vosk for both stages; the TypeScript core in **JavaScriptCore** (a system framework; the JS is bundled in the app, nothing is downloaded: judgement, guideline 2.5.2 not re-read here); a native queue (3.3) |
| Interruptions | A call, Siri, an alarm or another app's non-mixable session interrupt; developer report (January 2026): after a call ends in the background, `setActive(true)` fails with `!int` until the app comes to the foreground; no Apple answer [W19] | On interruption: stop, keep the state "paused: open Lotties to resume"; try to resume on `.shouldResume`, measure how often it works; never promise it |
| Spoken answers while locked | Developer report (October 2026): an `AVSpeechSynthesizer` utterance "pauses mid-utterance the moment the screen locks" despite an active background session; no answer [W21] | While locked: short tones rendered and played through our own audio engine (reliable); speech by `AVSpeechSynthesizer.write` into buffers played by the same engine (UNVERIFIED); the guided test checks it; if speech fails, locked iOS answers with tones only and the full sentence shows in the app later |
| Indicator | iOS shows the microphone indicator (orange dot, the pill in the background) [W18] | Plus the in-app state; no notification (iOS asks no alert permission today) |
| Live Activity | Not needed to keep recording (DTS). `AudioRecordingIntent` (iOS 18): "you must start a Live Activity when you begin the audio recording ... If you don't start a Live Activity, the audio recording stops" [W22]; starting one from the background failed with "Target is not foreground" in a February 2026 report | Not in v1. Later (task T11): a Live Activity with only "Listening for 'lótis'", Pause and Stop (no data), which could make the paused state visible on the lock screen; resuming from it is UNVERIFIED |
| Files while locked | Files with complete protection cannot be read while locked | The queue and the snapshot use `completeUntilFirstUserAuthentication`, app container (not the App Group the widget reads), excluded from backup |
| Force quit, reboot, memory | Listening ends | The app shows when it stopped |
| App Review | 2.5.4: "Multitasking apps may only use background services for their intended purposes: VoIP, audio playback, location, task completion, local notifications, etc."; 2.5.14: "explicit user consent and ... a clear visual and/or audible indication when recording" (microphone included); 5.1.1(iv): alternatives for people who do not consent [W23]. Apple's own background-audio pages describe playback, not recording [W24]. A developer reports a rejection of background recording with "only supposed to be used for audio playback" (2025) [W18]; a May 2026 question on exactly this wake-word design has no answer [W20] | **Rejection risk: medium to high** (judgement). Mitigation: review notes (where the switch is, that it starts only on a tap in the app, the orange indicator, how to stop, that audio never leaves the phone), a short screen recording, the explainer; a build switch to ship iOS without the background mode if it is rejected |

**Plain statement for the owner.** iOS with the screen locked is feasible in code but is the riskiest part of decision 1:
it depends on a Vosk build nobody publishes, on App Review accepting background recording for voice commands, and,
by a developer report not yet checked on a device, it stops at the first phone call until the app is opened. Best alternative if it fails: on iPhone, wake mode
while the app is open (screen on, dimmed, keep-awake while charging), and the locked mode on Android.

### 3.3 Where the command is decided and written

T10: the queue and snapshot formats are in 17.3.4 (account key, `asked`, `target`, envelopes).

| Option | Works locked | One source of truth | Text stored | Verdict |
| --- | --- | --- | --- | --- |
| a. Port parser and rules to Kotlin and Swift | yes | no: three copies of about 1,500 lines of parser plus 600 of rules, growing with section 5; vectors would catch drift, not prevent it | no | No |
| b. Queue the recognised **text** natively, parse later in the page | yes | yes | **yes**: what was said sits in a file until the app opens (against "the recognised text stays in memory") and no answer can be given at speak time | No |
| c. The live WebView decides and writes | Android: yes while the page lives; iOS: no | yes | no | **Android** |
| d. The same TypeScript core run natively (JavaScriptCore on iOS; on Android a JS engine such as the Jetpack `androidx.javascriptengine` sandbox if ever needed, not researched here), deciding on a snapshot; a native queue of **parsed** commands; the page's runner writes later | yes | yes (one bundle, `handsFree/core` built by Vite as a plain script) | no | **iOS while locked** (and the Android fallback only if the measurement shows c is unreliable) |
| e. Capacitor Background Runner | runs only on OS-scheduled tasks ("iOS decides how often", 15-minute minimum on Android, about 30 s per run), no DOM [W32] | | | No |
| f. Write through the server (MCP) from native | needs network and a token; is the assistants' path, not the local single writer | | | No |

**The native queue** (`hands-free-queue.json`, one per account, atomic writes): entries `{id, account, babyId,
spokenAt, command, tier, confirmedAt?, preOutcome}` where `command` is the parsed structure (`{kind: "bottle", amountMl:
120, content: null}`), `preOutcome` the result code the phone spoke; never a transcript, never audio. `id` is a UUID made
at speak time and becomes the event id (idempotent, as the widget outbox's `entry.id`).

**The snapshot for the native core** (`hands-free-snapshot.json`): a pure TS function `planningSlice(context)` keeps of
`HandsFreeContext` only what the rules read (the baby's role and id, the event types, running events with their
payloads, the last finished feed, today's finished bottles, the last nursing in 7 days, the undo slot and the entry it
names, formulas' ids, "Time bottle feedings", units, consent ok). A guard test runs every vector with the full context
and with the slice and requires the same plan. The page writes it while wake mode is on, on every change of the selected
baby's events (debounced) and **when the page hides**; deleted at opt-out, sign-out and account switch. It is the same
kind of data as the widget snapshot, outside the widgets' App Group.

### 3.4 A command spoken with the screen locked, step by step

T10: on iOS one path in the foreground and locked, drained at once while the page is visible (17.2 D1, D4, D5).

**Android (phone locked, service running, page alive).**
1. Vosk fires on "lótis" (conf ≥ T1); if no speech follows within 1 s a soft tone plays (section 4.2).
2. Stage 2 gets the audio from the end of the wake word; the recogniser returns n-best texts.
3. The service sends `wakeUtterance {id, spokenAt, alternatives, confidences}` to the page through the plugin (memory
   only). `HandsFreeWakeHost` (mounted in the app shell while the mode is on, not only on `/lab/voice`) runs `understand`
   and `planHandsFree` on Dexie.
4. Tier A: the runner writes in one Dexie transaction (`via: handsfree`, id = `id`, clock = `spokenAt`) and returns the
   outcome and its sentence; the service speaks it ("Mamadeira de 120 mililitros anotada"). The outbox syncs when the
   network allows.
5. Tier B: the page returns the question ("Temperatura de 38 vírgula 5 graus. Confirma? Diga sim.") and a plan token; the
   service listens 4 s with the yes/no grammar; on "sim" the page **plans again** on the current data and writes if the
   plan is unchanged; else "Não anotei."
6. No answer from the page in 3 s: "Não consegui anotar agora. Abra o aplicativo." (never the app's name: it sounds like the wake word, section 3.6). Nothing is written or kept.

**iOS (phone locked).** Steps 1 and 2 with Vosk for stage 2. Then JavaScriptCore runs the core on the snapshot **plus the
pending queue projected on top** (a sleep started by voice 40 minutes ago is running for "acordou"); tier A appends the
entry to the queue (fsync) and the phone answers ("Mamadeira de 120 mililitros anotada"); tier B asks first and appends
with `confirmedAt`. "Desfazer" on a command still in the queue removes it from the queue (it was never written) under the
same rules (own, last, 60 minutes). At the next foreground (or app start) the page drains the queue: oldest first, the
runner plans **again on the real data** with clock = `spokenAt`, writes, records the applied ids (last 200, as the widget
drain) and only then acknowledges them so native deletes them. A plan that now differs (another phone stopped that sleep
meanwhile) writes nothing and appears in a "Said while the phone was locked" list in the app (time, command kind, outcome;
no text) until dismissed.

**App killed.** Android: the service dies with the process; nothing was queued (the page wrote at once or nothing was
written); the next start shows when listening stopped. iOS: the queue file survives; the next start drains it.
**Sign-out**: pending queue entries count as unsynced data in the existing sign-out warning (CLAUDE.md), then the queue,
the snapshot and the undo slot are deleted and the native listening stops; another account never drains them.

### 3.5 The single writer and the sync contract

- Only `handsFreeRunner.ts` writes. New callers: `HandsFreeWakeHost` (Android live path) and `handsFree/queueDrain.ts`
  (iOS queue); `onlyWriter.test.ts` lists them and still fails for any other writer; native code never writes events.
- Client GUIDs: the event id is the utterance id (live) or the queue entry id; a replay finds it applied and skips it.
- Times: `startedAt`/`endedAt` and `clientUpdatedAt` are the **spoken moment**, as for any offline edit (the person acted
  then; `eventCommands` already takes a `now` option, the widget drain passes `occurredAt`). The server compares the
  client `updatedAt` with the stored `ClientUpdatedAt` as today; nothing compares the phone clock with the server's
  `updatedAt`. The rules' "now" (end at most 5 minutes ahead, undo within 60 minutes) is the spoken moment too.
- `AppOrigin.Sanitize` keeps accepting only `handsfree` from the app.

### 3.6 Contract (as built, T3, 2026-11-29; fix round 2: pt-BR and English)

The interface task T4 (the web host) consumes. TypeScript: `code/web/src/platform/wakeWordTypes.ts` (types, one comment
per field) and `platform/wakeWord.ts` (`wakeWordPlatform()`: non-null only inside the Android app, `@capacitor/core`
loaded lazily, every native payload checked before the page sees it; test `wakeWord.test.ts`). Native: plugin
`LottiesWake` (`code/mobile/android/wake`, section 3.7). The web host that calls it is section 3.8 (T4).

**Languages.** Two wake languages, `pt-BR` (the person says "lótis") and `en` ("Lotties"), section 16. Each has its own
data (`handsFree/wakeLanguages.json`: config, model pin, command grammar), compiled into the service, and its own model
on the phone; both models may be installed at once. A session runs in **one** language, fixed at start; to change it
the page stops and starts again. Every utterance, confirmation and status of the session carries its `language`, and
the page parses (`understandWake`), plans and answers in that language, never in the app's current one.

**Session and account.** At start the page gives an opaque `accountKey` (8-128 of `A-Z a-z 0-9 . _ : -`, never an
e-mail or a name; for example a hash of the account's local database name) and native makes a `sessionId`. Every
status, utterance and confirmation carries both (`WakeRef {id, sessionId, accountKey}`); `claim` and `answer` must
carry them back and native refuses any other pair, and `subscribe(handlers, accountKey)` drops utterances,
confirmations **and statuses** of another account (a status of no session, `accountKey: null`, is delivered; test
"delivers only the page's own account's statuses"). `status()` itself is not filtered: a host compares its
`accountKey` with its own before acting on it. So after a sign-out or an account switch the page can neither receive
nor claim an old session's utterance; it also stops the session (`stop('signed_out' | 'account_switch')`).

**Starting and stopping (fix round 2).** `start` reserves the start on the main thread before it starts the service;
the service takes the options only when Android delivers its start command. A `stop`, `deleteModel`, sign-out or
account switch that arrives in between cancels the reservation: the service then finds nothing, opens no microphone,
says nothing and stops, and the plugin publishes `stopped` with the page's reason (the account and language of the
cancelled start, no `sessionId`). After the service has its session a stop goes through the state machine, and a
later result of the start (the model loading, the recogniser probe) checks it and opens nothing. A second `start`
while one is pending, running or its service is still shutting down is `busy` and never replaces the first one's
options. Pure and tested: `StartGate` (`StartGateTest`).

**Calls (page to native).**

| Call | What it does | Refusals (`WakeError.code`) |
| --- | --- | --- |
| `status()` | `WakeStatus`; `available: false` in a build without the service (plugin not registered) | none |
| `permissions()` / `requestPermissions()` | microphone and (Android 13+) notifications: `granted`, `denied`, `prompt` | none |
| `prepareModel(origin, language)` | downloads that language's pinned model from `<origin>/models/wake/<name>-<12 hex>.zip` (the Lotties web origin, https only; native builds the path, the pin decides what is installed), resumable (one partial file per language), size and SHA-256 checked, unzipped safely, moved into place in one rename next to the other language's model; progress events | `invalid` (origin, language), `busy` (any download running) |
| `deleteModel(language?)` | with a language: stops a session or a pending start in it (`opted_out`) and deletes that model and its partial download; without: stops any session or start and deletes every model, partial download and the last-state file (opt-out, sign-out, account switch) | `invalid` (unknown language) |
| `start(options)` | starts the foreground service. `WakeStartOptions`: `language` (`pt-BR` or `en`), `locale` (the recogniser and voice tag: `pt-BR`, or English with a region such as `en-GB`; bare `en` or another language's tag is `invalid`), `accountKey`, `limitHours` (a `session.limitChoicesHours` value or null for "until I stop"), `night` (tones only), `listenOnly` (soak), `commandEngine` (`auto`, `system`, `vosk`), `commandGrammar` (that language's grammar or null) | `busy`, `not_visible` (the app is not on screen: start only from a tap), `microphone_denied`, `notifications_denied` (also when our notification channel is blocked), `model_absent` (that language's model), `model_problem`, `command_engine_unavailable`, `battery`, `invalid` |
| `pause()` / `resume()` | the person's pause (`session.pauseMinutes`, the microphone closes) and its end | none (no session: the current status) |
| `stop(reason)` | `user`, `signed_out`, `account_switch`, `consent_required`, `role_cannot_log`, `opted_out`; also cancels a start the service has not taken yet | `invalid` for any other reason |
| `claim(ref)` | **before writing** for an utterance or a "yes" (`WakeRef`): `true` = write now, then answer; `false` = write nothing, also when the call fails or times out (fail closed) | none |
| `answer(answer)` | `WakeAnswer` below, with `sessionId` and `accountKey`; `false` when native no longer waits for that id, for another session or account, a refused sentence (below), or when the call fails | none |
| `lastStop()` / `clearLastStop()` | how the last session ended while the app was not running (`stoppedAt`, `reason` incl. `reboot`, `killed`) | none |
| `subscribe(handlers, accountKey)` | events below (utterances, confirmations and statuses of that account, statuses of no session, all progress); returns the unsubscribe | a `WakeError` after removing what it added |

**Events (native to page).** `wakeState` (`WakeStatus` on every change), `wakeUtterance`, `wakeConfirmation`,
`wakeModelProgress` (`WakeModelProgress`: a `WakeModelStatus` plus its `language`).

- `WakeStatus` adds `language` (the session's, or the cancelled start's; null with none) and `models` (`{ "pt-BR":
  WakeModelStatus, en: WakeModelStatus }`, every language's model; it replaces round 1's single `model`).
- T5 (measurement, section 6.8) adds `lastWake` (`WakeMoment {phrase, confidence, partial, at, screenLocked}`: the
  session's last wake, kept after its command, so a wake with no command is seen; `at` is the wall time of the end of the
  wake word, a new value is a new wake; `screenLocked` is `KeyguardManager.isKeyguardLocked` at the wake, null when
  unknown; null before the first wake or with no session) and `meters` (`WakeMeters {cpuMs, batteryPercent, charging,
  rejectedWakes}`: `Process.getElapsedCpuTime` of the whole app process, the battery as the low-battery check reads it,
  the session's final spotter results that held a wake phrase below the threshold; null with no session). Both are
  engine spellings and numbers, never speech; the page reads them as null from an older service.
- `wakeUtterance {id, sessionId, accountKey, language, spokenAt, answerBy, alternatives, confidences, engine,
  audioPath, wake: {phrase, confidence}, paused, noisy, listenOnly}`. `id` is a UUID made at the wake: the event id
  (idempotent). `language` is the session's: parse `alternatives` with it. `spokenAt` (epoch ms, the end of the wake
  word) is the entry's clock. `answerBy` = sent + `command.pageAnswerTimeoutMs` (3 s). `confidences` are 0-1 or null
  (Vosk n-best scores are not probabilities: always null). `audioPath: own_mic` means the system recogniser ignored
  our pipe and opened the microphone itself (T6 measures it); when our capture is still silenced as stage 2 ends,
  another app holds the microphone and the result is dropped (`AudioPathRule`, then `paused mic_taken`).
  `wake.phrase` is the engine spelling, for the guided test only, never shown as a word; `wake.partial` (T5) is true
  when the wake was confirmed by two partial results rather than a final one (null from an older service). `noisy`: heard while the
  threshold was raised: tier B (4.3).
- `wakeConfirmation {id, sessionId, accountKey, language, token, answer: yes|no|none, answerBy}` after an `ask`:
  `token` is the page's own; `answerBy` only for `yes`.

**Answers (page to native).** `logged {speech}` (only after a granted claim: speak, then the success tone); `info
{speech}` (a question's answer); `refused {speech}` (refusal tone, then the reason); `ignored` (silence: no command,
listen-only); `ask {speech, token}` (tier B: speak, then the yes/no grammar for `confirm.listenMs`); `control {control:
pause|stop, speech}` ("lótis, pare de ouvir", "Lotties, stop listening": speak, then pause or stop). Sentences: in the
session's language, no baby, formula or person name (4.2), from the page's i18n; native keeps them in memory only.
Two sentences are refused (`answer` is false, then the timeout sentence):

- **A sentence that names the wake word** (fix round 2): any `speech` containing the session language's spoken wake
  word, a recognised spelling or a wake phrase (pt-BR "Lotties", "lótis", "lotes", "lótus", "lote", "peça ao lotes";
  English "Lotties", "Lottie", "Lottie's", "lotus", "lot ease", "ask Lottie"...; `SelfWake`): the phone would wake on
  its own voice. Say "o aplicativo" / "the app", never the app's name.
- **An `ask` sentence that ends with a confirm word** (its last two words are checked against that language's
  `confirm.yes` and `confirm.no`): its own echo would be the last sound before the yes/no stage. Put the instruction
  first: "Diga sim para anotar a temperatura de 38 vírgula 5 graus.", "Say yes to log a temperature of 38.5
  degrees." (T4 owns the copy); "... Confirma? Diga sim." and "... Say yes." are refused.

**The "yes" token.** Native recognises that language's `confirm.yes` words (pt-BR `sim`, `pode`, `confirmo`; English
`yes`, `yeah`, `confirm`) with the Vosk yes/no grammar; a no word (`não`; `no`, `nope`) anywhere is `no`; a yes word
below 0.6 confidence, or with any other word (`[unk]` and the English distractors included), is `none`. The yes/no
stage starts only after the text-to-speech engine says it **finished speaking the question**, then discards everything
for an echo guard (`EchoGuard`: 400 ms, 1,200 ms when a Bluetooth, BLE or hearing-aid output is connected), then
listens `confirm.listenMs`; when speech is already going on as the window opens, a result whose first word starts
within 150 ms of the opening is rejected (`ConfirmWindow`), as a reply spoken over the question is. **Nothing can be
confirmed unheard** (fix round 2): a question that was not spoken to its end (no offline voice of the language, the
voice engine not ready yet, an engine error, a cut, night mode) never opens the window; native plays the refusal tone
and sends `wakeConfirmation` `none`, so the page writes nothing. Only `yes` sends the page back to work: it plans
**again** on the current data, claims, writes and answers `logged` or `refused`; one question per command (a second
`ask` is refused). `no` and `none` are answered by native ("Não anotei." / "Okay, I didn't log it.") and must write
nothing.

**When no page answers.** No claim or answer by `answerBy`: native says "Não consegui anotar agora. Abra o
aplicativo." / "Sorry, I couldn't log that right now. Please open the app.", refuses any later claim or answer for
that id, and returns to listening; nothing is written or kept (no queue on Android: section 3.4). A granted claim gives
the page 5 s (`WakeMachine.WRITE_MS`, a local Dexie write) to answer; without an answer native says "Confira no
aplicativo se foi anotado." / "Please check the app to see if it was logged." (it may have been written). A `logged`
answer without a granted claim is refused: **the page must claim before it writes**, so a write never follows the
timeout sentence. Listen-only: claims are always refused, nothing is spoken, a silent page is silent. Night: tones
only, so an `ask` is answered with the refusal tone and `none`, and nothing is logged. Native's own sentences never
name the app or the wake word (`SpokenStringsTest` reads both string files).

**Self-wake and the echo guard (fix round 2).** After every spoken sentence or tone (an answer, a refusal, the timeout
sentences, the wake tone) the spotter listens again only after the same echo guard (`Effect.Spot(echoGuard)`,
`AudioLoop.Mode.Spot(guardMs)`): audio is discarded for 400 ms (1,200 ms on a wireless output) after the engine's
"done", and the gate's pre-roll never reaches back into it. A sentence still playing after its longest plausible time
is cut before the spotter listens.

**Phases (`WakeStatus.phase`) for the screens of section 9.** `off`; `starting` (model loading, word check, microphone);
`listening`; `wake_heard` (up to 1 s, then the wake tone and 5 s); `command`; `waiting_page`; `writing` (claimed);
`answering`; `confirming`; `paused` with `reason` `user` (until `pausedUntil`), `call`, `mic_taken`; `stopped` with
`reason` `user`, `voice`, `limit`, `battery`, `task_removed`, the page's reasons, `model_problem` (with
`missingWords`), `command_engine_unavailable`, `microphone_denied`, `notifications_denied`, `audio_error`, `error`.
`reboot` and `killed` come only from `lastStop()`. Each language's model state (`absent`, `downloading`, `ready`,
`problem` with `not_pinned`, `network`, `http`, `size`, `checksum`, `unzip`, `storage`, `load`) is in every status
(`models`).

**The command grammar (data contract).** `WakeCommandGrammar {version, model, language, phrases}` =
`handsFree/commandGrammar.ts` `commandGrammar(language)` (committed as `commandGrammar.json` and
`commandGrammar.en.json`): `language` must be the session's and `model` that language's pin `name` (else `invalid`);
phrases are lower-case words of that language's phrase rule (English: one inner apostrophe allowed), single spaces,
NFC, plus `[unk]` (required), at most 20,000. Native checks every word with `vosk_model_find_word` and refuses to
listen on a miss. With null, `commandEngine: vosk` and `auto` on Android 12 or older (or without the phone's on-device
language) fail with `command_engine_unavailable`.

**What the web host calls (T4), in order.** `S` = `wakeWordPlatform()` (null: no wake mode on this device; do
nothing). `D` = `wakeLanguageData(wakeLanguageFor(appLocale))` (`handsFree/wakeLanguage.ts`; null language: no wake
mode in this app language). `K` = the account key.

1. **Mount** (app shell, while signed in and the mode may be on): `unsubscribe = await S.subscribe({state, utterance,
   confirmation, modelProgress}, K)`, then `await S.status()` (compare its `accountKey` with `K`; another account's
   running session: `await S.stop('account_switch')`), then `await S.lastStop()` (show when listening stopped while
   the app was closed, then `S.clearLastStop()`). Unmount: `await unsubscribe()`.
2. **Opt in** (a tap): record the consent (section 7), then `await S.requestPermissions()` (both `granted`, else
   explain and stop here), then, if `status.models[D.language].state` is not `ready`, `await S.prepareModel(location
   origin, D.language)` (handle `modelProgress` for that language; `problem` and `busy` are shown, a retry resumes).
3. **Start** (a tap, the app on screen): `await S.start({language: D.language, locale: D.recognizerTag, accountKey:
   K, limitHours, night, listenOnly, commandEngine: 'auto', commandGrammar: D.commandGrammar})`. It resolves with
   `starting`; the session's statuses then arrive as `wakeState`. On `busy` right after a stop, wait for the next
   `wakeState` (`stopped`/`off`) or about a second and try once more. Refusal codes are shown (`not_visible`: ask for
   a tap in the app).
4. **`wakeState`**: show the phase and reason (section 9); `stopped`: the session is over (`model_problem` lists
   `missingWords`); `speech: tones_only`: tier B questions cannot be asked by voice in this session.
5. **`wakeUtterance` u** (already filtered by account): if the app is not ready (consent lost, role cannot log, no
   baby) answer `refused` or stop; else `understandWake(u, {...context, locale: u.language})` (`u` carries `alternatives` and `confidences`), `planHandsFree`;
   - tier A write: `if (await S.claim(u))` write through the runner (id = `u.id`, clock = `u.spokenAt`), then
     `S.answer({id: u.id, sessionId, accountKey, kind: 'logged', speech})`; a refused claim writes nothing;
   - nothing to write: `answer` `refused` (with the reason), `info` (a question), `ignored` (listen-only, no
     command) or `control` (pause/stop by voice);
   - tier B: `answer` `ask` with a fresh `token` (the plan's), instruction first, no wake word.
   All before `u.answerBy`; an `answer` that returns false means native no longer waits (do not retry it).
6. **`wakeConfirmation` c**: `yes` (before `c.answerBy`): plan **again** on the current data in `c.language`; if the
   plan is unchanged, `claim` and write, then answer `logged`, else `refused`. `no` / `none`: write nothing, answer
   nothing (native already spoke).
7. **Stop**: the person's Stop (`S.stop('user')`), sign-out (`S.stop('signed_out')` then `S.deleteModel()`),
   account switch (`S.stop('account_switch')`), consent lost (`'consent_required'`), a role that cannot log
   (`'role_cannot_log'`), opt-out (`S.deleteModel()`, which stops with `opted_out`), app language changed (stop,
   then start again with the new `D` after the model of that language is ready; `S.deleteModel(oldLanguage)` only if
   the person asks to free the space). Each of these may come right after a start: it always wins.
8. **Pause / resume** from the app: `S.pause()`, `S.resume()` (the notification has its own).

### 3.7 Android service (as built, T3, 2026-11-29; fix round 2: pt-BR and English)

- **Module `:wake`** (`code/mobile/android/wake`, package `app.lotties.app.wake`), an Android library so its manifest
  (`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `POST_NOTIFICATIONS`, `WAKE_LOCK`, `LottiesWakeService`
  with `foregroundServiceType="microphone"`, not exported) and Vosk reach the app only when the app depends on it.
- **Build flag `LOTTIES_WAKE_WORD`** (Gradle property `-PLOTTIES_WAKE_WORD=true` or environment variable; `true`, `false`
  or empty, anything else stops the build; default empty = off). Off: the app does not depend on `:wake`, and
  `app/src/wakeOff/java/.../WakeWordPlugins.java` registers nothing, so the merged manifest, the permissions and the APK
  are what they were (no microphone service, no Vosk or JNA), and the web contract answers `available: false`. On:
  the module, its manifest entries, Vosk and the `LottiesWake` plugin are in. Why: Play asks for a foreground service
  declaration (Policy > App content, with a video) for apps targeting 14+ that declare a type; whether an unused entry
  alone triggers it is not stated on the help page [W27] (UNVERIFIED), so no release carries the entry until the
  owner files the declaration. CI compiles, lints and unit-tests `:wake` in every build, checks the default APK has no
  `FOREGROUND_SERVICE_MICROPHONE`, no wake service and no `libvosk.so`, then builds, lints and unit-tests the app with
  the flag, checks that APK has the service and no `armeabi`, `mips` or `mips64` library, and uploads it
  (`android-debug-apk-wake-word`) for the owner's device checks. The Mobile release workflow fails a
  release whose APK or AAB carries the permission, the service or `libvosk.so`/`libjnidispatch.so` while the flag is
  not `true`. Guards: `WakeWordGateTest` (app) and
  `SourceGuardTest` (`:wake`: no log, no file but the model and the last state, no network but the model download with
  no personal header, only `createOnDeviceSpeechRecognizer`, no boot or sticky restart, only the plugin starts it).
- **Wake data, per language** (fix round 2): every language of `handsFree/wakeLanguages.json` (pt-BR: wakeConfig.json
  and wakeModel.json; en: wakeConfig.en.json and wakeModel.en.json) is compiled into `BuildConfig.WAKE_DATA_JSON`
  (`{"<language>": {"config", "model"}}`, one source; a page cannot hand native another pin) and read by
  `WakeLanguages` (`WakeLanguageData`: settings + pin). Per language: the phrase rule (pt-BR accents; English one inner
  apostrophe), wake phrases and distractors (English has 17, also in its yes/no grammar), yes/no words, the echo
  guard's confirm words, the recognised spellings native's sentences must never say, the model pin and its install
  folder. The session's language picks one of them at start; a config filed under another language, or a command
  grammar of another language or pin, is refused.
- **Models side by side**: `ModelStore` is one store per pin; installs keep every pin of the build (`model-<12 hex>`
  per language, its `.files.json` manifest, its own partial download `download-<12 hex>.part`) and remove only older
  pins and leftovers; `deleteModel(language)` removes one, `deleteModel()` all (and the last-state file).
- **Locale, voice and recogniser** (`LanguageTags`, `VoiceChoice`): the session's `locale` must be a tag of its
  language (`pt-BR` exactly; English with a region, never bare `en`). The service reads its strings in that locale
  (values-pt-rBR, or values for English, whatever the phone's language). The voice is an installed offline voice of
  the locale, else, for English only, another installed offline English voice (the phone's region, US, GB, any), else
  tones only: never a voice of another language (pt-PT never stands in for pt-BR). Stage 2 on the system recogniser
  asks for the installed on-device language that fits, resolved as the app's speech plugin does
  (`SpeechCodes.resolveLanguage`): the exact tag, then for English the phone's region, en-US, en-GB, any English with
  a region; never another primary language, never bare `en`, always `createOnDeviceSpeechRecognizer` with
  `EXTRA_PREFER_OFFLINE` (never server recognition).
- **Starting and stopping** (fix round 2, `StartGate`, section 3.6): the plugin reserves the start before
  `startService`; a stop or a model deletion before the service took the options cancels it (the service then stops
  silently), and `busy` covers a pending start, a running service and one still shutting down. Before round 2 a stop
  sent between `start` and the service's creation found no session and was lost (the page believed listening was
  off while it went on), and two quick starts both passed the busy check (the second replaced the first's options).
- **Timers on a sleeping phone** (fix round 2, `CpuHold`): the 250 ms ticker is a `Handler` (the uptime clock stops in
  deep sleep). While the microphone records, the capture keeps the CPU awake (UNVERIFIED on a device: the device
  checklist measures it), so the deadlines, the session limit and the battery check run on time. During a pause by the
  person the microphone is closed and nothing would, so "Pause 30 min" could end late and the limit and the battery
  check could wait for the next wake-up. The service now holds a **partial wake lock only while paused by the person**,
  with a timeout of the rest of the pause plus one minute (it ends by itself if anything goes wrong), released on any
  other phase and at every stop. Why this mechanism: `WAKE_LOCK` is a normal permission granted at install (already
  merged into the app by Firebase; the compile check prints the permissions the flag adds); exact alarms need
  `SCHEDULE_EXACT_ALARM` (denied by default for apps targeting Android 14+) or `USE_EXACT_ALARM` (restricted by Play to
  alarm and calendar apps): excluded; inexact alarms (`set`, `setWindow`, `setAndAllowWhileIdle`) may fire many
  minutes late, so they would not make "until 14:30" true. Cost: during a pause the CPU stays awake idle (less than
  listening, which also runs the capture and the recogniser). Not verified: that Doze honours a foreground-service
  process's wake lock on every phone (AOSP keeps wake locks of processes at foreground-service state; not read on a
  primary source here) and how Android vitals counts it ("excessive partial wake locks": a pause is at most 30
  minutes; repeated pauses add up, UNVERIFIED).
- **The phone never wakes itself** (fix round 2, `SelfWake`, echo guard): native's spoken sentences no longer say the
  app's name ("Abra o Lotties" sounded like "lótis"): "Não consegui anotar agora. Abra o aplicativo.", "Confira no
  aplicativo se foi anotado.", "Sorry, I couldn't log that right now. Please open the app.", "Please check the app to
  see if it was logged.", "Okay, I didn't log it." (`SpokenStringsTest` checks both files against both languages'
  wake data). A page sentence naming the wake word is refused. After every sentence or tone the spotter listens again
  only after the echo guard (400 ms, 1,200 ms wireless) and without pre-roll into it; a sentence still playing past
  its longest plausible time is cut first. The notification still names the wake word the person says ("O Lotties
  está ouvindo "lótis"", "Listening for "Lotties"") because it is read, not spoken.
- **Nothing confirmed unheard** (fix round 2): `Speaker.say` reports whether the sentence was spoken to its end; an
  `ask` that was not (no offline voice, the voice engine not ready, an error, the watchdog) sends `none` and plays the
  refusal tone instead of opening the yes/no window. Night mode does the same for every `ask`.
- **No payload in logcat**: Capacitor 8.5.3's bridge logs every plugin result and event payload in a debuggable build
  (native-bridge `logFromNative` writes `JSON.stringify(result.data)` to the console; `BridgeWebChromeClient`
  forwards console messages to logcat through `Logger`; `CapConfig` turns logging on for `loggingBehavior: debug`, the
  default, when the app is debuggable), so utterance texts and spoken answers would reach logcat in the debug APK.
  The flag-on build gives the bridge the app's own `capacitor.config.json` with `android.loggingBehavior: none`
  (`app/src/wakeOn/.../WakeWordPlugins.quietConfig`, through `CapConfig.loadFromFile`), and registers the plugin only
  if that configuration loaded with logging off. Default builds keep their configuration (the existing `LottiesSpeech`
  results are logged the same way in their debug builds, release builds log nothing).
- **Pure parts with JVM tests**: `WakeMachine` (phases, deadlines, claim, answers, "sim", listen-only, night, limits,
  pauses, calls, the echo guard flag, unheard questions, sentences naming the wake word, English confirm words),
  `StartGate` and `CpuHold` (`StartGateTest`), `LanguageTags`, `SelfWake`, `WakeLanguages` (both languages' data, the
  real command grammars), `RingBuffer`, `FeedTimeline` (Vosk word times are seconds of audio fed, which has gaps where the gate
  was closed; `Reset()` does not restart that clock), `FrameActivity`, `EnergyGate`, `WakeMatcher` + `WakeDebounce`
  (final result, or the same hit in two partials), `ConfirmRules`, `ModelIntegrity`, `DownloadPlan`, `SafeUnzip`,
  `ModelInstall`, `SessionRules`, `LastState` (times and a reason code only), `Tones`, `WakeWire` (the JSON above).
- **Android parts, compiled only**: `AudioLoop` (one `AudioRecord` VOICE_RECOGNITION 16 kHz, 20 ms frames, spotter fed
  in 100 ms chunks while the gate is open, `AudioRecordingCallback` silencing on Android 10+), `SystemCommand` (Android
  13+ on-device recogniser with `EXTRA_AUDIO_SOURCE` pipe, `EXTRA_PREFER_OFFLINE`), `VoskEngine` + `VoskWords` (a JNA
  mapping of `vosk_model_find_word`, which the vosk-android 0.3.75 Java binding does not expose; a missing symbol fails
  closed), `Speaker` (an offline voice of the session's language or tones only), `WakeNotifier`, `ModelStore` (no-backup storage),
  `LottiesWakeService`, `LottiesWakePlugin`. Pure and tested since round 1: `EchoGuard`, `ConfirmWindow`,
  `AudioPathRule`, `VoiceChoice` (installed, offline voices only: never `networkTts`, `notInstalled` or one that needs
  the network), the install manifest (`ModelInstall.verify`).
- **Behaviour**: started only from `start()` while the app is resumed, with `startService` (allowed for a visible app);
  the service then calls `startForeground` with the microphone type itself, so a refused promotion stops it cleanly
  instead of the "did not call startForeground" crash of `startForegroundService`. `START_NOT_STICKY`, no boot
  receiver, `onTaskRemoved` stops; one idempotent teardown runs from every stop and from `onDestroy` (ticker removed,
  late posts and the model loading find it torn and open nothing); the audio thread's recognisers and the model are
  freed only after the thread has ended (if it outlives the 1 s join it frees them itself). Heartbeat in the
  last-state file every minute; battery under 15 % unplugged stops (checked every minute); a call (audio mode in call,
  communication or ringtone) or another capturer pauses and resumes after. The notification shows listening, paused
  until, paused during a call, paused by another app, with Pause 30 min or Resume (Resume requires an unlocked phone,
  `setAuthenticationRequired`, Android 12+) and Stop. **Listening is never invisible**: a start is refused when
  notifications are off or our channel is blocked; mid-session the service checks every second and stops
  (`notifications_denied`) when either happens; a swipe-away of the notification (allowed for foreground services
  since Android 14) brings it back at once through its delete intent (Android lets an app post its notification
  again; it does not let it forbid the swipe).
- **Model integrity after install**: the install writes `model-<12 hex>.files.json` (size and SHA-256 of every file).
  When Vosk cannot load the model, it is deleted only if the files no longer match it; out of memory, or matching
  files, keep it (status `problem: load`).
- **Dependency**: `com.alphacephei:vosk-android:0.3.75` (Apache-2.0, POM and Gradle module read on Maven Central
  2026-11-29), whose module metadata adds `net.java.dev.jna:jna:5.18.1` as an aar (Apache-2.0 OR LGPL-2.1-or-later,
  used under Apache-2.0; no `NOTICE` file in JNA 5.18.1, its native part bundles libffi, MIT, "Copyright (c) 1996-2022
  Anthony Green, Red Hat, Inc and others", in `native/libffi/LICENSE`). `libvosk.so` is built by vosk-android's
  `android/lib/build-vosk.sh` (read at the 0.3.75 commit) with OpenBLAS 0.3.20 (BSD-3-Clause), CLAPACK 3.2.1 (alphacep
  fork, BSD-3-Clause, with libf2c under its own permission notice), OpenFst 1.8.0 and Kaldi (alphacep forks,
  Apache-2.0); none of these repositories has a `NOTICE` file. Credits: curated `voskEngine`; the license texts
  (OpenBLAS, CLAPACK, libf2c, libffi) are in THIRD_PARTY_NOTICES.md, section "Native libraries of the Android wake word
  builds", generated from `code/web/src/credits/native-notices.json`. Size (compile check of
  2026-11-29): the universal debug APK grows from 20,609,951 to 62,777,608 bytes (+42.2 MB: native libraries are
  stored uncompressed for every ABI); `libvosk.so` is 10.0 MB (arm64-v8a), 9.0 MB (armeabi-v7a), 10.4 MB (x86), 10.3 MB
  (x86_64), `libjnidispatch.so` 0.12-0.18 MB per ABI. A Play bundle splits by ABI, so a phone gets about +10.2 MB
  installed (arm64; the download is smaller, UNVERIFIED). JNA also brings `armeabi`, `mips` and `mips64` copies of
  `libjnidispatch.so` that no Lotties phone uses: the flag-on build excludes them (`app/build.gradle`
  `packaging.jniLibs.excludes`, fix round 2) and the compile check fails if one is packaged. The only permission the
  flag adds is `FOREGROUND_SERVICE_MICROPHONE` (the others, `WAKE_LOCK` included, were already merged from Firebase
  and WorkManager; re-read in the compile check summary after round 2).
- **Never run on a device** (checklist for T6, with the `android-debug-apk-wake-word` artifact; T4's host or a debug
  page has to call the plugin first): `vosk_model_find_word` resolves in the AAR's `libvosk.so`; the model loads from
  no-backup storage and every grammar word is found; the download resumes after a cut and refuses a wrong file; the
  service starts from a tap and shows the notification (and refuses from the background); the spotter wakes on
  "lótis" spoken as "lotes"/"lótus" and how often on TV; wake-to-command timing (the ring buffer start 60 ms before the
  Vosk word end); whether Google's on-device recogniser reads our pipe (`audioPath`) or opens the microphone, and its
  n-best quality; offline pt-BR voice present or tones only; tones not heard as speech; the page answers within 3 s
  after 1 h and 8 h locked; a call pauses and resumes (Android 10+; below 10 only the audio mode is seen); another
  capturer pauses; Pause 30 min reopens the microphone from the background; swipe-away, battery under 15 % and the
  limit stop; after a reboot or a kill `lastStop()` says `reboot` or `killed`; CPU and battery per hour. Round 1
  adds: the echo guard against the phone's own question (speaker and a Bluetooth speaker), a reply spoken over the
  question, the notification swiped away (re-posted) and the channel blocked (stops), Resume asking to unlock, the
  debug APK's logcat free of plugin payloads, another app taking the microphone during stage 2. Round 2 adds, in
  **both languages**: a `stop` sent right after `start` (sign-out, account switch) leaves the notification gone and the
  microphone indicator off; two quick taps on Start start one session; "Pause 30 min" with the screen locked and the
  phone still for 30 minutes resumes within a few seconds of the time shown, and a 2 h limit ends on time with the
  screen off (listening and paused); the phone does not wake on its own sentences or tones (each sentence of section
  3.6 played at full volume, speaker and Bluetooth); a tier B question on a phone with no offline voice (or the voice
  disabled) writes nothing and plays the refusal tone. **English**: the spotter wakes on "Lotties" (heard as `lottie`
  or `lot ease`) and on "hey Lotties" / "ask Lotties"; how often "Lottie" as a name, "lots of", "a lot", "the lot is"
  and English TV wake it; "yes", "yeah", "confirm" confirm and "yes please", "sure", "sim" do not; an en-GB (and an
  en-AU) phone gets its own region's on-device recogniser, or en-US when only that is installed, and never a
  Portuguese one; the voice is English (its region, else another English one) or tones only, never Portuguese; the
  notification and the native sentences are English in an English session on a Portuguese phone and Portuguese in a
  pt-BR session on an English phone; both models installed at once, one deleted keeps the other working; switching
  the app's language stops the session and a new start runs in the other language.

### 3.8 Web host and screens (as built, T4, 2026-11-29)

Behind the web build flag **`VITE_WAKE_WORD`** (the `VITE_VOICE_LAB` pattern: the exact value `true`, inline
comparisons, lazy chunks; **not** set in `code/web/.env.native`, so no build carries it today), Android app only, and
only where `status().available` is true (a native build with `LOTTIES_WAKE_WORD=true`). `wakeWordSwitch.test.tsx` proves
the default build has none of it: no file outside `wakeWord/` imports it statically, every reach (AppShell, Settings,
sign-out, account switch, the Speak button, the voice commands tab) is a dynamic import or a check behind the comparison,
and the shell and Settings render nothing of it. Files: `code/web/src/wakeWord/` (docs/agents/filemap.md).

**The protocol as enforced** (`wakeWord/wakeHost.ts`, steps of 3.6):
- *Mount* (`HandsFreeWakeHost` in `layout/AppShell.tsx`, every screen of the parents' shell): `subscribe(handlers,
  K)`, `status()` (another account's running session or start: `stop('account_switch')`; its status is ignored),
  `lastStop()` (shown in the state line, then `clearLastStop()`). `K = wakeAccountKey(db.name)`: `a` + 40 hex of a
  SHA-256 of the account's local database name (never an e-mail or a name).
- *Every message* is checked again on the page (the plugin filters too): this account, the running session's id and
  its language; otherwise it is dropped (native times out). Messages are handled one at a time, in order.
- *Utterance*: past `answerBy`: nothing. Listen-only (the utterance's flag **or** the session's): `answerListenOnly`
  (`wakeWord/listenOnly.ts`, which imports only the contract types: it can reach no writer, pinned by a test). Not
  ready: no current core consent (refused, then `stop('consent_required')`), no baby (refused), a role that cannot
  log (refused, then `stop('role_cannot_log')`). Else the runner's read-only `planWakeHeard` (wakeRules `understandWake`
  in the utterance's language, `planWake` at the spoken moment, `wakeTier` with `noisy` and the n-best amounts):
  session control: `control`; nothing to write: `info` (the two questions) or `refused` (every reason has a sentence);
  tier B: `ask` with a fresh token (instruction first), kept only if native accepted the ask; tier A: `writeWake`.
- *`writeWake`* (`handsFree/handsFreeRunner.ts`, the only writer, `onlyWriter.test.ts` lists the host as its second
  caller and pins the order): plans again read-only and goes on only if the plan equals the expected one; **then
  claims** (the host's claim callback refuses after `answerBy`, after a sign-out or unmount, and fails closed); only a
  granted claim writes, in one transaction that plans a third time and rolls back if the plan moved; clock = the spoken
  moment (`spokenMoment` refuses a clock before 2020 or more than 5 minutes ahead), the one created entry's id = the
  utterance id (a second id rolls back), `via: handsfree` from the rules. After a granted claim the answer is `logged`,
  or `refused` ("the log changed") when the plan moved, or `refused` when the transaction failed.
- *Confirmation*: only the token of a pending question of this session, id and language; one use; `yes` before its
  `answerBy` re-checks consent, role and the same baby, then `writeWake` with the confirmed plan (so a plan changed by
  another phone writes nothing and says so). `no` / `none`: nothing written, nothing answered. A stopped session drops
  its pending questions.
- *Start* (`wakeWord/wakeController.ts`, from a tap): `wakeLanguageData(language)` gives `language`, the recogniser tag,
  the command grammar; the person's limit, night and listen-only; `commandEngine: 'auto'`. A `busy` waits for the next
  stopped/off status (or 1 s) and tries once more.
- *Stops*: the person (state line, Settings, notification), sign-out (`session/endSession.ts` -> `wakeSignOut.ts`:
  `stop('signed_out')`, `deleteModel()`, the choices cleared, before the database is deleted), account switch (mount,
  and `deviceState.ts` clears the choices), consent lost (`consent_required`, also when the consent gate unmounts the
  shell), a selected baby whose role cannot log (`role_cannot_log`), opt-out or hands-free switched off (`deleteModel()`,
  which stops with `opted_out`, and the consent recorded off), the app's language changed while the session follows it
  (`stop('user')`).

**Spoken sentences** (`wakeWord/wakeSpeech.ts`, catalog `wakeWord.speech.*` in both languages): every written outcome,
every question answer, every refusal code and every parser reason, the host's own refusals, the two controls, the tier
B questions ("Diga sim para anotar uma mamadeira de 350 mililitros.", "Say yes to log a bottle of 350 milliliters.",
the temperature form "Diga sim para anotar a temperatura de 38 vírgula 5 graus." / "Say yes to log a temperature of
38.5 degrees." for step 3). Amounts in the person's units, spelled for speech ("120 mililitros", "4 ounces"; pt-BR
decimals with "vírgula"). The session language's catalog is loaded before answering, whatever the app's language.
`namesWakeWord` and `endsWithConfirmWord` are native's SelfWake and EchoGuard rules: the host never sends a sentence that
breaks them (it falls back to "Não anotei: não entendi."), and `wakeSpeech.test.ts` checks every sentence in both
languages and unit systems against both languages' wake data, the instruction-first form, no baby or medicine name, no
advice.

**Screens** (section 9): Settings > Experimental > Hands-free (shown only when the hands-free switch is on) > "Listen for
“lótis”" / "Listen for “Lotties”" (the session language's word): the explainer (the points of section 7, the English
Lottie warning, two boxes; "Turn on" stays off until both are ticked), then the language of the listening (the app's,
or pt-BR / English), the Lottie warning again for English, the speech model of that language (size, Wi-Fi hint,
progress, every `problem`, `busy`, retry, delete), permissions (microphone, notifications, Allow), the battery guide,
the limit (2, 4, 8, 12 h default, until I stop), night tones, listen-only, Start / Pause / Resume / Stop with the state
and the start refusals, and "Turn listening off on this phone". The state line under the header on every screen of the
shell: every phase and pause reason, night, noisy, tones only, the session end; after a stop the person did not cause,
or one that happened while the app was closed, the reason until dismissed (with `missingWords` for `model_problem`).

**Fix round 1 (2026-11-29, independent test at c6e8cd4a).**
- *No punctuation can be relied on.* Vosk never writes "?", and the phones' on-device recognisers do not reliably
  either (Android's often writes none; Apple's may add it, UNVERIFIED per phone and language), so the parser's
  question-mark check (`tokenized.questionMark`) almost never fires: "ela dormiu?", "fez cocô?", "já tomou mamadeira de
  120?", "ela acordou?" (asked by intonation) reached tier A as statements and wrote. Rule now
  (`voice/statementShape.ts` `statementShaped`, moved from `handsFree/wakePhrasing.ts` when tap and speak took the same
  rule, by the words' form, both languages): after the wake form, a sentence
  holding a finite past verb (pt-BR -ou/-eu/-iu and the irregular forms; English -ed and the irregular past and
  auxiliaries; numbers are never read as words), a subject ("ela", "she", "baby"...) or "já" / "already" / "just" is
  statement-shaped and **never writes at tier A**: tier B reason `may_be_question` (any alternative of the n-best list
  counts). A request verb before it ("marque que ela dormiu", "log that she woke up") or a noun / imperative form
  ("mamadeira de 120", "fralda de xixi", "peito esquerdo", "pausa a mamada", "wet diaper", "stop nursing", "undo")
  stays tier A. Question openers without their mark ("será que", "quando ...", "did she", "has he", "is she") already
  refused; English "already" is refused as tap and speak refuses it; tests pin all of them
  (`wakePhrasing.test.ts`, the host tests). Every vector command worded as a statement is tier B on every fixture log.
- *A repeat asks first* (`wakeRules.ts` `recentTwin`, `TWIN_WINDOW_MS`, 2 minutes per kind; fix round 2): a create
  is tier B `duplicate` when a live entry of the same type for the baby, of **any origin** (a tap, Alexa, Siri,
  hands-free), was started and **created** within the window (creation recency: an edited or backfilled old entry
  never counts) and no value conflicts: one side's values (origin marks left out) are all in the other's, so
  "mamadeira de 120" then "mamadeira de 120 de fórmula" asks in either order, while another amount, formula against
  breast milk or another diaper content is a new entry. The question names the kind only, true whoever logged it:
  "Já existe uma mamadeira anotada agora há pouco. Diga sim para anotar de novo." / "There is already a bottle
  logged just now. Say yes to log it again." Never dropped silently. `createdAt` of an entry synced from another
  phone is that phone's clock: a skew only moves when it asks, never what it writes.
- *Copula-less stops* ("sleep over", "nap over", "nursing over"): "over" is a statement word (round 2); one-word
  nouns ("poop", "xixi", "asleep"), "fim do sono" / "fim da mamada", imperatives and request-verb forms are unchanged.
- *An entry edited after the spoken moment is not stopped, paused, resumed or undone* (`planWake`): its update would
  carry the spoken moment as its edit time, older than the stored `clientUpdatedAt`, and the server's last-write-wins
  would drop it although the person heard it was done. Only the client clock of the last edit is compared (never the
  server's `updatedAt`). The answer says nothing changed and to do it in the app.
- *The app is checked again right before the claim* (consent, role, the same baby): a change since the plan writes
  nothing, answers why and stops the session when the consent or the role calls for it.
- *Age bound*: a live utterance (or its "sim") more than 2 minutes after its spoken moment writes nothing
  (`liveSpokenMoment`, `LIVE_SPOKEN_MAX_AGE_MS`); the iOS queue keeps `spokenMoment` alone (it drains later by design).
- *Replays*: the page handles an utterance id once (the last 200), and `writeWake` never writes an id that exists, also
  a deleted one, so a replay cannot revive an undone entry through the create's put.
- *Tap and speak* had the same intonation hole, and a real iPhone test (iOS 27, pt-BR, on-device) showed its recogniser
  writes no "?" for questions. Since 2026-11-29 (docs/design/49b section 3c) it reads the same rule: a write worded as
  a statement is refused there (`may_be_question`; tap and speak has no spoken "sim"), the parser refuses it and
  `tapGate` passes the `statement` signal so the plan check refuses it too. `duplicate` is still never asked for at the
  tap. The rule's one change in this round (`feed` and `breastfeed` are no past forms) also reaches the wake mode:
  "Lotties, pause the feed" and "Lotties, breastfeed" are tier A again. The iOS queue (`needsConfirmation`) does not see
  the wording: the iOS core must apply `statementShaped` at speak time when it is built (T10). Fix round 1 of that
  change (49b section 3c) also reaches the wake mode: "acaba de dormir" was a stop of the running sleep at tier A and is
  now the sleep start it means, asked first; "acabou de" / "acaba de" + a verb reads as its finite past (asked first),
  every other "acabar" / "terminar" + "de" + a verb is refused (`report`); "bebezinha", "bebezinho", "neneca", the
  English copula-less forms ("diaper wet", "gone to sleep", "down for a nap") and the -s forms ("starts nursing") ask
  first; "soiled", "soaked", "mixed" right before "diaper" / "nappy" are tier A; and the wake mode never reads "madeira"
  as "mamadeira" (tap and speak only), so ["madeira de 120", "comprei madeira de 120"] writes nothing. Fix round 2:
  a pt-BR stop sentence with a verb ("acaba de pôr pra dormir", "acaba dormir") is refused (`bare_stop`) except
  "parar de mamar" / "parou de dormir"; English "diaper pee", "diaper both" ask first; and a later pt-BR alternative the
  parser v0 reads no command in but that holds a number or a dose verb refuses a command (`withoutNumberNoise`:
  ["mamadeira de 120", "madeira de 2 metros"] wrote the bottle at tier A).
- Left as they are (tester's list): a claim that hangs keeps the queue waiting (native's deadline then speaks the
  timeout sentence; nothing is written); the Lottie name case (owner); the Android foreground start error code.

**Owner's open choice (English "Lottie")**: the warning is in the explainer and the settings; the wake phrases stay data
(`wakeConfig.en.json`), so "hey Lotties only" or a person's choice can be added without code.

**Deviations from 3.6 / section 8, and what is left**:
- The Speak button is not "routed into the running pipeline": the contract has no call to open stage 2 from a tap.
  While a session holds the microphone, Speak is disabled with "say “lótis” and the command instead"
  (`voiceLab/useWakeMicHold.ts`). The guided test of `/lab/voice` is not gated (T5 owns it).
- An app language change stops the session; the person starts it again (no automatic restart).
- Listen-only plans nothing and writes nothing. Since T5 its branch also hands the utterance to the measurement
  (`onListenOnly`, before the `ignored` answer, in a try/catch): the guided wake test and the soak counters (section 6.8),
  which reach no writer either.
- Not run on a phone: every claim above is the web code with a fake plugin (`fakeWakePlatform.ts`) and a real local
  store; the native side is the JVM-tested contract of 3.7.

## 4. Safety against false activations (question C)

### 4.1 Layers

1. **Wake**: Vosk word confidence ≥ T1 (start 0.80, tuned by section 6); command speech must start within 1.5 s of the
   wake word, or within 5 s of the wake tone when the person paused (4.2); an adaptive rise of T1 (+0.1) while the energy gate has been open more than 80 % of the last minute (TV, crying).
2. **Command**: stage 2 must give a parse that is a command; the existing refusals stay (negation, question other than the
   two, other times, plans, two commands, unclear number, low confidence below 0.4 when reported). The parser accepts the
   wake prefix and "marque/anote/registre/peça ao lótis para marcar" only as fillers. A wake word followed by nothing
   valid writes nothing and says nothing (tone only if the person paused, 4.2).
3. **Tiers**: A writes at once with a spoken confirmation and Undo; B needs a spoken "sim" (4.3).
4. **Session**: opt-in per device, started by a tap; a session limit (default 12 h; choices 2, 4, 8, 12 h and "until I
   stop", Q2); stops at sign-out, consent loss, role change to one that cannot log, battery under 15 % when not charging.
5. **Visible state**: Android notification (listening, paused, why), iOS microphone indicator, a state line in the app;
   Pause 30 min and Stop from the notification and the app; a voice command "lótis, pare de ouvir" (writes nothing).
6. **After the fact**: every entry says "Added by Hands-free"; "desfazer" for the last own entry (60 min); the listen-only
   soak and the guided test measure false wakes (section 6).

### 4.2 Sounds and speech

- **Wake tone only when the person pauses** after "lótis" (no command speech within 1 s): "lótis, marque uma mamadeira"
  in one breath gets no tone, so a false wake from the TV is silent. Quiet volume; a "night" option plays tones only.
- **After a write**: the sentence (Intl numbers and the units setting; no baby name, no formula name, no person's name;
  "de fórmula"), then a short success tone. **Refusal**: a different tone and the reason ("Não anotei: diga a
  quantidade"). The spotter is muted while the phone speaks, and the app never says the wake word.

### 4.3 Which commands need a spoken "sim"

Owner decision 2026-12-01 (17.2 D6): by default every write asks "sim" (`always_ask`); the table below is what still asks
when the person turns that off.

| Tier A (writes at once) | Tier B ("... Confirma? Diga sim." then 4 s for "sim", "pode", "confirmo"; anything else or silence: "Não anotei") |
| --- | --- |
| Bottle with one clear amount (all n-best agree on it), diaper, sleep start and wake-up when no one else's entry changes, nursing start, stop and side switch of hands-free's own entries, pause and resume of own entries, simple activities without numbers (bath, tummy time, outdoor, nail trim, skin care, nasal suction, massage, pump start, crying start and stop), small spit-up, solid feed without food, bed time, night waking and back asleep, the two questions, session control | **Undo**; any **stop, pause or resume of an entry another origin made** (49b rule 2 entries); **temperature**; **symptom**; **belly pain**; **vomit**; **milestone**; **teething**; pump amounts; a bottle whose n-best list disagrees on the amount, above 300 ml or of 20 ml or less (fix round 1: a count or a dose heard as millilitres); any command after a wake in the adaptive (noisy) state |

### 4.4 TV, crying, other people

- **TV**: "lotes" is a real word on TV (news, real-estate ads); "peça ao lotes" is not. A TV false wake still needs a valid
  command right after it to write anything, and tier B needs "sim". The soak measures both.
- **Crying**: not speech; it lowers stage 2 accuracy and keeps the gate open (adaptive T1). A crying-noise veto (YAMNet
  on the cry pipeline, design 49 section 2) is web-only today; not in v1.
- **Other people, children**: anyone near the phone can say "lótis, dormiu"; there is no speaker check (Vosk's speaker
  vectors are too weak a lock, not proposed). The explainer says so; entries are marked; tier B protects others' entries
  and health records; a person can pause or stop it. A conversation about the app ("o lótis não marcou") is a negation
  or has no command: nothing.

## 5. Command coverage (question D)

Inventory from the code (2026-11-28): 19 built-in event types (`Lotties.Domain/EventTypes/BuiltInEventTypes.cs`), the
web write paths (`db/eventCommands.ts` create, edit, stop, pause, resume, finish, delete, bottle level; `presets/actions.ts`
`runPreset`; `now/quickLog.ts` `runTrayChoice`; `now/nursing.ts` start, switch side, stop; `now/sleepToggle.ts`;
`events/stopPlan.ts`; `timers/useTimerCommands.ts`; `now/crySpell.ts`), and the Alexa intents
(`Application/Assistants`, limits in `AssistantVocabulary.cs`: bottle 1-500 ml, pain 1-5, temperature 30-45 °C, bath
0-60 °C, pump 1-500 per side, minutes 1-720; choices only from field options, no "other" for milestone and symptom).

Rules for all rows: the selected baby; the time is the spoken moment; values only from the field's own options or a
number in the assistants' limits; **no free-text field is ever filled** (`food`, `mood`, `custom`, `notes`); a spoken
word that would need free text makes the command refused ("o nome do alimento não é salvo por voz"), except where the
kind alone is meaningful (below). Units: amounts and temperatures understood and said in the person's system, stored
metric (design 37). Roles: Owner, Parent, Caregiver write; Viewer and Doctor get no wake mode (Q15).

| Kind (type key, field) | pt-BR examples | en examples | Slots (required*) | Refused | Tier | Step |
| --- | --- | --- | --- | --- | --- | --- |
| Bottle (`feeding`, method bottle) | "lótis, marque uma mamadeira de 120 ml", "peça ao lótis uma mamadeira de 90 de fórmula" | "bottle of 120 ml", "four ounce bottle" | amount* 1-500 ml, content formula / breast milk; formula from settings, timed bottle by "Time bottle feedings" | no amount, out of range, two amounts, prepared vs drunk split | A (B on doubt) | 1 |
| Stop a timed bottle | "terminou a mamadeira, tomou 90", "tomou tudo" | "bottle done, drank 90" | drunk amount* ≤ prepared, or "tudo" | no amount | A own / B others | 2 |
| Nursing start (`feeding`, breast) | "peito esquerdo", "começou no peito direito" | "left side", "start nursing" | side, else the suggested side | one already running | A | 1 |
| Nursing stop | "parou de mamar" | "stop nursing" | | sides switched on another's entry (49b) | A own / B others | 1 |
| Switch side | "trocou de lado", "agora o direito" | "switch sides" | side | on an entry hands-free did not create (owner rule 3) | A | 2 |
| Pause / resume (other branch) | "pausa a mamada", "retoma o sono" | "pause the feed", "resume sleep" | target nursing, bottle, sleep | resume of others' entries (49b rule 2) | A own / B others | 1 |
| Solid feed (`feeding`, solid) | "comeu papinha", "refeição sólida" | "solid meal" | none (no `food`) | a named food | A | 2 |
| Fell asleep / woke up (`sleep`) | "dormiu", "acordou" | "fell asleep", "woke up" | nap or night inferred | running sleep; several | A (B to stop another's) | 1 |
| Bed time marker | "foi para a cama", "hora de dormir" | "bedtime" | | | A | 2 |
| Night waking / back asleep | "despertar noturno", "voltou a dormir" | "night waking", "back asleep" | | outside a running night | A | 2 |
| Diaper (`diaper.content`) | "fralda de xixi", "fralda de cocô", "xixi e cocô" | "wet diaper" | content* WET / DIRTY / MIXED | no kind | A | 1 |
| Bath (`bath`) | "banho", "banho com água a 37 graus" | "bath" | water temperature 0-60 °C | | A | 2 |
| Tummy time (`tummy_time`) | "começou bruços", "terminou bruços" | "start tummy time" | start / stop | durations ("10 minutos de bruços"): step 3 | A | 2 |
| Outdoor (`outdoor.kind`) | "passeio de carrinho", "banho de sol", "fomos ao parque" | "stroller walk" | kind sun / stroller_walk / park; start / stop | "other" with a place name | A | 2 |
| Belly massage (`belly_massage`) | "massagem na barriga para gases" | "belly massage for colic" | reason gas / constipation / colic | "helped" by voice (later) | A | 2 |
| Pumping (`breast_pump`) | "começou a ordenha", "terminou a ordenha, 60 do esquerdo e 40 do direito" | "start pumping" | start / stop; amounts per side 1-500 | two amounts without sides | A start, B with amounts | 2 (start/stop), 3 (amounts) |
| Nasal suction (`nasal_suction`) | "aspirei o nariz com soro" | "nasal suction with saline" | tool bulb / electric / mouth, saline | | A | 2 |
| Nail trim (`nail_trim.where`) | "cortei as unhas das mãos" | "trimmed her nails" | hands / feet / both | | A | 2 |
| Skin care (`skin_care.product`) | "passei pomada", "passei protetor solar" | "diaper cream" | moisturizer / diaper_cream / sunscreen | "other" | A | 2 |
| Spit-up (`spit_up`) | "golfada pequena" | "small spit-up" | kind spit_up, amount little / some / a lot | | A | 2 |
| Vomit (`spit_up.kind` vomit) | "vomitou bastante" | "she vomited" | amount | | **B** | 3 |
| Temperature (`temperature.value_c`) | "temperatura 37 vírgula 8 na axila" | "temperature 100.4" (US: °F) | value* 30-45 °C (one decimal), method | out of range; two numbers | **B** | 3 |
| Symptom (`symptom`) | "tosse leve", "nariz entupido" | "mild cough" | symptom* (6 options), severity | "other" | **B** | 3 |
| Belly pain (`belly_pain.intensity`) | "dor de barriga nível 3" | "tummy pain level 3" | intensity* 1-5 | | **B** | 3 |
| Teething (`teething`) | "nasceu um dente", "gengiva doendo" | "a tooth came through" | stage, tooth (8 options) | | **B** | 3 |
| Milestone (`milestone`) | "primeiro sorriso", "sentou sozinha" | "first steps" | milestone* (9 options) | "other" (free text) | **B** | 3 |
| Crying (`fussy`) | "registre choro", "parou de chorar, acalmou no colo" | "log crying" | start / stop, intensity, what helped | "chorando" alone (a statement: 49 phrase 24) | A | 3 |
| Questions (read) | "quando foi a última mamada", "quanto leite hoje" | "when was the last feed" | | others than the two (later, Q16) | none | 1 |
| Undo | "desfazer" | "undo" | | 49b rule 3 | **B** | 1 |
| Session control | "pare de ouvir", "pausa a escuta" | "stop listening" | | | none | 1 |
| **Medication** | "dei o remédio" | "gave the medicine" | only with one active medicine, fixed dose | everything else about medicines | **B** (always) | 18.7 |

Not by voice in this design: medicine names, amounts and doses (only section 18.7's two sentences); custom event types (their names are the family's free text, not in any
vocabulary, not testable by vectors: Q14); measurements (weight, height, head: online-only API, no outbox: Q13);
vaccine doses, appointments, notes, formulas, care providers (free text or setup); editing values or times of an entry
("começou há 10 minutos": the parser refuses times), deleting (only the guarded undo), sleep details.

Each step updates `docs/VOICE-COMMANDS.md` and `assistants/voiceCommands.ts` (en and pt-BR phrase, what it does, a sample
answer, marked unverified until run on a real phone), the vectors, `speechHints.ts`, the stage-2 Vosk command grammar
(generated from the lexicon, so it never drifts) and the CI vocabulary list (section 6.2). Words outside the Vosk
vocabulary (`mamando`, `golfou`, `coriza`...) get in-vocabulary synonyms in the grammar.

### 5.1 Step 1 as built (T1, 2026-11-29; fix round 1 the same day)

Pure modules, nothing reachable yet (no host, no UI: T4). Tap and speak (`voice/commandParser.ts`, its vectors, its
`understand` and runner) is unchanged; the owner decides separately whether it adopts the strict rules.

- **Strict parser** (`voice/strictParser.ts`, words in `voice/strictLexicon.ts`): the tap parser plus the refusals a
  command said without a tap needs, because a false write is worse than a miss. The wake mode always uses it; tap and
  speak can adopt it with one switch (replace `parseAlternatives` by `parseAlternativesStrict` in `understand`, plus the
  sentences of the new reasons, which are UI text and not written here). Every tap refusal stays and wins. Added:
  - `medication`: a longer medicine and dose list than tap's (kinds, forms, routes, units: "gotas", "comprimido",
    "puff", "bombinha", "xarope", "soro", "vitamina", "mg"; generic and Brazilian brand names: "novalgina",
    "alivium", "predsim", "addera", "colikids"...), or a dose verb with a temperature ("deu antitérmico com 38 graus").
    The list is never complete: a medicine it lacks is still refused by the closed vocabulary, with another reason;
  - `fragment`: a command never starts with "de", "da", "do", "em", "com"...: the rest of "lotes de fralda de cocô" or
    "lote com duas mamadeiras" on TV after "lotes" woke the phone;
  - `report`: another form of a request verb ("o lótis marcou...", "anotei", "pediu"), a past feed verb outside a
    bottle ("acordou e mamou");
  - `state`: a copula ("é" with its accent, "está", "tá", "ficou"...) or a gerund or participle ("dormindo",
    "acordada", "mamando"), except in the two questions (they only read);
  - `unknown_word` (the **closed vocabulary**): every word must be one the parser reads for a command; a sequence word
    only inside its sequence ("pegou" only in "pegou no sono", so "pegou no peito" is refused); names, places, objects,
    a spelling of "lótis" after the start;
  - `cut_number`: a number cut after its connector ("mamadeira de cento e" is never 100 ml);
  - `undo_alone`: "desfazer" with a subject ("ela desfaz isso");
  - `conflict`: a stop word with another command ("terminou a mamadeira de 120" is never a new bottle), "pare"/"para"
    with anything but a breastfeed stop ("pare de cocô"), two diaper nouns, "troquei" without a diaper;
  - `bare_stop`: **a stop must name what stops** ("parou de mamar", "o sono acabou", "acordou"): "acabou", "terminou",
    "parou", "pronto", "fim", "done", "stop" alone write nothing (TV: "o primeiro lote acabou");
  - `count`: a plural bottle word or a number right before "mamadeira" ("duas mamadeiras", "lote 3 mamadeira");
  - `bottle_word`: an amount without "mamadeira" or a milk word ("dei 5 ml" is a dose, never a bottle);
  - `side_alone`: a side needs a breast or feed word ("à direita", "esquerdo", "lado direito" alone start nothing).
  - Articles stay articles: "uma mamadeira de 120" is 120 ml; "uma" is one only right before a unit ("uma onça").
  - **n-best** (`decideAlternatives`): the best alternative decides and is never skipped for a later one; a medicine
    or a negation in any alternative refuses; any other alternative that is a different command (kind or slot), or a
    reason to do nothing, refuses (`alternatives_disagree`); only alternatives with no command words at all, and the
    bottle amount (then tier B), may differ. Later exceptions, wake mode only: the pooled reading (section 18.3) and, pt-BR, the
    two bottle rules of section 18.9 (broken pieces of the same bottle; the one common amount).
- **Wake parser** (`handsFree/wakeParser.ts`, words in `wakeLexicon.ts`): strips the wake form **only at the start**
  (an opener "ok"/"ei" only before a spelling; an ask form from wakeConfig.json `recognized.askForms` only before a
  spelling; the spellings `recognized.spellings`, parser data, never grammar words, to be tuned by the guided test;
  then a request verb, imperative or infinitive, "para"/"pra" only right before an infinitive, and "que"), reads the
  session controls ("pare de ouvir", "pare de escutar", "pausa a escuta"; en "stop listening", "pause listening"; only
  alone, never asked or negated), and hands the rest to the strict parser with the spellings out of its vocabulary.
- **Rules** (`handsFree/wakeRules.ts`): `understandWake`; `planWake` (planHandsFree, then nothing when a stop, pause or
  resume would reach an entry that started after the spoken moment, so never a zero-length stop, or when an undo
  would remove what hands-free wrote after it); `planOnSlice` (also `consent_required` without a current core
  consent); `wakeTier(plan, context, {noisy, amountsAgree})`:

  | Tier | When |
  | --- | --- |
  | `none` (answer at once) | the plan writes nothing: the two questions, every refusal ("Não anotei" is about writes) |
  | `B` `undo` | any delete (the guarded undo) |
  | `B` `others_entry` | a stop, pause or resume of an entry whose `via` is not `handsfree` or that another person created (also a night waking stopped with an own sleep) |
  | `B` `large_bottle` / `small_bottle` | a bottle above 300 ml / of 20 ml or less |
  | `B` `amounts_disagree` | a bottle when the n-best list names more than one amount |
  | `B` `noisy` | anything that writes after a wake in the adaptive state (`WakeUtterance.noisy`) |
  | `B` `may_be_question` | (fix round 1 of T4) a write worded as a statement that could be a question by intonation, without a request verb (`voice/statementShape.ts`; recognisers write no "?") |
  | `B` `duplicate` | (fix rounds 1 and 2 of T4) an entry of the same kind with no conflicting value, created for the baby by anyone within 2 minutes (`recentTwin`) |
  | `A` | every other write: a bottle of 21 to 300 ml with one clear amount, a diaper, sleep start, nursing start, a named stop, pause or resume of its own entry |

  `samePlan` is the check after a "sim". `parseConfirmation`: `yes` only when every alternative holds only the
  configured yes words exactly (no question mark, no digit, no other word; "sím", "pôde" are not them) and the best
  one's confidence is reported, a number, and at least 0.6 (the Android service's threshold); `no` when any
  alternative holds a no word (accent or not); else `none`, silence included. The clock: `spokenMoment(spokenAt,
  plannedAt)` (null when not a time, before 2020, or more than 5 minutes ahead) and `atSpokenMoment`.
- **Snapshot** (`handsFree/planningSlice.ts`): `version`, `account`, `baby` (id, role, userId), the feeding, sleep
  and diaper types, the running events (a timer of another kind keeps only its pause keys), the last feed, today's
  finished bottles, feeds and sleeps dated after now (another phone's clock: the slice must not diverge once the
  spoken moment passes them), the last finished breastfeed of 7 days, the **bed-time markers of the last 3 hours** (the
  sleep kind reads them: missing from the list above), the undo slot and its entry, the current formula (id and name:
  a bottle writes both; "formulas' ids" above was short), "Time bottle feedings", units, consent; no note and none of
  the family's words (`food`, `mood`, `custom`). Guard: every command of every vector file and every slot value gives
  the same plan, apart from those words, on the slice and on the full context in seven logs (day, evening, night,
  empty; Owner, Caregiver, Viewer), also 1 to 90 minutes later and after a JSON round trip.
- **Queue** (`handsFree/wakeQueue.ts`): `queueEntryOf` reads a native entry strictly (exactly the members of 3.3, a
  UUID read in lower case, `spokenAt` from 2020, `confirmedAt` within 60 s after it, an outcome code that exists, the
  command one of the parser's, never a question or any text); the stored `tier` is never trusted alone:
  `pendingEntries` never applies an undo without `confirmedAt`, and `needsConfirmation` recomputes the tier on the
  plan (another's entry, a large or small bottle), a stored B only adding strictness; `projectQueue(slice, entries)`
  plans each entry with `planOnSlice` at its spoken moment, skips one already written (drained, not yet
  acknowledged), one that writes nothing and one that lacks its "sim", and projects nothing without consent;
  `queuedUndoTarget(plan, entries, written)`: the queue id an undo removes instead of writing, never one whose event
  is already written (the runner undoes that one).
- **Command grammar** (`commandGrammar.ts`, committed `commandGrammar.json`, version 2): the contract T3 wrote on
  `feat/wake-android` (its section 3.6, `WakeCommandGrammar` in `platform/wakeWordTypes.ts`, `CommandGrammar` in
  `WakeData.kt`): `{version, model, language: 'pt-BR', phrases}`, lower-case NFC words, `[unk]` (here the last
  phrase), at most 20,000, no duplicate; `commandGrammarProblems` makes the native checks. "mamadeira de N" (with
  "ml", "mililitros") for every N from 1 to 500 in words, contents, ounces 1 to 16, the other step-1 commands, request
  verbs and session controls; version 2 drops the bare stops and the sides alone. Every phrase parses to a command, a
  session control or "say the amount"; a bigram walk of the grammar can still produce other chains ("pare de cocô"),
  which the strict parser refuses. `wake-model-check.py` checks every word of `commandGrammar.json` with `find_word`.
- **Vectors**: `wakeCommandVectors.json` (every prefix x every step-1 command, cases with tap's own result, n-best
  lists including the tester's) and `adversarialCorpus.json` (sentences that must never write, each also after every
  prefix and with every running state; `tapLogs: true` pins those tap and speak does turn into a write).
  `voice/strictParser.test.ts` pins the 22 tap vectors (of 152 commands) the strict rules refuse: states (7), a side
  alone (6), a bare stop (6), an amount without "mamadeira" (2), "terminou a mamadeira de 120" (1).

Not done here (T4, T7, T8): the host and runner entry point, the spoken sentences of the strict reasons and of session
control, `docs/VOICE-COMMANDS.md` and the catalog (the command is not reachable yet), `speechHints.ts`, steps 2 and 3.

## 6. Validation and improvement (question E)

### 6.1 Parser vectors and an adversarial corpus (CI)

- `handsFreeCommandVectors.json` gains: every wake prefix and recogniser spelling ("lótis", "lotes", "Lótus", "Lotties",
  "peça ao lótis para", "pede pro lótis") with every step-1 command; "marque uma mamadeira de 120" (the article "uma" is
  not the number 1); every command of section 5 with its slots, in both languages and unit systems.
- `handsFree/adversarialCorpus.json` (new, synthetic text): TV and conversation sentences, with and without a wake
  spelling, that must **never** plan a write: news and ads with "lotes"; talk about the app ("o lótis não marcou a
  fralda"); reports and plans ("ela mamou 120 ontem", "vai dormir"); questions; numbers in other contexts; names; every
  logging vector negated, moved in time, made a question. Run by the parser test and by `planHandsFree`.
- Host parity: the same vectors run through the bundled core in JavaScriptCore (a Swift package test on the macOS
  runner) so the iOS host cannot drift from the page.
- Slice guard (3.3): every vector, full context versus `planningSlice`, same plan.

### 6.2 Vocabulary check against the real model (CI)

A Linux job (`wake-model-check.yml`, by hand and when `wakeConfig.json`, the lexicon or the grammar generator change):
downloads the pinned model from Lotties' server, checks its SHA-256, loads it with the `vosk` Python package and calls
`find_word` (the C function `vosk_model_find_word`; the Python method name is UNVERIFIED) for every word of the wake list, the yes/no grammar, `[unk]` and the generated command grammar; fails on any
miss and prints it. Optional: decode synthetic pt-BR speech (an MIT or permissively licensed TTS in CI only) of the wake
forms and a few commands, as a smoke test, never as a measure of real accuracy. The model and the audio stay in the CI
runner.

**As built (T2, 2026-11-29).** The job downloads from Alpha Cephei, not from Lotties' server (the server serves the file
only from an image built with the pin, so the pin has to exist first; a CI run should not load the production server
either). Alpha Cephei publishes a size and an **MD5** per model (`model-list.json`), no SHA-256: the job checks both and
prints the SHA-256 it computed, which is the pin (first run: size and MD5 matched, SHA-256
`6e1ce909032e1afa7a88e68a3d628ecafff302bdf195befab308826c395e93b7`; every wake, `[unk]` and yes/no word found; "lótis",
"lotis", "lotties", "lottie" absent, "lote", "lotus", "loto" present). The model is in Vosk's older layout (`HCLr.fst`
and `Gr.fst` in the model folder, no `graph/`), which Vosk reads as a lookahead model (`ConfigureV1`). The Python method is `Model.vosk_model_find_word` (vosk 0.3.45, the
latest on PyPI, installed by hash). The command grammar does not exist yet (T1): T1/T8 add its words to the check. The
"500 most frequent words" distractor fallback of 2.3 has no source (the model has no word frequencies): with no `[unk]`
the hosts refuse to listen until a distractor list is curated. Licences read on their primary sources on 2026-11-28/29,
for the notices T3 adds when the engine ships: Vosk API Apache-2.0 (`COPYING`), `vosk-android` 0.3.75 Apache-2.0
(POM), the alphacep Kaldi fork Apache-2.0 (`COPYING`, which also covers its OpenFST-derived parts), OpenFST Apache-2.0
(openfst.org), JNA Apache-2.0 OR LGPL-2.1-or-later (`LICENSE`; its native part bundles libffi, MIT: correction by T3,
JNA 5.18.1 has no `NOTICE` file, the libffi licence is `native/libffi/LICENSE`), the model Apache 2.0 (models page).
Only the model is distributed today, so only the model is in the credits. T3 added the engine's credit (`voskEngine`,
section 3.7); it ships only in builds with `LOTTIES_WAKE_WORD=true`.

**Every language (2026-11-29).** The check now runs once per language of `handsFree/wakeLanguages.json` (pt-BR, then
English, each with its own wake config, pin and command grammar; a miss or a checksum problem in either fails the run);
the pt-BR checks and values are unchanged. English: section 16.1 to 16.3.

### 6.3 In-app guided wake test (no writes)

An extension of the 49a guided test (`/lab/voice`): conditions C1 quiet 0.5 m, C2 night voice 1-2 m, C3 TV or white noise,
C5 screen locked (Android and iPhone), C6 phone in a pocket or bag. Phrases: **hits** (the person says the wake form plus a
command: "lótis, fralda de xixi", "peça ao lótis uma mamadeira de 90", 20 per condition) and **misses** (things that must
not wake: "lotes de terreno", "lótus", "Lottie", "olha o pote", "loteria", 20 per condition). Per attempt: woke or not,
which grammar spelling fired and its confidence, stage-2 n-best texts and parse, latency wake-to-tone and end of speech to
answer. Summary per condition: wake hit rate, false wakes on misses, command accuracy after a wake, latency. Nothing is
written; the person exports on her tap (format `lotties-voice-lab` v2, as 49a, no audio).

### 6.4 Listen-only soak (false activations per hour)

A mode of the switch, "Listen only (test)": the whole pipeline runs, locked or not, the plan is computed on the real
data, but **nothing is written and nothing is spoken**. It counts per hour: energy-gate open time, wakes (time, spelling,
confidence), would-be commands (time, command kind and tier, the plan's outcome code; no text, no audio), battery level
and charging state at start and end, CPU time of the audio thread. Kept in a native file until the person ends the soak
(she may run it overnight with the TV on); shown in the app; exported on her tap; deleted when she leaves the mode.
"Would-be writes" while nobody spoke to the phone are the false-write rate.

### 6.5 Battery and CPU

Android: `BatteryManager` level and charging, `BATTERY_PROPERTY_CURRENT_NOW` where the phone reports it, the audio
thread's CPU time per minute (real-time factor); the owner may add `adb shell dumpsys batterystats` once. iOS:
`UIDevice.batteryLevel` (coarse steps), duration, thermal state. Reported per hour with the screen off, unplugged.

### 6.6 What the person can export, and audio clips

Export holds counts, times, command kinds, outcome codes, confidences, recogniser texts **of the guided test's fixed
phrases only**, phone model and OS, app version; never audio, never free speech, no account, member or baby field.
**Optional tuning clips (owner decision Q5, not in v1 by default)**: a separate opt-in, off by default, "keep the last 20
wake moments on this phone to improve recognition": 3-second clips around a wake, in the app's private storage, deleted
after 7 days, at opt-out and sign-out, never uploaded by the app, shared only through her own export with a warning that
clips may hold other people's or the baby's voice. It would be a new kind of stored data on the device (policy change)
and must never be committed (like `docs/samples/`).

### 6.7 Acceptance targets

| Measure | Experimental release (Android) | To leave "experimental" |
| --- | --- | --- |
| Wake hit rate (guided test) | ≥ 90 % C1, ≥ 80 % C2, C3, C5 | ≥ 95 % C1, ≥ 90 % C2, C3, C5 |
| False wakes (soak) | ≤ 1 per hour with TV, ≤ 0.3 per hour in conversation | ≤ 0.25 per hour (design 49: 1 per 4 hours of TV or crying) |
| False writes (soak, nobody addressing the phone) | **0** in 8 h TV + 8 h conversation | 0 in 40 h |
| Command accuracy after a wake | ≥ 90 % C1, ≥ 80 % C2/C3 (49a targets) | same, C5 included |
| Wrong actions | ≤ 2 %, none with a wrong amount in C1 | ≤ 1 % |
| Latency end of speech to answer | median ≤ 2 s, p90 ≤ 3.5 s | median ≤ 1.5 s |
| Battery, screen off, unplugged | measured and shown; flag above 4 % per hour | ≤ 3 % per hour Android, ≤ 4 % iOS |
| Continuity | 8 h locked without an unexplained stop; resumes after a call (Android) | same on iOS, or a visible paused state |

Tuning loop: thresholds, spellings and distractors live in `wakeConfig.json`; a change is made from exported guided-test
and soak results, re-checked by 6.2 and released with the next build.

### 6.8 As built (T5, 2026-11-29): guided wake test, listen-only soak, report

Behind `VITE_WAKE_WORD` (off, not in `.env.native`; `wakeWordSwitch.test.tsx` lists the new lazy reach from
`voiceLab/VoiceLabPage.tsx`), Android app only. Where: `/lab/voice` (section 9), a third mode **Wake word** ("Ativação")
next to Speak and the guided test, shown only in the Android app of a build with the flag; it explains what to do when
the service is absent or the mode is not turned on. Owner guide: `docs/ANDROID-WAKE-TEST.md` (Portuguese).

**Never writes.** The guided test starts its own session with `listenOnly: true` whatever the person chose in Settings
(`WakeController.start({listenOnly: true})`), and refuses to start while a session that logs runs ("stop it first").
Native refuses every claim of a listen-only session and says nothing; the host answers `ignored` from its listen-only
branch, which hands the utterance to the measurement first and returns (`onlyWriter.test.ts` pins the branch: no plan,
no claim, no write). The measurement (`wakeWord/wakeMeasure.ts`) is fed with statuses and, from that branch only,
utterances; it tracks only listen-only sessions, and its modules (`wakeMeasure`, `wakeGuided`, `wakeSoak`, `wakeReport`,
`wakeReportShare`) reach neither the runner nor the store nor the host (`wakeMeasure.test.ts` walks their imports).
"What it would have done" is the pure wake parser (`parseWakeAlternatives`, the person's units, no running timer):
codes and numbers (`command bottle 120 ml`, `not_understood question`), never planned on the log. So a bare "parou" is
read as if nothing ran, and the tier B checks that need the log (another origin's entry) are not shown; the bottle tier
can be derived from the amount, `amountsAgree` and `noisy`.

**Guided test** (`wakeGuided.ts`, a port of the iPhone prototype's `GuidedSession`, same prompt ids, kinds and words:
w1-w6 the wake word alone, c1-c10 wake plus command including c3 "mamadeira de 120 ml" / "bottle of 120 milliliters"
and c4 "4 onças" / "4 ounces", n1-n5 must not wake, s1 60 s of silence or TV). One prompt at a time; Next, Repeat (both
attempts kept), Skip, End; the first prompt shows once the session listens, a stop pauses the running step and a new
start shows the next prompt. Per step: expected, should wake, woke, the engine spelling, confidence, partial or final,
latency from the step's start (the end of the wake word, `lastWake.at`, minus the moment the prompt showed: the tester's
reaction included, as on iOS), extra wakes, stage 2's end (`final`: an utterance came; `timeout_empty`: stage 2 ran and
heard nothing; `no_speech`: no command started), its duration, engine, audio path, noisy, the parse, the keyguard at the
wake (native) and the page's visibility (`visible`/`hidden`). False wakes during must-not-wake steps and between steps
are listed. Recognised text (best alternative and the n-best list) only while the tester's switch "Put what the phone
understood in the report" is on, with the notice next to it; turning it off forgets every text the runs kept. The runs
live in the controller's memory until cleared, opt-out, sign-out, an account switch or the app closing.

**Wake detection** from native's `lastWake` (a new `at` is a new wake); an older service without it: a session leaving
`listening` for a wake phase, with the spelling filled in from the utterance. The service may publish the `command`
phase without a visible `wake_heard` (both effects run before the status is built), so nothing relies on seeing
`wake_heard`.

**Soak counters** (`wakeSoak.ts`): every listen-only session not started for, or running during, a guided test counts:
listening time (phases listening to confirming), paused time per reason, wakes per spelling (count, lowest and mean
confidence, partial), the would-be outcome per wake, rejected candidates (native), pause/stop/start-error/page-gap events
with reason codes, errors (failure stops, `killed`, start errors), per session start and end, CPU (first and last
`meters.cpuMs`) and battery (first and last). A minute timer adds up the listening time and saves; a session the page
left open (the app was closed or killed) is closed at its last update when the page comes back and named by native's
`lastStop` (`killed`, `reboot`); the same session seen again after the page was closed records a `page_gap` (its time
is not counted). Stored per account (`lotties.wake-word.soak`, the account key as owner, no speech, newest 300 wakes,
100 events, 30 sessions kept); cleared by Reset, opt-out (`forgetAll`), sign-out and an account switch
(`clearWakeSettings`); a clear bumps a generation so a later status or the dispose never writes the old counters back.

**Battery and CPU (6.5), honestly.** What is measured: the battery level (1 % steps) and charging state at each status
(native `BatteryManager`, the same read as the low-battery stop), the app process's CPU time (`Process.getElapsedCpuTime`:
the whole process, WebView included, not the audio thread alone), listening hours, hence points per listening hour over
the sessions that ran unplugged from start to end. Not measured: `BATTERY_PROPERTY_CURRENT_NOW`, the audio thread's CPU
or real-time factor, `dumpsys batterystats`, thermal state, energy per component, and any time the page was not running
(statuses are events; the timer runs only while the page does).

**Report** (`wakeReport.ts`): a readable summary, then the JSON, format `lotties-wake-guided` version 1, the iPhone
prototype's format (same top-level keys `format`, `version`, `meta`, `codes`, `runs`; the same step, false-wake and
summary fields; ISO times without milliseconds; sorted keys; absent values left out). Android adds `meta.platform`,
`android`, `units`, the command's n-best list, confidences, engine, audio path, noisy, paused and `parse`, and a top-level
`soak` object; an iPhone reader ignores them. It holds the app version and build, the phone model and Android version as
the WebView's user agent gives them (possibly reduced), the language, the state codes, the runs and the counters; never
audio, an account key, a session id, a member, a baby or the device name. The technical file is in English, as the
iPhone prototype's; every string on the screens around it is translated (`locales/*/wakeLab.json`). The screen shows
the preview first (with a warning when it holds recognised text); then **Share** (the app's own export path,
`platform/nativeShell.ts` `shareFile`: a `lotties-wake-report-YYYYMMDD-HHMMSS.txt` in the app's cache, then the share
sheet; no new dependency) or **Copy** (clipboard). The cache file is deleted when the preview closes and at the next
start of the wake host (`deleteWakeReportFiles`, only files with that prefix), not when the sheet returns (on Android it
returns once the other app opened, which may read the file later). Nothing is logged, stored (except the counters) or
sent by the app; no audio is recorded.

**Native additions (small, compiled and unit-tested by CI only):** `WakeHit.partial` (set by `AudioLoop.inspect`,
`WakeWire` `wake.partial`), `WakeMatcher.rejected` and `AudioLoop.rejectedCandidates` (final results only; a partial
repeats the same words), `WakeMachine.lastWake`, the service's `wakeLocked` and `meters()`, `WakeWire.status(...,
lastWake, meters)` with `WakeMoment` and `Meters`; tests in `WakeWireTest`, `VoskResultsTest`, `WakeMachineTest`.

**Only a device can verify:** that a wake with no command shows its spelling and confidence (the `lastWake` path); the
keyguard flag; that the CPU and battery numbers are plausible; that the page keeps receiving statuses for hours with the
screen off (else the soak's listening time is short and a `page_gap` or a `killed` shows); that the share sheet hands the
text file to e-mail, WhatsApp and Drive and that the clipboard works in the WebView; the model string of the user agent;
the acceptance targets of 6.7 themselves.

**The owner's test APK.** The Android compile check rebuilds the web bundle with `VITE_WAKE_WORD=true` right before the
flag-on Gradle build, so only the artifact `android-debug-apk-wake-word` carries both the service and the screens; the
default APK (checked: no wake storage key or report format in `assets/public`), `.env.native` and the store builds
(`mobile-release.yml` fails when `VITE_WAKE_WORD` is set or its bundle has them) keep it off. It is a debug build with the
same application id `app.lotties.app`, signed with the runner's debug key and `versionCode` 1: it replaces the Play
version only after that is uninstalled (local data, an unsynced outbox included, goes with it), and returning to Play
needs the same. It signs in to production with the repository variable `LOTTIES_OIDC_CLIENT_ID` and `.env.native`'s API
origin; no Firebase (no push). The model download needs the production web image built with `WAKE_MODEL=true` (on
2026-11-29 `/models/wake/*.zip` answered 404). Steps in Portuguese: docs/ANDROID-WAKE-TEST.md.

## 7. Privacy and consent (question F)

| Item | Change |
| --- | --- |
| Policy text (`legal/privacy.<lang>.ts`, both languages) | Wake mode: opt-in per phone, started on a tap, then the microphone stays on (screen locked included) until she stops it, pauses it or the session limit; on Android a permanent notification, on iPhone the microphone indicator; the sound is analysed **inside the Lotties app on the phone** to notice "lótis" and, after it, the command; with the system recogniser (Android 13+, iPhone in the foreground) the command's sound goes to the phone's own on-device recognition service as today; never recorded, stored or sent; the recognised text stays in memory and is dropped; on iPhone with the screen locked, the **understood command** (kind and values, never words) waits on the phone until Lotties opens; anyone near the phone is heard and can give a command; how to stop; the speech model is downloaded from Lotties' server when she turns it on (no personal data sent; like any request it reaches the web server, whose logging the audit already covers or must check); tuning clips only if Q5 is answered yes. New version and date |
| `legal/dataFlows.ts` | `ON_DEVICE_FLOWS` `handsFree` gains a listening mode (`trigger: 'tap' \| 'wakeWord'`, `background: true` for the wake mode), `modelFrom: ['phoneSystem', 'lottiesServer']`, `queuedCommands: 'deviceUntilApplied'` (iOS), `derivedText: 'memoryOnly'`; `dataFlows.test.ts` pins the sentences |
| Audit (design 33) | New section 23 (facts table as sections 21 and 22: service, manifest, Info.plist, queue, snapshot, model download, notification, clearing at sign-out) |
| Consent | **Recommended: minor policy version + optional consent `wake_word`**: a new `ConsentKind.WakeWord` (wire `wake_word`; `ConsentKinds.Optional`, `PUT /me/consents/optional/wake_word`; the kind is a string column, so probably no migration, UNVERIFIED), recorded when she turns the mode on and off, with its own text in the explainer, plus the per-device opt-in (two checkboxes, as the cry monitor: "Lotties listens all the time while this is on, screen locked included"; "I will tell the people at home"). Consequence: nobody re-accepts, no build becomes stale (design 38 section 11: only a material entry forces an app update), the text shows only to people who turn it on. **Alternative: material version**: every person re-accepts at next sign-in and every older build shows "update Lotties to continue" (design 38 sections 10 and 11), for a feature few will use. Precedent: `byo_database` (optional consent now, the policy wording folded into the next material version at general release, owner decision of 2026-11-08); the same can be done when wake mode leaves "experimental". No lawyer has reviewed this |
| Android manifest | `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, the service with `foregroundServiceType="microphone"`, `POST_NOTIFICATIONS` asked at opt-in (the current comment says it is never asked) |
| iOS Info.plist | `UIBackgroundModes` gains `audio`; the microphone purpose string (en, pt-BR) says it also listens for "lótis" while the mode is on, screen locked included; the speech string unchanged |
| Play Data safety | Audio processed only on the device is not collected (design 49 [S27]); with Vosk nothing leaves the app; the open question of 49 section 3.4 (the system recogniser as "another app") stays for stage 2 on the system service |
| Play foreground service declaration | Microphone type, use case Background Audio Access, description, impact if deferred, video (owner) [W27] |
| App Store privacy labels | No audio collected; unchanged otherwise; review notes as 3.2 |
| LGPD (points, not advice) | A child's voice and other people's voices (relatives, a nanny, visitors) reach the microphone continuously while the mode is on; processing is transient and on the phone (no storage, no transfer to Lotties); art. 14 (children's data, best interest) and art. 6 principles (necessity: the gate and the spotter analyse sound only for the wake word; transparency: notification, indicator, explainer); the household should be told (checkbox). The legal basis bullet of 33 section 21 ("no legal basis bullet added") is worth revisiting for continuous listening. Not legal approval |

## 8. Work plan (question G)

Owner approves the design and the questions of section 10 first. Workers: Sonnet for medium-hard tasks, Haiku for simple
ones (CLAUDE.md); one worktree per task; native code compiled only by CI (`android-compile-check`, `ios-compile-check`).

| Task | Content | Effort | Depends on | Ships in |
| --- | --- | --- | --- | --- |
| T1 Parser and rules for wake mode | Wake prefixes and spellings as fillers, "marque/anote/registre/peça ao ... para", articles vs numbers, session-control commands, tier classification, yes/no parse, `planningSlice` + slice guard, queue projection, step-1 vectors, adversarial corpus | M (2-3 d) | `feat/handsfree-pause` merged | Android v1 |
| T2 Model hosting and CI check | `vosk-model-small-pt-0.3` on Lotties' server (same origin, SHA-256 pinned), credits page (Vosk, Kaldi, OpenFST, JNA, the model: Apache-2.0 notices), `wakeConfig.json`, `wake-model-check.yml` (6.2) | S-M (1-2 d) | owner OK to host (Q10) | Android v1 |
| T3 Android service | `LottiesWakeService` (microphone FGS, `AudioRecord` 16 kHz, ring buffer, energy gate, Vosk spotter, model download and integrity, fail-closed word check), stage 2 (system recogniser with `EXTRA_AUDIO_SOURCE` pipe, else Vosk command grammar generated by T1's generator), yes/no, TTS and tones, notification and actions, call and silencing, last-state file; JVM tests for the pure parts; manifest | L (5-7 d) | T2; contract with T4 | Android v1 |
| T4 Web host | `HandsFreeWakeHost` in the shell, plugin contract (`wakeUtterance`, answers, confirm token), opt-in and explainer (two checkboxes), session limit, states, `onlyWriter` update, sign-out and account-switch cleanup, the Speak button routed into the running pipeline | M (2-3 d) | T1 | Android v1 |
| T5 Measurement | Guided wake test (6.3), listen-only soak (6.4), battery and CPU (6.5), export v2 | M (2-3 d) | T3, T4 | Android v1 |
| T6 First device check (owner) | On the owner's Android: does the system recogniser take our audio; does the page answer within 3 s after 1 h and 8 h locked; one soak night | owner, 2 evenings | T3-T5 in an internal-track build | decides stage 2 default |
| T7 Privacy, consent, docs | Policy version (minor), `dataFlows`, audit 23, `wake_word` consent kind (API, web, tests), purpose strings, `VOICE-COMMANDS.md` and catalog, CLAUDE.md hands-free lines (continuous mode, queue), Play declaration text draft, App Review notes draft | M (2 d) | T4 | Android v1 |
| T8 Commands step 2, then step 3 | Section 5 rows, vectors, catalog, grammar, vocabulary list; step 3 with tier B | M + M | T1 (T4 for tier B) | Android v1.1, v1.2 (iOS when it ships) |
| T9 iOS Vosk build | xcframework from source in CI (timebox 3 days; go/no-go) | L | T2 | iOS |
| T10 iOS service | Audio session and engine, background mode, Vosk stages, JavaScriptCore core host and parity test, snapshot and queue, drain on foreground, tones and speech-to-buffer, interruptions, states | L (5-7 d) | T9 go, T1, T4 | iOS |
| T11 iOS Live Activity (optional) | Lock-screen state, no buttons, no data (built 2026-12-09, section 18.10) | M | T10 | wake build |
| T12 True "lótis" model (optional) | livekit-wakeword training run, licence check, ONNX Runtime port on Android | M-L | false wakes above target after tuning; owner Q9 | v2 |
| T13 iOS lock screen widget "Comandos" | Speak (opens the app, one tap-and-speak command, the session paused meanwhile), Diaper, Asleep / Woke up with the existing intents; no name, no medicine (built 2026-12-09 for build 63.12, section 18.11) | M | T10, T11 | wake build |

**Ships first**: Android, step-1 commands, experimental, off by default, internal track (T1-T7). **Android only until iOS
is solved**: everything while T9 is open; iOS keeps tap and speak. **Only the owner can do**: the decisions of section 10,
the Play foreground service declaration and its video, Data safety answers, App Store privacy and review notes, device
testing (T6, the guided test and soak on both phones), releases to the internal track and TestFlight, any mail to Alpha
Cephei or a LiveKit Cloud account.

## 9. Screens and states (for the orchestrator; no visual design here)

Screens: Settings > Experimental > Hands-free: a new choice "Listen for 'lótis'" (with "Listen only (test)"), the explainer
and its two checkboxes, the model download (size, Wi-Fi hint, progress, failure), notification permission (Android),
battery guide (Android), session limit, night tones; the running state wherever the app is (start, pause, stop); the
guided wake test and the soak results in `/lab/voice`; "Said while the phone was locked" (iOS); the voice commands page.

States: off; downloading model; model problem (word missing, integrity); permission refused (microphone, notifications);
starting; listening; heard the wake word; listening for the command; answering; asking "sim"; paused (by her, during a
call, microphone taken by another app, interrupted on iPhone); stopped (limit reached, reboot, swiped away, killed, low
battery, signed out, consent required, role cannot log); listen-only running.

## 10. Open questions for the owner (with a recommendation)

**Answered 2026-11-28:** the owner accepted every recommendation below (Q1 to Q18).

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Engine spellings for "lótis": `lotes`, `lótus`, the `peça ao lotes` forms? | All of them as data, then drop by measurement (2.3) |
| Q2 | Session limit default | 12 h, choices 2, 4, 8, 12 h and "until I stop" |
| Q3 | The tier B list (4.3) | As proposed |
| Q4 | Wake tone and spoken answers at night | Tone only when she pauses after "lótis"; spoken answer after each command; a "night: tones only" option |
| Q5 | Optional tuning clips on the device | Not in v1; if yes, the separate opt-in of 6.6 and a policy change |
| Q6 | Consent: minor + optional `wake_word`, or material | Minor + optional consent + per-device checkboxes (section 7) |
| Q7 | iOS locked screen | Build after Android, behind its own switch; submit with review notes; screen-on fallback if rejected or if measurements fail |
| Q8 | Vosk for iOS: build it ourselves or ask Alpha Cephei | Build it ourselves (Apache-2.0 sources, known provenance); ask only if T9 fails |
| Q9 | A LiveKit Cloud account to train a real "lótis" model later | Only if Vosk misses the false-wake target after tuning |
| Q10 | Host the 31 MB model on Lotties' server | Yes (same origin, pinned hash); not in the app download |
| Q11 | Stage 2 on Android: system recogniser with our audio (better accuracy, the Play "another app" question stays) or Vosk only ("the sound never leaves the Lotties app") | Measure both in T6; default to the system recogniser if it accepts our audio and passes, Vosk otherwise |
| Q12 | Swiping Lotties away | Stops listening |
| Q13 | Measurements (weight, height) by voice | Not in this design (online-only API, numbers) |
| Q14 | Custom event types by voice | Not in this design |
| Q15 | Viewer: wake mode for the two questions? | No (continuous listening for two questions is not proportionate) |
| Q16 | More questions (last diaper, sleeping since when) | After step 3, cheap |
| Q17 | English | pt-BR only first; English needs its own wake form (`lottie` is in the English model). **Overridden 2026-11-29**: English ships too, wake word "Lotties" (section 16) |
| Q18 | Twins | The selected baby only, never a name spoken |

## 11. Risks

- **False wakes and false writes** from TV and talk ("lotes"); mitigated by the two-step flow, tiers, the soak, data-only
  tuning, and the v2 trained model.
- **iOS** (3.2): no public Vosk build, App Review 2.5.4, interruptions not resumable in the background, speech pausing at
  lock, white-noise apps with non-mixable sessions interrupting the listening.
- **Android**: OEM battery killers; the system recogniser may not accept our audio (then Vosk accuracy decides); the
  hidden WebView's responsiveness after hours locked; Android 17 audio hardening when the target moves to 37.
- **Accuracy of Vosk small pt** for commands while locked on iOS (free-form WER 32.6 %); numbers are the likely wrong
  values: tier B on doubt, spoken confirmation, Undo.
- **Battery** unknown; a TV evening is the worst case.
- **Privacy perception** of an always-on microphone; the explainer, the indicator and the consent text carry it.
- **Native code written without an IDE**: every try is a CI run (macOS ten times Linux).
- **Model hosting**: a lost or changed file breaks setup; the hash pin fails closed.

## 12. Decisions taken here (not specified by the owner)

- Stage 1 Vosk on both platforms; the engine listens for in-vocabulary stand-ins of "lótis"; fail closed on a missing word.
- The command is decided by the page on Android and by JavaScriptCore with a native queue of parsed commands on iOS; no
  transcript is ever stored; the page's runner stays the only writer.
- Queued and live writes carry the spoken moment as their clock.
- Tier B list, the 1.5 s wake-to-command window, the silent wake when the command follows at once, the adaptive
  threshold, 12 h default limit, stop on swipe-away and after reboot.
- Step 1 = today's commands + wake forms; steps 2 and 3 as section 5; medicines never; free-text fields never.
- The model is downloaded on opt-in from Lotties' server, not bundled.

## 13. Unverified

Everything on a device. In particular: that pt-0.3 runs grammar mode (lookahead) and holds `[unk]` and every listed word
(checked only in a third party's extracted list); how its lexicon pronounces "lotes"; Vosk CPU and battery on phones; an
iOS Vosk build; whether Google's on-device recogniser accepts `EXTRA_AUDIO_SOURCE` and segmented sessions; the hidden
WebView's JavaScript after hours locked; Apple's recogniser and `SpeechTranscriber` in the background and pt-BR support of
the latter; `AVSpeechSynthesizer` buffer rendering while locked; resuming after interruptions; App Review's answer;
OEM killers; per-ABI sizes; that a consent kind needs no migration; Play's reading of the system recogniser as another
app; livekit-wakeword's model licence and Portuguese quality. English: section 16.10 (pronunciations of the stand-ins,
every rate, accents).

## 14. Sources (read 2026-11-28 unless marked)

- [W1] Vosk models: https://alphacephei.com/vosk/models
- [W2] Vosk install (iOS "Available on request", Android Gradle): https://alphacephei.com/vosk/install
- [W3] Vosk C API header (`find_word`, grammar, endpointer, alternatives): https://github.com/alphacep/vosk-api/blob/master/src/vosk_api.h
- [W4] Vosk recognizer (OOV words skipped, grammar as a bigram LM, conf, n-best): https://github.com/alphacep/vosk-api/blob/master/src/recognizer.cc
- [W5] Vosk model loading (word symbols, `FindWord`): https://github.com/alphacep/vosk-api/blob/master/src/model.cc
- [W6] Maven Central `vosk-android` (versions, 0.3.75 files, POM): https://repo1.maven.org/maven2/com/alphacephei/vosk-android/
- [W7] vosk-api commits: https://github.com/alphacep/vosk-api/commits/master
- [W8] vosk-api `ios/` README and `travis/` listing: https://github.com/alphacep/vosk-api/tree/master/ios, https://github.com/alphacep/vosk-api/tree/master/travis
- [W9] Extracted vocabularies `_vocab/vosk-model-small-pt-0.3.txt` and `vosk-model-small-en-us-0.15.txt`, and the extraction script (commit 87f72f6): https://huggingface.co/rhasspy/vosk-models ; vosk-api issue 1361 (search result summary only): https://github.com/alphacep/vosk-api/issues/1361
- [W10] Vosk adaptation: https://alphacephei.com/vosk/adaptation
- [W11] react-native-vosk `ios/` (committed xcframework, no provenance): https://github.com/riderodd/react-native-vosk/tree/main/ios
- [W12] sherpa-onnx KWS models: https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html
- [W13] livekit-wakeword: https://github.com/livekit/livekit-wakeword
- [W14] openWakeWord: https://github.com/dscripka/openWakeWord
- [W15] WWDC19 "Advances in Speech Recognition" (transcript): https://developer.apple.com/videos/play/wwdc2019/256/
- [W16] `SpeechTranscriber`, `SpeechAnalyzer`: https://developer.apple.com/documentation/speech/speechtranscriber, https://developer.apple.com/documentation/speech/speechanalyzer
- [W17] Background speech recognition failures (search result summaries, threads not opened): https://developer.apple.com/forums/thread/78067, https://developer.apple.com/forums/thread/53784, https://developer.apple.com/forums/thread/684059
- [W18] "Background Audio Recording" (DTS reply, App Review rejection report): https://developer.apple.com/forums/thread/776949
- [W19] Reactivation after a call fails in the background: https://developer.apple.com/forums/thread/813278
- [W20] Wake-word feasibility question, no answer: https://developer.apple.com/forums/thread/826681
- [W21] `AVSpeechSynthesizer` pauses when the device locks: https://developer.apple.com/forums/thread/849627
- [W22] `AudioRecordingIntent`: https://developer.apple.com/documentation/appintents/audiorecordingintent ; forum: https://developer.apple.com/forums/thread/815725
- [W23] App Store Review Guidelines (2.5.4, 2.5.14, 5.1.1(iv)): https://developer.apple.com/app-store/review/guidelines/
- [W24] Info.plist key reference (archived, `UIBackgroundModes` audio): https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/iPhoneOSKeys.html ; Configuring your app for media playback: https://developer.apple.com/documentation/avfoundation/configuring-your-app-for-media-playback
- [W25] Android foreground service types: https://developer.android.com/develop/background-work/services/fgs/service-types
- [W26] Android restrictions on starting foreground services from the background: https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start
- [W27] Play Console foreground service declaration: https://support.google.com/googleplay/android-developer/answer/13392821
- [W28] Android sharing audio input: https://developer.android.com/media/platform/sharing-audio-input
- [W29] Android 17 background audio hardening: https://developer.android.com/about/versions/17/changes/bg-audio
- [W30] `RecognizerIntent` (`EXTRA_AUDIO_SOURCE`, `EXTRA_SEGMENTED_SESSION`), `SpeechRecognizer`: https://developer.android.com/reference/android/speech/RecognizerIntent, https://developer.android.com/reference/android/speech/SpeechRecognizer
- [W31] Capacitor Android `Bridge` lifecycle: https://github.com/ionic-team/capacitor/blob/main/android/capacitor/src/main/java/com/getcapacitor/Bridge.java
- [W32] Capacitor Background Runner: https://capacitorjs.com/docs/apis/background-runner
- [W33] WKWebView JavaScript and microphone in the background (search result summaries, pages not opened): https://bugs.webkit.org/show_bug.cgi?id=233419, https://developer.apple.com/forums/thread/111247, https://issues.apache.org/jira/browse/CB-10657
- [W34] Third-party notes on `SpeechAnalyzer` with a live microphone: https://dev.to/simple_memo/ios-26s-speechanalyzer-on-a-live-mic-the-5-things-the-docs-dont-tell-you-2ng5
- Design 49 sources [S1]-[S34] (Android and iOS recognisers, Play Data safety, App Review, Vosk, whisper.cpp, Picovoice) as listed there.
- [W35] Vosk model list (machine-readable, read 2026-11-29: `vosk-model-small-en-us-0.15`, `lang` en-us, size 41205931, md5 09ab50ccd62b674cbaa231b825f9c1cb, type small, not obsolete): https://alphacephei.com/vosk/models/model-list.json
- [W36] The run of the `Wake model check` workflow on branch `feat/wake-en` that printed the English SHA-256 and the vocabulary facts of section 16.3 (run 46279324814, 2026-11-29): https://github.com/lotties-app/lotties.app/actions/runs/46279324814
- [W37] The run on pull request #138 that passed with the pin and the final English data (run 46282984206, 2026-11-29): https://github.com/lotties-app/lotties.app/actions/runs/46282984206

## 15. iPhone prototype (spike, 2026-11-29)

A small diagnostic build for the owner's iPhone (iOS 27), made before T10 to answer three questions on a real device:
(1) does Vosk build for iOS and hear the wake word and short commands; (2) does it keep listening with the screen
locked; (3) what happens after a call, Siri, an alarm or another app taking the audio. It is T9 (the from-source build)
plus the smallest native host that can measure (2) and (3). Owner checklist (pt-BR): docs/IPHONE-WAKE-TEST.md. Sources
of this section are [I1]-[I13] at its end.

### 15.1 What it can and cannot prove

| It shows | It does not show |
| --- | --- |
| The Vosk library built from source links into the app, loads `vosk-model-small-pt-0.3` and `vosk-model-small-en-us-0.15`, and finds every wake grammar word with `vosk_model_find_word` (else "model problem", no listening) | Accuracy figures: the guided test (15.3) scores fixed prompts, but with one phone, one voice and one attempt per prompt; its numbers are indicative, not the protocol of 6.3/6.7 (T5), and there is no scored soak |
| Wakes: time, which configured spelling fired, its lowest word confidence, final or partial | False writes: nothing is parsed or planned (no JavaScriptCore core, no queue: T10) |
| What stage 2 heard after a wake (command grammar, else free-form), on the screen only | Spoken answers while locked: only a 150 ms tone through our own engine |
| Listening with the screen locked: a heartbeat (`alive`) every 5 minutes with the audio seconds received, `screen_locked`, `app_background`, wakes while locked, whether the tone plays | App Review's answer to background recording for voice commands (2.5.4, section 3.2) |
| Interruptions: begin (reason, was-suspended), end (should-resume), every resume attempt (`setActive` + engine start) with its OSStatus (`'!int'`...) and the app state (background or not), route and media-services changes, any other session notification by its system name (the iOS 27 life-cycle ones included) | The iOS 27 life-cycle notifications handled as in T10: the prototype is built with the iOS 26.5 SDK of the release (Xcode 26.5) and only logs them |
| A session that ended without Stop (killed, restarted), at the next launch; battery at start and now (5 % steps), charging, thermal state | Battery cost of the real design: no energy gate, so this is an upper bound |

### 15.2 Vosk for iOS from source (T9)

**No official iOS build exists.** The install page still says "Available on request" (read again 2026-11-29) [I1] and
`ios/README` of vosk-api still asks to mail Alpha Cephei; no other trustworthy publisher was found, and third-party
binaries are not used. Alpha Cephei's own iOS demo project links a static `libvosk.a` with `Accelerate.framework` and
`libc++` [I2], which is what this build produces.

**Recipe** (`code/mobile/ios/WakeSpike/vosk/build-vosk-ios.sh`, pins in `sources.env`): each source fetched by commit and
checked against its commit and tree id; vosk-api `4ab98215` (2026-10-15, includes "emit locale-independent JSON floats",
which matters on a pt-BR iPhone), the alphacep Kaldi fork branch `vosk` `bc5baf14` (the branch the Linux builds use),
the alphacep OpenFST fork `18e94e63` (OpenFst 1.8.0). OpenFST with autotools for `arm-apple-darwin` (static, ngram and
lookahead FSTs, as Vosk's Android script); Kaldi with a hand-written static `kaldi.mk` (Kaldi's `configure` has only a
macOS profile, with `-msse`) and `-DHAVE_CLAPACK` so `matrix/kaldi-blas.h` takes Accelerate's CLAPACK on `__APPLE__`;
only the 19 libraries Vosk links (`make -C src/<dir> kaldi-<dir>.a`); Vosk's six sources; one `libtool -static`
archive; a link check (a small iPhone program calling every function the prototype uses must link with only `libc++`
and Accelerate); `xcodebuild -create-xcframework` (ios-arm64 only: the prototype is for a device, no simulator slice).
iOS 15.0 minimum (CapApp-SPM's floor). Built on the `macos-26` runner with Xcode 26.5, cached by the pins, uploaded as
the artifact `vosk-ios` (14 days), never committed.

**Result (2026-11-29): it builds.** First run, no fix needed: OpenFST 1 min 20 s, the 19 Kaldi libraries 6 min,
Vosk 50 s, the whole job 9 min 20 s on `macos-26` (3 cores; run 46283770411); later runs take the cache (21 s).
`libvosk.a` 45,839,024 bytes (SHA-256 `52ece7175ebdc0ca79dc7c043563e025a0a38c6903468eeeb60a753aacdf6d16`, iOS SDK
26.5), the XCFramework 44 MB, the artifact 11.8 MB compressed; the link check passed with only `libc++` and Accelerate.
The prototype variant then compiled unsigned for a device (run 46284759643): `check-app.sh prototype` found all six
signals and the app is 143 MB, of which the two models are about 124 MB (pt-BR 53 MB, en 71 MB). What it does on an
iPhone is the owner's test (docs/IPHONE-WAKE-TEST.md): nothing here has run on a device. Go/no-go of T9: **go** for
the build; the device answers decide T10's shape (section 3.2 fallback if locked listening fails).

### 15.3 The prototype

- **Code:** `code/mobile/ios/WakeSpike/`, a Swift package `LottiesWakeSpike` (no Capacitor, no network code, no import
  of the web app or of the hands-free runner: it cannot write anything) with `WakeEngine` (the two Vosk stages on one
  serial queue), `WakeSpikeController` (session, interruptions, heartbeat), `WakeLog`, `WakeReport`, `WakeSpikeScreen`
  (plain system list), a `CVosk` target carrying `vosk_api.h` and the `libvosk` binary target.
- **Entry:** a Home Screen quick action "Wake word test" (touch and hold the icon), declared only in the prototype's
  Info.plist; `SceneDelegate` calls the package inside `#if canImport(LottiesWakeSpike)`. Closing the screen stops
  listening (the web app's tap-and-speak uses the same audio session).
- **Audio:** `AVAudioSession` `.playAndRecord`, mode default, `.mixWithOthers` + `.defaultToSpeaker`, optional
  `setPrefersNoInterruptionsFromSystemAlerts` [I3], activated on the Start tap in the foreground; `AVAudioEngine` input
  tap, `AVAudioConverter` to 16 kHz mono 16-bit, the engine queue. `UIBackgroundModes` gains `audio` in this build only.
- **Stage 1:** the wake grammar of `wakeConfig.json` (pt-BR) or the English copy (below) with `[unk]` and distractors,
  word confidences on; a wake is a final result, or two agreeing partials, whose every word is at least `confidenceMin`
  sure: the rule of the Android engine (`VoskResults.kt`).
- **Stage 2:** the audio from the wake word's end (a 10 s ring buffer, memory only, replayed) plus live audio, into the
  command grammar (`commandGrammar.json`; English: the copy below), or the free-form recogniser when a grammar word is
  missing from the model (logged as `command_words_missing`); the first non-empty final result or 8 s.
- **English:** branch `feat/wake-en` (PR #138, not merged; head ed147e2) holds the final `wakeConfig.en.json` (wake
  phrases `lottie`, `lot ease`, `hey lottie`, `ask lottie`; `[unk]` and 17 distractors; "lottie's" is not in the
  model's vocabulary, so it is no wake phrase), `commandGrammar.en.json` (1,721 phrases, starting with the four wake
  phrases) and the model pin; the prototype keeps byte copies in `WakeSpike/data/` and prefers the repository's files
  once they exist. The SHA-256 of `vosk-model-small-en-us-0.15` is
  `30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498` (computed on the CI runner after the size,
  41,205,931 bytes, and Alpha Cephei's published MD5 matched, as T2 did for pt-BR). **Build 62.1 (run 46287244120, main
  365d2a98) carried the earlier copy** (`lottie's`, `hey lottie's`, `ask lottie's`): by the code its English start
  must stop at "model problem" with "Not in the model: lottie's" and never listen; build 62.2 carries the final copy.
  `WakeMatcher` matches a phrase of several words only as consecutive words each at least `confidenceMin` sure, and
  the vocabulary check splits phrases into words (`lot ease` needs `lot` and `ease`); both are tested on the bundled
  data (`LottiesWakeSpikeCore` tests, workflow job `core`).
- **Guided test (2026-11-29, owner request):** on the screen, per language, fixed prompts one at a time
  (`GuidedScript`: the wake word alone six times, ten commands with the wake word (diapers, a bottle of 120 ml and of
  4 ounces, sleep, waking up, breastfeeding start and stop, two questions), five phrases that must not wake ("lotes de
  terreno", "loteria", "olha o pote", "a flor de lótus", "comprei um lote"; "lots of fun", "that's a lot easier", "a
  lottery ticket", "the lot is full", "a latte, please") and one minute of silence or TV that moves on by itself), with
  Next, Repeat and Skip, a note per step and for the whole test. Per step: the prompt, should wake or not, woke or not,
  the configured spelling, confidence, final or partial, latency from the step's start (the tester's reaction
  included), stage 2's reason and duration (and its text only with the switch below), the command mode, the
  listening state, locked or not (`isProtectedDataAvailable`: known only with a passcode) and the app state. Wakes
  during must-not-wake steps or between steps are listed as false wakes with their time. The scoring is pure
  (`LottiesWakeSpikeCore/GuidedTest.swift`, tested); the log gets `guided_start`, `guided_step` (prompt id, attempt,
  outcome) and `guided_end`, never text. "lótus" is a pt-BR wake spelling, so "a flor de lótus" is expected to wake: the
  prompt measures how often (as section 6.3 planned).
- **Report export:** "Preview and share the report" shows the whole report on screen, then Share writes it to a file
  in the app's temporary folder (complete file protection), opens the iOS share sheet and deletes the file when the
  sheet closes (also when the screen closes and at the next launch); "Copy report" stays. The report: summary per
  guided test (hits, misses, false wakes, skipped, median latency), every step, the false wakes, the state and
  problem codes (stage 2 mode, wake and command words missing from the model, the last problem logged), the build
  lines (commit, Vosk pins, model SHA-256 and the wake config source per language), the app version and build number,
  the phone model and iOS version (no device name), the counts and the whole times-and-codes log, then the guided
  tests again as JSON (`lotties-wake-guided` version 1).
- **Models:** downloaded by the CI (`fetch_models.py`: size, published MD5, pinned SHA-256, unpacked with a path check)
  and bundled into the prototype only (about 70 MB unpacked). Not the opt-in download of section 2.5 (prototype only).
- **What is kept:** audio never; recognised text in memory only: the text of the last 50 commands on the screen, and,
  only while the tester has turned on "Include recognised text in the report", the text stage 2 recognised during
  guided test steps (and after false wakes during a guided test), plus, for those steps, each stage 2 segment's raw
  text (`[unk]` kept), per-word times and confidences and the partial text changes (at most 40 per command); without
  the switch a guided test keeps only numbers about stage 2 (segment offsets, replay or live, end reason, `[unk]` and
  other token counts, the wake's clocks, the endpointer mode `current` or `patient` of that test). Turning the switch
  off forgets all the text the guided tests kept; closing the screen forgets the lists, the guided tests and their text and turns the switch off (before
  this change the screen's list stayed in memory after the screen closed, until the next successful start: fixed). On
  disk only `Application Support/LottiesWakeSpike/log.jsonl`: time, code,
  language, a spelling from the configured wake list (checked against it before writing), a confidence, a yes/no, a
  system code, battery, app state; `completeUntilFirstUserAuthentication` (writable while locked), excluded from
  backup, at most 5,000 entries, "Clear the event log" deletes it.
- **Codes:** `app_launch`, `previous_session_unexpected_end`, `session_start`/`session_stop`, `wake`, `command_end`
  (reason, milliseconds, whether anything was recognised), `interruption_began`/`interruption_ended`, `resume` (trigger,
  OSStatus), `route_change`, `media_services_lost`/`media_services_reset`, `engine_config_change`, `session_note` (any
  other session notification), `app_background`/`app_foreground`, `screen_locked`/`screen_unlocked`, `memory_warning`,
  `app_terminating`, `thermal_state`, `alive`, `mic_denied`, `model_words_missing`, `command_words_missing`,
  `model_load_failed`, `audio_start_failed`, `bundle_missing`, `guided_start`, `guided_step`, `guided_end`.
- **The privacy promise, as changed by the guided test:** before, the report never held what was said; now it holds
  the text stage 2 recognised **only for guided test steps and false wakes during a guided test, only when the tester
  turned the switch on** (off by default, next to the Start button with a notice that anyone speaking nearby during a
  step may be transcribed and that the file should be read before sharing). The text is never written to the event
  log or any file except the report file the tester shares (deleted when the share sheet closes), and nothing is sent
  by the app: the report leaves the phone only through the tester's own share or copy. The free listening mode is as
  before (its report has no text). Still no audio, no account, member, baby data or device name; the prototype still
  writes no baby data and calls no server. The tester's notes are free text she types (the screen asks for no names).
- **Privacy policy:** CLAUDE.md's policy rule covers the app the policy describes; the prototype is a build-switch
  variant that no normal build can contain (15.4), for the owner's internal TestFlight only, and nothing leaves the
  phone unless the tester shares it. So the policy, `legal/dataFlows.ts`, the audit and the policy version are not
  changed here. The closest flow the policy already describes is the phone apps' voice test (policy 18,
  `derivedText: 'memoryUntilExported'`). If a guided test with recognised text ships in a normal build (6.3, T5), it
  needs its own `ON_DEVICE_FLOWS` entry and a policy update then.

### 15.4 Isolation

- **The switch is the workflow, off by default.** Only `.github/workflows/ios-wake-spike.yml` runs
  `scripts/prepare_variant.py`, which, on the runner, after `cap sync` (which rewrites that file anyway), adds the
  package to `CapApp-SPM/Package.swift` and edits `Info.plist`: `audio` background mode, the quick action, the name
  "Lotties Wake", a `LottiesWakeSpikeBuild` marker, the prototype's microphone text (also in `InfoPlist.strings`). No
  setting, variable or file in git turns it on, so no normal build can contain it by accident.
- **In git** the normal project differs only by the two `#if canImport(LottiesWakeSpike)` blocks of `SceneDelegate.swift`,
  compiled out when the module is absent. The web app and the Android app have no change; nothing is in the web bundle.
- **Guard** `scripts/check-app.sh <App.app> default` fails on any of: the audio background mode, the marker, the quick
  action, a `LottiesWakeSpike` bundle, a model file (`final.mdl`, `*.fst`, `*vosk*`) outside `public/`, Vosk, Kaldi or
  prototype strings in any binary. It runs in `ios-compile-check.yml` (every pull request that touches the iOS project)
  and in `mobile-release.yml` right after the archive, before any export or upload (read-only; the only change to that
  workflow; a normal build passes it). The prototype workflow runs `check-app.sh ... prototype`, which fails unless all of
  them are present, so the guard is shown to see the prototype.

### 15.5 iOS 27 and the current SDK (read 2026-11-29)

| Topic | Finding | Status |
| --- | --- | --- |
| Interruptions | iOS 27 adds life-cycle notifications on `AVAudioSession`: `didBecomeActiveNotification`, `didBecomeInactiveNotification` (a `DeactivationContext`: source app or system, the interruption's reason) and `resumptionRecommendationNotification` (`ResumptionContext`: `.shouldResume` / `.shouldNotResume`), posted on the main queue; they "don't get out of sync when the system can't deliver an end event", and the recommendation also comes "in some cases when activation was rejected"; async `activate()`; the legacy `interruptionNotification` is deprecated in later releases [I3] | Official. T10 must build with the iOS 27 SDK and use them (legacy path for iOS 16-26) |
| | A developer (October 2026, iOS 27.0.1) reports `AVAudioRecorder` losing the audio before a Siri interruption with the new notifications; no answer [I4] | Developer report |
| Background recording | No Apple statement found that iOS 27 changes recording in the background with the `audio` mode; DTS's 2025 answer (section 3.2) is still the reference. A developer reports iOS 26 killing a recording app about 50 s after locking despite the audio mode; no answer [I5] | UNVERIFIED (search result summary); the prototype's heartbeat shows it |
| Background modes at upload | App Store Connect checks `UIBackgroundModes` values on upload (an iOS 27 value was rejected until DTS fixed the allowlist, August 2026) [I6] | Developer report with DTS replies; `audio` is long-standing |
| Speech | iOS 27 adds `CaptureInputSequenceProvider` (feeds `SpeechAnalyzer` from an `AVCaptureSession`); Apple's sample transcribes live audio with `DictationTranscriber` (iOS 26), a custom language model and custom pronunciations (`SFCustomLanguageModelData`); nothing about the background or a wake word [I7] | Official; a custom vocabulary with a pronunciation for "lótis" is a possible foreground stage 2 later (UNVERIFIED for pt-BR) |
| Wake word API | The iOS 27 developer guide lists no wake word or voice activation API; App Intents gains intent schemas, View Annotations and AppIntentsTesting [I8] | Official (absence in the guide) |
| App Intents | `LongRunningIntent` runs past the 30 s limit with progress and appears as a Live Activity with a stop button; `ExecutionTargets`; nothing about the microphone from an intent; no App Shortcuts limit change found [I9] | Official session; not a way to listen continuously |
| Vosk | No official iOS build (15.2) [I1] | Official |

### 15.6 Getting it on the iPhone, and going back

- **How:** the owner (or the orchestrator with the owner's approval) runs "iOS wake prototype" by hand with
  `upload_testflight` ticked and `build_number` = the latest normal build number, a dot and a counter (`41.1` after
  `41`). The job validates the number, signs with the same secrets and profiles as `mobile-release.yml` (same app id
  `app.lotties.app`; background modes need no new capability), archives, checks the archive is the prototype, uploads.
  Default (pull requests, or by hand without the box): compile only, unsigned, nothing uploaded. Not run here.
- **It replaces the normal build on the phone.** It is the same app, so TestFlight installs it in place of the installed
  Lotties: "The build you choose will replace what's currently installed" [I10]. Testers with automatic updates get
  the newest available build, and `41.1` is newer than `41`: before uploading, the owner checks that the internal group
  that would receive it has no automatic distribution, or tells its testers [I10].
- **Back:** TestFlight > Lotties > Previous Builds > the normal build [I10]; or the next normal release (`42` > `41.1`)
  replaces it. The prototype can be expired in App Store Connect ("no longer allows internal and external testers to
  install it") [I11]; every build stops opening after 90 days [I10]. App data stays in the same app container, so it
  should survive both swaps (Apple does not state it for TestFlight: UNVERIFIED); let the app sync before swapping.
- **Build numbers:** `41.1` sorts after `41` and before `42`, so the release workflow's run numbers keep working.
- **Review:** Apple requires a build "approved by App Review for TestFlight" only for external testers; internal testers
  (team members) can have new builds distributed to them automatically [I13]. Adding the prototype to an external group
  would send it to review (the 2.5.4 risk of section 3.2): keep it internal.
- **Alternative (owner work, not built):** a separate bundle id (for example `app.lotties.app.wake`) with its own App ID,
  profiles and App Store Connect record installs next to the normal app.

### 15.7 Open points

- The screen is a plain system list and the entry a quick action: chosen here because it is a test tool; the
  orchestrator may change both.
- The English wake list and grammar are a copy of an unmerged branch (PR #138, whose CI vocabulary check passed on
  2026-11-29); the prototype refuses to listen if a wake word is missing and falls back to free-form for a missing
  grammar word. PR #138 adds its own section 15 (English) to this design: one of the two needs renumbering at merge.
- The owner reported English text on build 62.1 ("ladies", "blue cheese"). By the code, 62.1 could not listen in
  English (above); nothing in the prototype produces free English text with its data (pt-BR stage 2 is the command
  grammar of Portuguese phrases, whose words the CI model check finds, so it can only answer with those phrases). Not proven where it came from: the app's own tap-and-speak (Apple's recogniser, free-form) is
  the likeliest source. Build 62.2's report shows the state, the stage 2 mode and the missing words of each start.
- Built with Xcode 26.5 (the release toolchain); an `xcode-27` runner image exists as a preview [I12].
- No simulator slice of the library; no energy gate; one iPhone, one iOS version.
- Memory: Alpha Cephei says a small model "requires about 300Mb of memory in runtime" [W1]; iOS may end a background app
  that uses much memory (limits not published: UNVERIFIED). The heartbeat gap, `memory_warning` and
  `previous_session_unexpected_end` show it if it happens.

### 15.8 Sources of section 15 (read 2026-11-29)

- [I1] Vosk install page (iOS "Available on request"): https://alphacephei.com/vosk/install ; vosk-api `ios/README`: https://github.com/alphacep/vosk-api/tree/master/ios
- [I2] Vosk iOS demo project (links `libvosk.a`, `Accelerate.framework`, `libc++.tbd`): https://github.com/alphacep/vosk-api/blob/master/ios/VoskApiTest.xcodeproj/project.pbxproj
- [I3] Handling audio interruptions (iOS 27 life-cycle notifications, `setPrefersNoInterruptionsFromSystemAlerts`): https://developer.apple.com/documentation/avfaudio/handling-audio-interruptions
- [I4] AVAudioRecorder loses earlier audio after Siri with iOS 27 lifecycle notifications: https://developer.apple.com/forums/thread/852971
- [I5] Recording app killed about 50 s after locking (search result summary, thread not opened): https://developer.apple.com/forums/thread/826462
- [I6] `screen-capture` background mode rejected at upload for iOS 27 (DTS replies): https://developer.apple.com/forums/thread/840821
- [I7] Recognizing speech in live audio (iOS 27 sample, `CaptureInputSequenceProvider`): https://developer.apple.com/documentation/speech/recognizing-speech-in-live-audio
- [I8] What's new in iOS 27 (developer guide): https://developer.apple.com/wwdc26/guides/ios/
- [I9] WWDC26 "Discover new capabilities in the App Intents framework": https://developer.apple.com/videos/play/wwdc2026/345
- [I10] TestFlight for testers (previous builds replace the installed one, automatic updates, 90 days): https://testflight.apple.com/
- [I11] App Store Connect Help, stop testing a build: https://developer.apple.com/help/app-store-connect/test-a-beta-version/stop-testing-a-build
- [I12] GitHub runner images (macos-26 arm64 with Xcode 26.x; `xcode-27` preview): https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md , https://github.com/actions/runner-images/issues/14404
- [I13] TestFlight overview (internal and external testers, automatic distribution to internal testers): https://developer.apple.com/testflight/

## 16. English: the wake word "Lotties" (below the UI, 2026-11-29)

Status: **data, parser, rules, vectors, corpus, model hosting and CI check built; the Android service speaks both
languages (section 16.9, done in fix round 2 of PR #137); nothing reachable** (no host, no UI: T4; no iOS change).
pt-BR wake behaviour and tap and speak in both languages are unchanged (their tests pass unmodified).

**Owner decision (2026-11-29, overrides Q17).** The wake word mode ships in English too, not pt-BR only. The English
wake word is simply **"Lotties"**, said as "lótis" is said in Portuguese.

### 16.1 Model

| | |
| --- | --- |
| Model | `vosk-model-small-en-us-0.15` (Alpha Cephei), the only small US English model the list does not mark obsolete [W35] |
| Licence | Apache 2.0 (models page row: "40M, 9.85 (librispeech test-clean) 10.38 (tedlium), Lightweight wideband model for Android and RPi, Apache 2.0" [W1]); the archive holds a `README`, no licence or notice file |
| Size and checksum | 41,205,931 bytes, MD5 `09ab50ccd62b674cbaa231b825f9c1cb` as published in `model-list.json` [W35] (no SHA-256 published); SHA-256 `30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498` pinned from the CI run that matched the published size and MD5 [W36] |
| Grammar mode | lookahead model: `HCLr.fst` and `Gr.fst` in `graph/` (the newer layout; CI: "Lookahead model (HCLr.fst and Gr.fst, needed by grammar mode): True (in vosk-model-small-en-us-0.15/graph)") |
| Not chosen | `vosk-model-en-us-0.22-lgraph` (128 MB, Apache 2.0: too large to download on opt-in), `vosk-model-small-en-us-zamia-0.5` (**LGPL-3.0: never**), `vosk-model-small-en-in-0.4` (Indian English, WER 49.05 on its test set) [W1] |
| Hosting | as the pt model (section 6.2 and docs/DEPLOY.md "Wake word model"): pin `handsFree/wakeModel.en.json`, the same `scripts/fetch-wake-model.mjs` (now per language), the Dockerfile `wake-model` stage behind `WAKE_MODEL=true` (still off; it now fetches both models), mirror `WAKE_MODEL_EN_URL` (compose, `.env.example`, `deploy/homelab/deploy.sh`), served at `models/wake/vosk-model-small-en-us-0.15-30f26242c4eb.zip`, credit `voskModelEn`; never downloaded on a developer machine |

**Per-language data.** `handsFree/wakeLanguages.json` names the three files of each language; pt-BR keeps its names
(`wakeConfig.json`, `wakeModel.json`, `commandGrammar.json`, values unchanged, so the Android branch's Gradle step still
reads them), English adds `wakeConfig.en.json`, `wakeModel.en.json`, `commandGrammar.en.json`. `wakeConfig.ts` exports
`WAKE_CONFIGS`, `WAKE_MODELS`, `WAKE_LANGUAGE_FILES`, `wakeModelPathFor`; `WAKE_CONFIG` and `WAKE_MODEL` stay the pt-BR
data. The phrase rule is per language: English words are ASCII letters with at most one inner apostrophe (the English
model writes possessives so: `charlotte's`, `t's` are words of it); pt-BR's rule is unchanged. The CI check
(`wake-model-check.py`) and the workflow run every language of the index; a language fails alone and the run fails.

### 16.2 What was checked, and how

The first run ([W36]) downloaded the English model, matched the published size and MD5, printed the SHA-256 (then
pinned) and looked up the first draft's grammar words and about 190 candidate words with `vosk_model_find_word`. The
decisive log lines (quoted from the job log):

```
size   41205931 (published 41205931)
md5    09ab50ccd62b674cbaa231b825f9c1cb (published 09ab50ccd62b674cbaa231b825f9c1cb)
sha256 30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498 (pinned None)
Lookahead model (HCLr.fst and Gr.fst, needed by grammar mode): True (in vosk-model-small-en-us-0.15/graph)
  MISSING lottie's
  ok      [unk]
  ok      lottie
  absent  lotties
  absent  lottie's
  present lot
  present ease
  absent  unlatched
Garbage path: [unk] in the vocabulary: True; distractors usable: True
```

With the pin and the final phrases, the check passed on the pull request (run 46282984206 [W37]): "OK pt-BR" and "OK en:
every grammar word (wake, yes/no, command grammar) is in the vocabulary and the model is the pinned file", and the image
build's fetch script wrote `vosk-model-small-en-us-0.15-30f26242c4eb.zip (41205931 bytes, md5 and sha256 verified)`.

### 16.3 Vocabulary facts (English model, CI)

| Words | In the vocabulary |
| --- | --- |
| `lotties`, `lottie's`, `lottys`, `lotty's`, `lotti`, `lottis`, `lotte's`, `latte's`, `lattie`, `unlatched` | **no** |
| `lottie`, `lotty`, `lotte`, `lottes`, `lotus`, `lot`, `lots`, `lot's`, `latte`, `lattes`, `ease`, `tees`, `teas`, `tease`, `t's`, `lott`, `lotts`, `charlotte`, `charlotte's` | yes |
| near misses: `lotion`, `lottery`, `lotto`, `lattice`, `naughty`, `potty`, `dotty`, `hottie`, `body`, `lady`, `ladies`, `lazy`, `motto`, `totally`, `notice` | yes |
| forms and answers: `hey`, `hi`, `ok`, `okay`, `ask`, `tell`, `please`, `can`, `could`, `would`, `you`, `yes`, `yeah`, `yep`, `yup`, `confirm`, `correct`, `sure`, `no`, `nope`, `cancel` | yes |
| units and command words: `ml`, `mls`, `milliliter(s)`, `millilitre(s)`, `oz`, `ounce(s)`, `formula`, `breast`, `milk`, `bottle`, `diaper`, `nappy`, `wet`, `dirty`, `poopy`, `pooped`, `peed`, `nursing`, `left`, `right`, `asleep`, `woke`, `undo`, `pause`, `resume`, `listening`, `log`, `record`, `note`, `mark`, numbers (`hundred`, `and`) ... | yes |
| `[unk]` | yes |

So, as in pt-BR, **the word the person says is not in the model**: "Lotties" needs stand-ins. The design's earlier
note (section 2.3, from the third party's list) is confirmed on the real file. The pronunciations the model's lexicon
gives these words are not published (UNVERIFIED): for example whether `lottes` is said "lots" or "lotties".

### 16.4 Wake phrases, distractors and false-wake risks

`wakeConfig.en.json` (engine spellings are data, never shown; the person says "Lotties"):

- **Wake phrases** `lottie`, `lot ease`, `hey lottie`, `ask lottie`. `lottie` is the closest single word ("Lotties"
  without its final s); `lot ease` has the sounds of "Lotties" (stress aside); `hey lottie` and `ask lottie` are the
  optional forms (analogous to "peça ao lótis"): the person may say "hey Lotties" or "ask Lotties to ...", and the guided
  test can show whether keeping only them cuts false wakes. As in pt-BR, a spelling that adds false wakes without hits is
  dropped by data (section 6.7 tuning loop).
- **Garbage** `[unk]` plus distractors that must win over the wake phrases: `lots of`, `a lot of`, `a lot`, `lots`,
  `lot is`, `a lot easier`, `lotte`, `latte`, `lattes`, `lotion`, `lottery`, `lotto`, `potty`, `naughty`, `body`,
  `dotty`, `charlotte`. (The hosts already build the wake grammar as phrases + `[unk]` + distractors, and the yes/no
  grammar as yes + no + `[unk]` + distractors.) `lottie` cannot be a distractor: it is a wake phrase.
- **Recognised spellings** (stage 2 writes "Lotties" its own way; parser only): `lotties`, `lottie's`, `lottie`,
  `lotty`, `lotty's`, `lottys`, `lotti`, `lottis`, `lottes`, `lotus`; ask forms `ask`, `tell`. "Lottie's" is read as
  "lottie is" by the English normalizer and matches its own key, so it is stripped too.
- **Yes and no** `yes`, `yeah`, `confirm` / `no`, `nope` (section 16.6).

**False-wake risks, honestly.** Nothing has been measured: no false-wake or false-write rate is claimed.
- **"Lottie" as a person's name** (a popular girl's name in the UK; also short for Charlotte): `lottie` is a wake phrase,
  so "Lottie, come here" wakes the phone. What follows still has to be a full valid command: "come here", "did you
  poop", "go to sleep", "wake up" write nothing (the corpus pins them). But **"Lottie, she pooped" or "Lottie's pooped"
  said about the baby to a person named Lottie is a valid command and would be logged** (tier A), and a household whose
  baby is called Lottie will wake the phone often. No parser rule can tell these apart; the explainer has to say it (T4/
  T7), and such a household should not use the mode (or keep only `hey lottie` / `ask lottie`, a data change).
- **"lots of", "a lot", "lot is", "lattes", "Lotte", "a lot easier"**: common sounds close to "lot ease" and "lottie";
  they are distractors, which should lower false wakes but may also take some real "Lotties" (a miss); the parking lot
  ("the lot is full") sits between `lot is` and `lot ease`. The guided test (C1-C3 misses) and the listen-only soak decide.
- **TV and ads**: after any false wake a valid English command has to follow at once (section 4.1); "Lottie Dottie
  Chicken", "lots of fun", "potty training made easy" write nothing (corpus).

### 16.5 How a host selects the language (contract for the web host and the native hosts)

`handsFree/wakeLanguage.ts`:
- `wakeLanguageFor(appLocale)`: the app's language (`i18n/config.ts` `Locale`, or a tag) to the wake language:
  `pt-BR` -> `pt-BR` (never another Portuguese), any English tag -> `en`, anything else -> `null` (no wake mode).
- `wakeLanguageData(language, deviceLanguages?)` -> `{ language, spokenWakeWord, config, model, modelPath,
  commandGrammar, recognizerTag }`: the wake config, the pin and its served path (`null` while unpinned: no wake mode in
  that language), `commandGrammar(language)` for `WakeStartOptions.commandGrammar`, and the tag of the phone's own
  recogniser and voice (`platform/speechLocale.ts` `recognizerTag`: `pt-BR`, or the person's English region such as
  `en-GB`, else `en-US`).
- **One language per session.** The page starts a session with one language's data; a change of the app's language
  stops the session and starts it again with the other data (and the other model, downloaded on opt-in as the first).
  The page parses with `locale = language` (`understandWake`), answers in that language, and checks the "yes" with that
  language's `config.confirm` (`parseConfirmation(heard, WAKE_CONFIGS[language])`).

### 16.6 Parser and rules (English)

- **Wake form** (stripped at the start only, `handsFree/wakeLexicon.ts`, `wakeParser.ts`): opener (`ok`, `okay`, `hey`,
  `hi`) before a spelling; ask form (`ask`, `tell`) before a spelling; spellings; a wake phrase of several words that no
  opener or ask form explains (`lot ease`, new field `sequences`; pt-BR has none); then, **English only**, a polite form
  only right before a request verb (`can you`, `could you`, `would you`, `will you`, `please`); then `to` + an
  infinitive or a request verb (`log`, `add`, `record`, `note`, `mark`); then `that`. "Lotties, can you please log a wet
  diaper" is a wet diaper; "Lotties, can you believe she pooped" stays a question (refused); "log in to your account"
  is a fragment (refused). A trailing "please" is already a word of the closed vocabulary. pt-BR's strip is unchanged
  (a test pins one of its edges).
- **Session controls**: `stop listening`, `pause listening` alone (fillers `please`, `now`), never asked or negated;
  "stop listening to music" is refused.
- **Same strict rules as English tap and speak, reused, not forked.** `voice/tapParser.ts` now exports `tapReadingOf`
  (one alternative: the strict reading, `englishReading`, then `tapRefusal`) and `decideTapAlternatives` (the n-best
  rule without leniency for an unexplained word, then the noise rule), and `parseTapAlternatives` is built from them
  (behaviour unchanged: every tap test passes unmodified). The English wake parser reads each alternative with
  `tapReadingOf` (after the wake form, with the wake spellings out of the vocabulary) and decides the list with
  `decideTapAlternatives`. So English wake refuses what English tap refuses (reports with "a lot" or "today", cut
  sentences, a dose of formula, "yet" and question tags, orders to someone else, unitless decimals, every medicine) and
  accepts what it accepts ("she drank 90 ml", "she had 4 ounces", "cancel that", "scratch that"). A test runs every
  English vector and the whole English corpus through both and requires the same result. pt-BR wake keeps its strict
  reading and n-best rule (tap's English rules are English only).
- **Tiers on top** (`wakeTier`, unchanged, language-neutral): where English tap and speak refuses a bottle of 20 ml or
  less, above 300 ml, or one the n-best list disagrees on, the wake mode plans it and asks (tier B); undo, others'
  entries and a noisy wake are tier B as in pt-BR. The limits compare millilitres; tap and speak also compares the
  rounded fluid ounces in US units (`bottleAmountRefusal`), so a bottle said as 0.7 fl oz (20.7 ml) is tier A here and
  refused by tap (noted, not changed: `wakeTier` is shared with `tapGate`).
- **The spoken "yes"** (`parseConfirmation` with `WAKE_CONFIGS.en`): `yes`, `yeah`, `confirm`, each alone, best
  confidence reported and at least 0.6; `no` / `nope` anywhere is no; "yes please", "yes?", "sure", "okay", "yep" and
  "sim" are not a yes (nothing written). The question must not end with a confirm word (the Android echo guard): "Say
  yes to log a bottle of 350 millilitres." (T4 owns the copy).
- **No medicine logging, ever**: every English medicine sentence of the corpus (US and UK brands: Tylenol, Motrin,
  Calpol, Nurofen, Piriton, Infacol, Gaviscon, Dentinox, Bonjela, Pedialyte, Dioralyte...) after every wake form, also
  next to a valid alternative, writes nothing (`medication`, the closed vocabulary or `formula_dose`).

### 16.7 English command grammar (Vosk stage 2, `commandGrammar.en.json` version 1)

1,721 phrases, 106 words, `[unk]` last, model `vosk-model-small-en-us-0.15`, language `en`: the wake phrases (a trace),
"bottle of N" for N = 1 to 500 in words (US style, "one hundred twenty five") with nothing, `ml` and `milliliters`,
round amounts with `formula` and `breast milk`, ounces 1 to 16 and 2 to 9 and a half, "a N ounce bottle", one UK
"one hundred and twenty", the step-1 commands (nursing, sleep, diaper, the two questions, undo, pause and resume),
session controls, request verbs with their objects, polite forms and the phrases after "ask lottie". Every phrase
parses to a command, a session control or "say the amount" (test); `unlatched` was dropped (not in the model; the parser
still reads it). The CI check looks up every word.

### 16.8 Vectors and corpus

- `handsFree/wakeEnglishVectors.json`: 41 prefixes (every recognised spelling, `lot ease`, openers, ask forms, polite
  forms, request verbs) x 45 commands (bottles metric and US, nursing, sleep, diaper, questions, undo and "cancel that",
  pause and resume, session controls), 34 single cases (states, reasons, polite edges, a spelling said later), 10 n-best
  lists (amounts that disagree, a medicine or a negation in a later one, an unknown word, the noise rule).
- `handsFree/adversarialCorpus.en.json`: **469 sentences** in 14 groups (TV and ads 50, talk about the app 37, someone
  called Lottie 35, medicines and doses 75, adults and pets 35, questions 42, future and plans 35, negations 35, reports
  and other times 35, orders 20, two commands 15, cut short and noise 20, session words 15, UK words 20). Each, as it is
  and after each of the 41 wake forms, in metric and US units and with every running state, never gives a command
  that writes or a session control; on the seven fixture logs it plans no write; and English tap and speak writes none
  of them. Every English logging vector, made one of 20 twists (negated, moved in time, asked, reported, about an adult
  or a dog, with a second command, with a medicine, with a spelling at the end), after every wake form, writes nothing.
- Tests: `wakeEnglish.test.ts`, `wakeLanguages.test.ts` (index, English config and pin, host selection, fetch
  selection, image wiring), `commandGrammar.en.test.ts`. Result: all pass; nothing measured on audio.

### 16.9 What the Android service (branch `feat/wake-android-2`, PR #137) needs for English (done, fix round 2)

**Done (2026-11-29, fix round 2 of the Android service, sections 3.6 and 3.7)**: every row below is built, as the
right column asks, with JVM tests (`WakeDataTest` reads both languages' files and the compiled `WAKE_DATA_JSON`,
`WakeWireTest`, `LanguageTagsTest`, `GuardsTest` voice fallback and `SelfWake`, `SpokenStringsTest`, `ModelFilesTest`
two models side by side, `WakeMachineTest` English confirm words) and web tests (`wakeWord.test.ts`). Differences from
the plan: the strings are one file per language (English in `values`, the wake word written "Lotties"; the English
listening line is "Listening for "Lotties"" rather than "Lotties is listening for "Lotties""), `status().models`
reports both languages and `prepareModel` / `deleteModel` take the language, the session's `language` travels on every
utterance, confirmation and status, and native's spoken sentences no longer say the app's name in either language
(self-wake). Nothing of it has run on a phone (section 3.7 device checklist, English items).

The table as written before the work (read with `git show`), every place that was pt-BR only:

| Where | pt-BR only today | For English |
| --- | --- | --- |
| `wake/build.gradle` | compiles `wakeConfig.json` and `wakeModel.json` into `BuildConfig.WAKE_CONFIG_JSON` / `WAKE_MODEL_JSON` | compile every language of `wakeLanguages.json` (also `wakeConfig.en.json`, `wakeModel.en.json`), for example `WAKE_DATA_JSON` keyed by language |
| `WakeData.kt` `PHRASE` | `^[a-zà-ÿ]+( [a-zà-ÿ]+)*$`, no apostrophe | per language as `wakePhrasePattern` in `wakeConfig.ts` (English: `^[a-z]+(?:'[a-z]+)?( [a-z]+(?:'[a-z]+)?)*$`); today's English grammar words have no apostrophe, so this is for future data |
| `WakeSettings.problems` | `language != "pt-BR"` is a problem | the language must be the one the file is for (`pt-BR`, `en`) |
| `CommandGrammar.problems` | `language != "pt-BR"` | the grammar's language must be the session's; `model` must be that language's pin |
| `WakeWire.startOptions` | `locale` must equal `settings.language` (one settings object) | select settings and pin by the session's wake language (`pt-BR` or `en`); keep the recogniser tag separate (`en-US`, `en-GB`) |
| `platform/wakeWordTypes.ts` | `WakeStartOptions.locale: 'pt-BR'`, `WakeCommandGrammar.language: 'pt-BR'`, comments "pt-BR only (design 51 Q17)" | `language: WakeLanguage` (selects the data) plus `locale: string` (the recogniser and voice tag from `wakeLanguageData().recognizerTag`), `WakeCommandGrammar.language: WakeLanguage` |
| `LottiesWakeService` / `LottiesWakePlugin` | parse one `WakeSettings` and one `ModelPin` from `BuildConfig` at create; the comment "speaks and shows the session's language (pt-BR)" | the settings and pin of the session's language; `prepareModel(origin)` and `status().model` per language (which pin to download and report), `deleteModel()` deletes every language's model |
| `ModelStore.shared(context, pin)` | one process-wide instance bound to the first pin | one store per pin (the install folder `model-<12 hex>` is already distinct per pin) |
| `Speaker` + `VoiceChoice.pick` | `Locale.forLanguageTag(start.locale)`; an offline voice of exactly that language and country, else tones only | `en-GB` without an `en-GB` voice should fall back to another installed offline English voice before tones only (as the recogniser fallback `SpeechCodes.resolveLanguage`), never another language |
| `SystemCommand` (`EXTRA_LANGUAGE`, `probe`, `installed`) | the tag is `start.locale` (`pt-BR`), matched exactly against the on-device languages | the recogniser tag (`en-US`, `en-GB`...), with an English-variant fallback (bare `en` is refused by Android 13+ matching: `platform/speechLocale.ts`) |
| `res/values/wake_strings.xml` (English) | `wake_channel_description` "Shown while Lotties listens for \"lótis\"", `wake_state_listening` "Lotties is listening for \"lótis\"" | say "Lotties" in English (a string per language or a `%1$s` filled with the config's spoken word, written for display: "Lotties"); the other English strings (pause, call, microphone, stop, the three spoken sentences) are already English. `values-pt-rBR` stays |
| Echo guard (`EchoGuard.endsWithConfirmWord`), `ConfirmRules`, `WakeMatcher` | read `settings.yes` / `no` / `wakePhrases` (pt-BR values) | language-neutral already: with English settings they use `yes`, `yeah`, `confirm`, `no`, `nope` and the phrases `lottie`, `lot ease`, `hey lottie`, `ask lottie` (`WakeMatcher` already handles phrases of several words, longest wins). The English `ask` sentence must not end with `yes`/`no` ("Say yes to log ...") |
| Garbage | `wakeGrammar()` = phrases + `[unk]` + distractors; `confirmGrammar()` = yes + no + `[unk]` + distractors | unchanged; English has 17 distractors (pt-BR none), so the yes/no grammar also carries them (harmless) |
| Tests and docs | `WakeDataTest` and fixtures parse the pt-BR files; sections 3.6 and 3.7 say pt-BR | add the English files to the tests; the contract sections name the language |

Nothing else in the service depends on the language (audio, gate, ring buffer, timings, session limits, tones, the
notification's layout, the last-state file).

### 16.10 Not done here, open, risks

- Not done (by plan): the host and UI (T4: the language choice above, the English sentences of every outcome and
  reason, the explainer naming the Lottie risk), the guided wake test and soak in English (T5), `VOICE-COMMANDS.md` and
  the catalog (the mode is not reachable yet), the privacy policy text (T7; the English model is the same kind of file
  from our own server, no new recipient), Android and iOS changes (16.9). `WAKE_MODEL` stays off.
- UNVERIFIED: how the English model pronounces `lottie`, `lot ease`, `lottes`; whether "Lotties" said by a person is
  heard as `lottie` or `lot ease` above the threshold, and how often `lot is`, `lots` or `lottie` take it (misses); every
  false-wake and false-write rate; accent coverage of a US English model for UK, Australian or Brazilian-accented
  English (the owner's household); the recogniser tag fallback on phones without the person's English region.
- Open (owner, no decision taken here): whether households with a Lottie (person or baby) should be warned off or
  offered `hey lottie` only; whether to keep `lot ease` after the first guided test.

## 17. T10: hands-free logging on a locked iPhone (design, 2026-12-01)

Status: **built on `feat/ios-wake-t10` (P0 to P4, as built in 17.6 to 17.9); no Swift of it has compiled or run, nothing
verified on a device.** The owner approved building T10 on 2026-12-01 (goal: with the iPhone
locked, "lótis, acaba de dormir" logs the sleep start). Building and testing only: no merge, deploy, store or TestFlight
upload without a separate approval. Branch `feat/ios-wake-t10`, on the unmerged prototype branch `feat/ios-spike-en`
(PR #141). UI and visual design stay the orchestrator's: this section names states, data and the rules of spoken
sentences, not layouts or screen copy.

**Device facts from the prototype** (owner's iPhone13,4, iOS 27.2.1, pt-BR): listening ran about 10 h 40 min on battery,
mostly in the background, with no heartbeat gap, at about 3 % battery per hour for the whole phone; the wake word works
with the screen locked; the command endpointer `VOSK_EP_ANSWER_VERY_LONG` ("patient", command recogniser only) got 9 of 10
test phrases exact on the first try against 4 of 10 with the default, about 2.5 s slower. **Never seen on a device**: a
sentence spoken while locked, a "sim" heard after it, and listening after a call, Siri or an alarm.

### 17.1 Inventory

**17.1.1 Reused as it is** (paths under `code/web/src` unless marked):

| Piece | Where | Use in T10 |
| --- | --- | --- |
| Wake parser, strict reading, statement rule | `handsFree/wakeParser.ts`, `wakeLexicon.ts`, `voice/strictParser.ts`, `voice/tapParser.ts`, `voice/statementShape.ts` | unchanged, inside the JavaScriptCore core (D3) |
| Rules and tiers | `handsFree/wakeRules.ts` (`understandWake`, `planWake`, `planOnSlice`, `wakeTier`, `samePlan`, `parseConfirmation`, `spokenMoment`), `handsFreeRules.ts` | core and drain; one new tier signal (D6) |
| Snapshot slice | `handsFree/planningSlice.ts` (`planningSlice`, `contextFromSlice`, the slice guard test) | the snapshot's `slice` (17.3.4) |
| Queue logic | `handsFree/wakeQueue.ts` (`queueEntryOf`, `pendingEntries`, `projectQueue`, `queuedUndoTarget`, `needsConfirmation`) | core (projection, undo of a queued command) and drain; the entry gains two members (17.3.4) |
| Single writer | `handsFree/handsFreeRunner.ts` (`run`, `apply`, `writeWake`'s one-id rule) | one new entry point for the drain (D5) |
| Spoken sentences | `wakeWord/wakeSpeech.ts`: every outcome, `askSpeech` for **every** write code, `twinAskSpeech`, `namesWakeWord`, `endsWithConfirmWord` | the core speaks with it; its text backend becomes injectable (D3) |
| Per-language data | `handsFree/wakeConfig*.json`, `wakeModel*.json`, `commandGrammar*.json`, `wakeLanguages.json`, `wakeLanguage.ts` | bundled in the core; native reads them from the core (`wakeData`, 17.3.3); no Swift copies (the prototype's `WakeSpike/data/` copies are not used) |
| Android host and screens | `wakeWord/wakeController.ts`, `HandsFreeWakeHost.tsx`, `WakeWordSetting.tsx`, `WakeStatusLine.tsx`, `wakeSettings.ts`, `wakeSignOut.ts`, `wakeActivity.ts` (Speak held while a session runs), `wakeHost.ts` | iOS reuses controller, status line, settings, sign-out and the mic hold through an iOS platform object (D1); `wakeHost.ts`'s utterance branch never fires on iOS |
| Consent and policy (T7) | `ConsentKind.WakeWord` (`wake_word`), policy 21, `legal/dataFlows.ts` `wakeWord` (`platforms: ['android']`), audit design 33 section 24 | reused; iOS additions in 17.1.4 |
| iOS bridge | `code/mobile/ios/App/App/LottiesBridgeViewController.swift`: WebKit handler `lotties` with reply; `LottiesSilentPush` dispatches window events | the wake methods and events ride the same handler (17.3.2); not Capacitor plugin dispatch, which never answered `LottiesShared` on device (`widgets/widgetBridge.ts`) |
| Prototype (Swift) | `code/mobile/ios/WakeSpike/`: `WakeEngine.swift` (two Vosk stages, 10 s ring replay, endpointer switch), `WakeSpikeController.swift` (`.playAndRecord` + `.mixWithOthers` + `.defaultToSpeaker`, interruption, route, media-reset and life-cycle observers, heartbeat, a tone through an `AVAudioPlayerNode` on the recording engine), `LottiesWakeSpikeCore` (`VoskResults`, `WakeMatcher`, `WakeDebounce`, `RingBuffer`, `GrammarWords`, Linux tests), `vosk/build-vosk-ios.sh` (T9), `scripts/fetch_models.py`, `prepare_variant.py`, `check-app.sh`, `.github/workflows/ios-wake-spike.yml` | P0 extends it; P2 copies its pure parts and reuses its build, model and guard scripts |
| Android service (Kotlin) | `code/mobile/android/wake/.../WakeMachine.kt` (phases, deadlines, an unheard question is `none`), `Guards.kt` (`EchoGuard` 400/1,200 ms, `ConfirmWindow` 150 ms, `SelfWake`), `Session.kt` (`SessionRules`, `LastState`), `Tones.kt`, `VoskEngine.kt` (3 alternatives on the command recogniser), `WakeWire.kt` | the reference the Swift machine ports (D8): same timings and sentence rules |

**17.1.2 Missing** (all T10): the yes/no stage and spoken answers on iOS; the JavaScriptCore host and the core bundle; the
snapshot and queue files and their bridge methods; the page's iOS platform, snapshot writer, drain and the "Said while the
phone was locked" list; `vosk_recognizer_set_words` on the command recogniser (the prototype sets words on the spotter only,
`WakeEngine.load`); the patient endpointer outside the guided test; "acaba" in the pt-BR command grammar (D2); the
confirmation policy (D6); handling of interruptions beyond logging them.

**17.1.3 What sections 0, 2.5 and 3.2 to 3.4 say that T10 changes**

| Where | Said | T10 |
| --- | --- | --- |
| 0 item 3, 2.5 table, 3.4 | iOS in the foreground: Apple's recogniser for stage 2 and the page decides; JavaScriptCore only while locked | **one path** (D1): Vosk stage 2 and the JavaScriptCore core also in the foreground; the page only drains |
| 2.5 "Model" | downloaded on opt-in from Lotties' server | bundled in the wake variant (D9); a download is needed before any store build, not for T10 |
| 3.2 "Spoken answers while locked" | `write` into buffers, UNVERIFIED | still the plan, now the first device check (P0), because the default policy asks "sim" before every write (D6) |
| 3.2 "Interruptions" | stop, "open Lotties to resume", try on `.shouldResume` | kept; a pause by the person also closes the microphone, iOS then suspends the app, so listening comes back only when Lotties is opened (D8) |
| 3.3 queue | `hands-free-queue.json`, entry `{id, account, babyId, spokenAt, command, tier, confirmedAt, preOutcome}`, `account` = the device database name | an envelope file; `account` = the opaque account key (`wakeAccountKey`); the entry gains `asked` and `target` (17.3.4) |
| 3.3 snapshot | `hands-free-snapshot.json` = the slice | an envelope with the account key, the policy and a `blocked` reason; `account` and `last.account` hold the account key, never the database name (17.3.4) |
| 3.4 iOS | drain at the next foreground; pending entries count as unsynced at sign-out | drain **at once whenever the page is visible**; sign-out drains before the unsynced count (D4) |
| 3.4 iOS | "a plan that now differs writes nothing and is listed" | defined by the drain verdicts (D5): same outcome code and target, and a duplicate never written on a "sim" that did not ask about it |
| 4.1 layer 1 | adaptive threshold (noisy) | not on iOS in T10 (no energy gate): `noisy` is always false there (D10) |

**17.1.4 T7 today, and what T10 adds.** Built for Android and on main: the optional consent `wake_word` (API, web, no
migration), policy 21 (minor, consent entry `2026-11-29.1`), `dataFlows.ts` `wakeWord` (`platforms: ['android']`,
`status: 'notPublic'`), audit section 24, the explainer with its two boxes. The consent kind and the explainer flow are
reused. T10 adds (P4): the iPhone in the policy, both languages (the microphone indicator instead of a notification; the
understood command, kind and values and never words, waits in a file on the phone until Lotties is opened; what the
commands need of the selected baby's recent entries is copied to a file the app can read while locked; both deleted at
sign-out, opt-out and account switch; the "Said while the phone was locked" list on the phone); `dataFlows.ts`
(`platforms: ['android', 'ios']`, `queuedCommands: 'deviceUntilApplied'` as section 7 planned, the snapshot file); audit
section 24 extended; a **minor** version: policy 22 with a new consent entry if policy 21 is already live, else 21 extended
in place with a new digest (as T5 did); `consentVersions.json` and the C# `ConsentVersions` move together. The wake
variant's microphone purpose string (en, pt-BR) is written by its prepare script only (D9).

### 17.2 Decisions

**D1. One path on iOS: native always decides, the page always drains.** Every command, foreground or locked, is heard by
Vosk, decided by the TypeScript core in JavaScriptCore on the snapshot plus the pending queue, appended to the native queue
(at once for tier A, after a "sim" for tier B), answered, and written later by the page's runner. While the page is visible
it drains at once on a `queue` event (17.3.2), so in the foreground the entry shows within about a second. Rejected: two
paths (Android's claim/answer protocol in the foreground, the queue while locked). Why: one set of rules and tests; no
hand-over at the moment of lock (an utterance heard as the screen locks would belong to neither path or both); no 3 s
page deadline on a WebView iOS may throttle; the recognised text never enters the WebView on iOS (native memory and the
JSContext only). Cost: in the foreground the answer is planned on the snapshot, which lags the log by its 300 ms debounce;
the drain plans again on the real data and lists any difference (D5). Native never writes events and never calls the
network; the runner stays the only writer.

**D2. Stage 2 and the grammar.** Vosk command grammar only (no Apple recogniser on iOS in T10). The command recogniser
gets the patient endpointer for every session, `vosk_recognizer_set_words(1)` (the prototype bug) and
`vosk_recognizer_set_max_alternatives(3)` as Android (`AudioLoop.COMMAND_ALTERNATIVES`; Vosk n-best scores are not
probabilities, so `confidences` are null, as on Android); `command.maxMs` from the config (8 s); ring buffer 10 s (the
prototype's floor). The endpointer mode is a native constant in T10, not config data (Android's reader of
`wakeConfig.json` would first have to accept a new member).
- **A bare wake inside the command window is a new wake.** When stage 2's best result holds only wake phrases of the
  session language (`wake.phrases`, one or more), native takes it as a wake at the end of the last of them: a new
  utterance id, `spokenAt` = that word's end, stage 2 again from the ring buffer at that point; the first wake writes and
  says nothing. Word times come from the result's words (`set_words`); if Vosk gives none in n-best mode (UNVERIFIED),
  stage 2 restarts at the end of the audio that produced the result. At most 2 re-wakes per wake, and the restart point
  must move forward at least 200 ms, else nothing was heard. A result that starts with a wake phrase and goes on is a
  command (the parser strips one leading wake form). Pure Swift (`ReWake`), Linux-tested. Android parity: 17.5.
- **"acaba".** pt-BR `commandGrammar.ts` gains `acaba de dormir`, `ela acaba de dormir`, `acaba de acordar`, `acaba de
  mamar` (mirroring the `acabou de` phrases); English gains `just fell asleep`, `she just fell asleep`, `just woke up`,
  `she just woke up`. None becomes a direct write: "acaba de dormir" parses to `sleep_start` with `statement: true`
  (`handsFree/tapQuestions.test.ts`), "she just woke up" is statement-shaped (`wakePhrasing.test.ts`), so they are tier B
  `may_be_question` whatever the policy. A new grammar test pins it for every phrase (a phrase that parses to a write
  with `statement` plans tier B on every fixture log). Grammar versions bump (pt-BR 3, English 2). The words must be in
  the models: `wake-model-check.yml` runs on the pull request, and a word it reports missing is not added (one missing
  word stops listening altogether: native fails closed). So the owner's example always asks "sim", policy on or off.

**D3. The core in JavaScriptCore.**
- **Source and bundle.** New folder `code/web/src/wakeWord/core/` (inside the flagged folder): `coreContract.ts`
  (17.3.3), `wakeCore.ts` (the entry points over `understandWake`, `planOnSlice`, `projectQueue`, `queuedUndoTarget`,
  `wakeTier`, `samePlan`, `parseConfirmation`, `wakeSpeech`), `coreSpeechText.ts` (the `wakeWord.speech` subtree of both
  catalogs plus `wakeCore.speech`; a small `t` with `{{x}}` interpolation and `_one`/`_other` plurals by the CLDR integer
  rules of en and pt; number, `HH:mm` time and relative time written out for the two languages), `entry.ts` (sets
  `globalThis.LottiesWakeCore`). `npm --prefix code/web run build:wake-core` builds it with `code/web/vite.wake-core.config.ts`:
  library mode, `iife`, `target: 'safari16'`, not minified (readable, scannable), output `code/web/dist-wake-core/`
  `lotties-wake-core.js` and its SHA-256 (gitignored, never inside `dist/`). CI builds it from the same commit as the web
  app; only the wake variant carries it.
- **`wakeSpeech.ts` gets an injected text backend** (`SpeechContext.text`: `t`, `time`, `relative`, `number`): the page
  passes `wakeWord/pageSpeechText.ts` (i18next and `Intl`: Android's sentences unchanged), the core passes
  `coreSpeechText.ts`; `wakeSpeech.ts` then imports neither `i18n/i18n` nor `i18n/format`. A parity test renders every
  sentence fixture of `wakeSpeech.test.ts` (both languages, both unit systems, a set of clocks) with both backends and
  requires equal text.
- **What the core may use**: ECMAScript 2022 built-ins as iOS 16's JavaScriptCore has them, and local time
  (`new Date(y, m, d)`, `getHours()`: the JSContext and the WebView read the same device time zone). **Never**: `Intl`,
  `toLocale*`, `localeCompare` (`wakeQueue.ts` `pendingEntries` uses it: replaced by a code-point comparison), any DOM or
  host object (`window`, `document`, `navigator`, `localStorage`, `indexedDB`, `fetch`, `crypto`, `TextEncoder`, `URL`,
  `structuredClone`, `setTimeout`, `queueMicrotask`, `performance`, `console`), `Date.now()`, `new Date()` without an
  argument, `Math.random()` (clock and ids come in the input), regex lookbehind (absent before iOS 16.4), and library
  methods newer than Safari 16 (`Object.groupBy`, `Promise.withResolvers`, `isWellFormed`, the `Set` algebra methods,
  `Array.fromAsync`).
- **Guards and parity without a Mac.** In vitest, locally and in CI: (1) `tsc -p tsconfig.wake-core.json` over the core
  entry with `lib: ["ES2022"]` and `types: []` (a DOM global anywhere in its import graph fails); (2)
  `wakeWord/core/wakeCore.bundle.test.ts` (node environment) builds the bundle with the same Vite config, scans its text
  for the forbidden names, runs it in a `node:vm` context with `Intl` deleted and `Date.now`/`Math.random` throwing, and
  compares **every** case with the TypeScript modules called directly: `wakeCommandVectors.json`,
  `wakeEnglishVectors.json`, both adversarial corpora after every wake form, the seven fixture logs, both unit systems,
  policy on and off, every queue state of `wakeQueue.test.ts`, undo and confirmation cases, `wakeData` of both
  languages; (3) with `WRITE_WAKE_CORE_VECTORS=<path>` it writes those cases as a vector file (17.3.5, never committed).
  In CI on macOS (P2's workflow): the vector file of the same commit runs through the real JavaScriptCore of macOS
  (`swift test`) and of an iOS simulator (`xcodebuild test`), with `TZ=UTC` and `TZ=America/Sao_Paulo`; outputs must be
  byte-equal. On the phone: `selfCheck` at every start; a failure stops with `core_problem` (fail closed).
- **Host rules (native).** One `JSVirtualMachine`/`JSContext` per session, on its own serial queue; strings in and out
  (`call(name, inputJson)`), no object bridging; no `console` defined; an exception or a call longer than 2 s stops the
  session with `core_problem` (public API cannot interrupt a running script); inputs, outputs and exception messages are
  never logged.

**D4. Snapshot and queue lifecycle.** `Application Support/LottiesWake/<accountKey>/snapshot.json` and `queue.json`, and
`Application Support/LottiesWake/last-state.json`: the app container, never the widgets' App Group; atomic writes
(temporary file, then rename) with `FileProtectionType.completeUntilFirstUserAuthentication` (readable and writable while
locked after the first unlock); `isExcludedFromBackup`; queue changes under one lock on native's file queue.

| Event | Page | Native |
| --- | --- | --- |
| Shell mounted with the mode opted in | `wakeClearOthers(K)`, drain, write the snapshot | deletes other accounts' folders; stops another account's session (`account_switch`) |
| Start (a tap) | write the snapshot, then `start` | refuses unless the app is active (`not_visible`) |
| The selected baby's events, types or formulas change; baby, units, consent, role, undo slot or policy change | rewrite the snapshot (300 ms debounce) | reads the snapshot at every decision |
| Page hidden (`visibilitychange`, `pagehide`) | write the snapshot at once | |
| No baby, a role that cannot log, no current consent | snapshot with `slice: null` and `blocked`; stop with `role_cannot_log` or `consent_required` as on Android | the core answers the matching refusal |
| Queue event, page visible, mount, app resume | drain (D5), then rewrite the snapshot | removes the acknowledged ids |
| Undo of a queued command, after "sim" | | removes that entry (it was never written) |
| Opt-out | drain, `stop('opted_out')`, `wakeClearAccount(K)`, `clearWakeSettings()` | deletes the folder |
| Sign-out | **drain before the unsynced count**: `useSignOut` and `useEndedSessionUnsynced` await `settleWakeQueue()` (lazy, behind the flag), so `usePushThenProceed` pushes the drained entries or the warning counts them; then `stop('signed_out')`, `wakeClearAccount(K)`, `deleteModel()`, `clearWakeSettings()` | deletes the folder and the last state |
| Account switch | the new account's mount: `wakeClearOthers(K2)` | another account's undrained entries are deleted unread (17.5) |
| Consent lost | stop; the queue waits until consent is current and the shell mounts | |
| App killed, phone restarted | next launch: `lastStop()` (`killed` or `reboot`), then drain | queue and snapshot survive |

**D5. The drain and its verdicts.** `wakeWord/queueDrain.ts` (the runner's only new caller, pinned in
`onlyWriter.test.ts`) reads the queue through the bridge, keeps this account key's entries read strictly (`queueEntryOf`),
oldest first, one drain at a time, and for each calls the runner's new `drainWakeEntry`, which in **one transaction**
loads the baby's context at the spoken moment, plans (`planWake`), compares, tiers (`checkTwins: true`) and writes through
`apply` with clock = the spoken moment and the created entry's id = the entry id (`writeWake`'s one-id rule). A written
entry's id joins a per-account drained list (`lotties.wake-word.drained`, last 200, as the widget drain) and only then is
acknowledged. A drained write never moves the undo slot back (`rememberLastWrite` only when the spoken moment is newer than
the stored slot). One pure predicate decides "would the drain write this" and is shared by the drain and `projectQueue`,
so the core projects exactly what the drain will write on the same data.

| Verdict | When | Written | Acknowledged | Listed |
| --- | --- | --- | --- | --- |
| `written` | the plan's outcome code is `preOutcome`, its target is `target`, the tier rule passes | yes | yes | no |
| `replayed` | the id is in the drained list, or an event with that id exists (also deleted), or (a plan that creates nothing) the entry's `target` carries the spoken moment as its client edit time to the millisecond (written before a crash cut the record) | no | yes | no |
| `changed` | the plan writes nothing, another outcome code, another target, or another `told` fingerprint: anything said or derived differs (side, sleep kind, formula, timed or finished, pause counts, the entries reached; P1 fix round 1) | no | yes | yes |
| `needs_confirmation` | the tier on the real data is B and the entry has no `confirmedAt` | no | yes | yes |
| `duplicate` | the real data's tier has `duplicate` and the entry's `asked` does not (a "sim" to "log a bottle" never covers "there is one already") | no | yes | yes |
| `not_allowed` | the baby is gone or the role cannot log | no | yes | yes |
| `expired` | spoken more than 48 h before the drain | no | yes | yes |
| `failed` | the write threw three times in this page's life | no | yes, the third time | yes |
| `unreadable` | not an entry of this format | no | yes | no (counted) |

Every other B reason recomputed on the real data (another origin's entry, an unusual bottle) is covered by any "sim" the
entry carries. **"Said while the phone was locked"** (any drained entry not written, locked or not): per account in
`lotties.wake-word.locked` (`wakeWord/lockedResults.ts`), at most 50 rows `{id, spokenAt, command, verdict}` (the parsed
command: kind and slots, never text), kept until dismissed, cleared by `clearWakeSettings()` (sign-out, opt-out, account
switch). Where and how it shows is the orchestrator's; the drain also returns counts (`written`, `listed`).

**D6. Confirmation policy (owner "option C"), the same on both platforms.** `WakeSettings.confirmEveryWrite`, per
account and device in the existing `lotties.wake-word.settings`, **default true**. On: every plan that writes is tier B
with the new `TierReason` `always_ask` (`TierSignals.confirmEveryWrite`), asked with `askSpeech` (which has a question
for every write code) or `twinAskSpeech` when `duplicate` is also a reason. Off: today's tiers; undo, others' entries,
the bottle limits and disagreement, noisy, `may_be_question` and `duplicate` still ask. **Android gets the same meaning**
(cheap: its host reads the setting per utterance from `wakeSettings.ts`; one signal in `planWakeHeard`). iOS reads it from
the snapshot, so a change applies at the next command without a restart. The screens must make two consequences plain
(orchestrator): with the policy on, "night" (tones only) logs nothing, and neither does a phone without an offline voice
of the session language (an unheard question is never confirmed, section 3.6).

**D7. What is said, and when only tones.** Native speaks; sentences come from the core in the session language and obey
`namesWakeWord` and `endsWithConfirmWord`; native checks again (Android's `SelfWake`).

| Moment | Sound |
| --- | --- |
| Wake, then speech within 1 s | nothing (stage 2 partials show the speech; no energy gate on iOS) |
| Wake, then 1 s of empty partials | the wake tone (iPhone: only with "Beep when listening" or when no Live Activity shows, 18.10), then 5 s more for the command |
| Nothing heard, an empty command, listen-only | nothing |
| A refusal (parser, rules, a `blocked` snapshot) | refusal tone, then the reason |
| One of the two questions | the answer; from a snapshot older than 15 min, followed by `wakeCore.speech.asOfPhone` ("as far as this phone knows") |
| Tier A write (policy off) | once the append is on disk: the logged sentence, then the success tone |
| Tier B, or any write with the policy on | the question, instruction first; only after it was **spoken to its end**: the echo guard (400 ms, 1,200 ms on a wireless output), then the yes/no grammar for `confirm.listenMs` (4 s) |
| "sim" / "yes" | after the append (or removal): the logged sentence and the success tone; `checkInApp` if the queued entry to remove was drained meanwhile |
| "não", nothing, anything else | refusal tone, `notConfirmed` ("Não anotei." / "Okay, I didn't log it.") |
| A question that could not be spoken (no voice, night, a speech error, an interruption) | refusal tone; nothing appended |
| No snapshot, another account's snapshot, a full queue (100), a failed append, a core error | refusal tone, `openApp` ("Não consegui anotar agora. Abra o aplicativo." / "Sorry, I couldn't log that right now. Please open the app.") |
| "pare de ouvir" / "stop listening" | the control sentence, then stop (`voice`) |
| "pausa a escuta" / "pause listening" | `wakeCore.speech.pauseUntilOpened` (paused for the configured minutes; listening comes back when the app is opened after that), then pause (D8) |
| Night | the tones of these rows, no sentence; every question becomes a refusal tone |

Speech path: `AVSpeechSynthesizer.write(_:toBufferCallback:)` into `AVAudioPCMBuffer`s, converted to the engine's output
format and played by an `AVAudioPlayerNode` on the **same** `AVAudioEngine` that records; "spoken to its end" means every
buffer was delivered and the node reported `.dataPlayedBack`. Not `speak()` (it pauses at lock, [W21]) unless P0 shows
the opposite. Voice: `AVSpeechSynthesisVoice(language:)` of the session locale (English: the region, then any English
voice), else `speech: tones_only` (changed 2026-12-09: the best installed quality of those tags, section 18.10). Whether this works locked is device item 1.

**D8. The iOS state machine** (`LottiesWakeCore/WakeMachine.swift`: Android's `WakeMachine` without the page round trip;
pure, `now` passed in, effects out, Linux-tested). Phases keep the web's names: `waiting_page` while the core decides,
`writing` during the append; no new phase.

| Phase | Event | Next |
| --- | --- | --- |
| off | `start` with the app active: the core loads and passes `selfCheck`, `wakeData`, every grammar word found, microphone granted, engine running | starting, then listening; else stopped `core_problem`, `model_problem`, `microphone_denied` or `audio_error` |
| listening | a wake (a final result, or two agreeing partials, every word at least `confidenceMin`) | command, stage 2 from the ring buffer at the wake's end |
| command | the best result holds only wake phrases | command again (re-wake, D2) |
| command | a result with other words | waiting_page: `decide` |
| command | nothing within `command.maxMs` | listening |
| waiting_page | `ignored` | listening |
| waiting_page | `info`, `refused`, `control` | answering, then listening (or paused, or stopped `voice`) |
| waiting_page | `write` | writing (append or remove), then answering |
| waiting_page | `ask` | answering; spoken to its end: confirming; else the refusal tone and listening |
| confirming | a yes/no result, or `confirm.listenMs` plus the guard | `confirmation`; yes: `confirm` (waiting_page); else answering |
| any running | interruption began | paused `interrupted`: engine stopped, a pending question dropped (nothing appended) |
| paused `interrupted` | interruption ended with `shouldResume`, a route change, the app becoming active | `setActive(true)` and the engine: listening, or stay paused (tries counted in the status) |
| any running | media services reset | rebuild session and engine; failing: stopped `audio_error` |
| any running | a pause (app or voice) | paused `user`: microphone closed, session deactivated, `pausedUntil` = now + 30 min |
| paused `user` | Resume tapped, or the app becomes active after `pausedUntil` | listening (the app is in front, so the start is allowed); while the microphone is closed iOS suspends the app, so no timer reopens it locked |
| any running | the session limit, battery under 15 % unplugged (checked every minute), a stop by the page or by voice | stopped with that reason |
| any | the app killed or the phone restarted | at the next launch, `last-state.json` (heartbeat every 60 s) gives `lastStop` `killed` or `reboot` |

Interruptions use the iOS 16-26 API (`interruptionNotification`, route change, media services reset): T10 builds with the
release toolchain (Xcode 26.5), so the iOS 27 life-cycle notifications of 15.5 wait for the move to Xcode 27. A call,
Siri, an alarm and a non-mixable audio app all show as `interrupted` (no reliable cause before the iOS 27 API). Developer
reports say `setActive(true)` fails with `!int` in the background after a call [W19]: then listening stays paused until
Lotties is opened; the status line and `lastStop` say so, and T10 promises nothing more. A lock-screen indicator stays T11.

**D9. Isolation, models and build.** New package `code/mobile/ios/Wake/` (P2), added to `CapApp-SPM` only by
`Wake/scripts/prepare_wake_variant.py` on a CI runner, as the prototype's script does: `UIBackgroundModes` gains `audio`,
a marker key `LottiesWakeBuild`, the wake mode's microphone purpose string (en, pt-BR), the prototype's display name
"Lotties Wake"; no quick action (the mode starts in Settings). Both models are **bundled in the wake variant**, as the
prototype does (`fetch_models.py`, pinned, about 124 MB): iOS has no unzip API, a download needs a dependency or a new
archive format, and T10 goes to internal TestFlight only; `status.models` reports `ready`, `source: 'bundled'`. The core
bundle is a resource of the package. The variant's web app is built with `VITE_WAKE_WORD=true`; `.env.native` is
unchanged. `check-app.sh` gains a mode `wake` (every T10 signal present), and its `default` mode also fails on any T10
signal (the marker, a `LottiesWake*` bundle, `lotties-wake-core.js` anywhere in the app, `LottiesWake` in a binary);
`ios-compile-check.yml` and `mobile-release.yml` keep calling `default`; the release's web-bundle grep
(`lotties.wake-word.`) still holds because every new storage key keeps that prefix. In git the normal app differs only by
one `#if canImport(LottiesWake)` block in `LottiesBridgeViewController.swift`. The prototype (`WakeSpike`, its workflow
and quick action) stays until T10 passes the device checklist; a clean-up task then removes it.

**D10. Not in T10.** The guided wake test and listen-only soak on the iPhone (the web `/lab/voice` Wake word mode stays
Android-only; the prototype's native guided test remains); `listenOnly` on iOS runs the stages and counts wakes but calls
no core; the energy gate and the noisy state; Apple's recognisers; the model download; a Live Activity (T11); the iOS 27
life-cycle notifications; Android's bare re-wake (17.5).

### 17.3 Contracts

**17.3.1 TypeScript additions** (owner package in brackets).

```ts
// handsFree/wakeRules.ts [P1]
export type TierReason = /* existing */ | 'always_ask';
export interface TierSignals { /* existing */ confirmEveryWrite?: boolean }          // true: every write is tier B

// wakeWord/wakeSettings.ts [P1]
export interface WakeSettings { /* existing */ confirmEveryWrite: boolean }          // default true; absent when read = true

// handsFree/handsFreeRunner.ts [P1]
export type DrainVerdict = 'written' | 'replayed' | 'changed' | 'needs_confirmation' | 'duplicate' | 'not_allowed';
export function drainWakeEntry(db: BabyRoutineDb, entry: WakeQueueEntry,
  context: { accountKey: string; units: UnitSystem; nowMs?: number }
): Promise<{ verdict: DrainVerdict; outcome: HandsFreeOutcome | null }>;

// wakeWord/queueDrain.ts [P1]
export interface WakeQueueIo {
  readQueue(accountKey: string): Promise<unknown>;
  ackQueue(accountKey: string, ids: string[]): Promise<number>;
}
export type QueueVerdict = DrainVerdict | 'expired' | 'failed' | 'unreadable';
export function drainWakeQueue(db: BabyRoutineDb, io: WakeQueueIo, accountKey: string, units: UnitSystem
): Promise<{ written: number; listed: number; remaining: number }>;   // serialised; listed rows go to lockedResults.ts

// handsFree/wakeSnapshot.ts [P1], read-only: the file of 17.3.4
export function buildWakeSnapshot(db: BabyRoutineDb, input: {
  accountKey: string; baby: Pick<Baby, 'id' | 'role' | 'userId'> | null; consentOk: boolean;
  units: UnitSystem; confirmEveryWrite: boolean; nowMs: number;
}): Promise<WakeSnapshotFile>;

// platform/wakeWordTypes.ts [P3]
export type WakePauseReason = /* existing */ | 'interrupted';   // iOS: a call, Siri, an alarm, another app's audio
export type WakeStopReason = /* existing */ | 'core_problem';   // iOS: the core did not load, failed selfCheck, threw or hung
export type WakeErrorCode = /* existing */ | 'core_problem';
export interface WakeModelStatus { /* existing */ source?: 'download' | 'bundled' }
export interface WakeStatus { /* existing */ queue?: { count: number; oldestSpokenAt: number | null } | null }  // iOS
export interface WakeQueuePlatform {
  readonly kind: 'ios';
  writeSnapshot(accountKey: string, snapshot: WakeSnapshotFile): Promise<void>;
  readQueue(accountKey: string): Promise<unknown>;                // the queue file's JSON; the page reads it strictly
  ackQueue(accountKey: string, ids: string[]): Promise<number>;    // remaining count
  clearAccount(accountKey: string): Promise<void>;
  clearOthers(accountKey: string): Promise<void>;
  onQueue(listener: (change: { accountKey: string; count: number }) => void): () => void;
}
export type IosWakeWordPlatform = WakeWordPlatform & WakeQueuePlatform;
```

On iOS `platform/wakeWordIos.ts` [P3] implements `WakeWordPlatform` over the WebKit handler: `claim` and `answer`
resolve false, `subscribe` never delivers utterances or confirmations, `permissions().notifications` is `'granted'` (not
used), `prepareModel` resolves the bundled status, `deleteModel` stops (`opted_out`) and clears the last state without
deleting bundled files, `start` accepts `commandEngine` `auto` or `vosk` (`system` is `invalid`) and refuses a
`commandGrammar` whose version or model differs from the core's (`invalid`; native uses the core's grammar).
`wakeWordPlatform()` returns it inside the iOS app; `featureFlag.wakeWordOffered()` accepts `ios`.

**17.3.2 Bridge.** WebKit handler `lotties`, body `{method, ...}`, a reply value or an error string that starts with a
`WakeErrorCode` and ": ". A build without the package answers every `wake*` method with `unavailable: ...` (the page reads
`available: false`).

| Method | Body | Reply |
| --- | --- | --- |
| `wakeStatus` | | `WakeStatus` with `queue` |
| `wakePermissions`, `wakeRequestPermissions` | | `WakePermissions` (the second asks for the microphone) |
| `wakePrepareModel` | `language` | `WakeModelStatus`: `ready` with `source: 'bundled'`, or `absent` |
| `wakeDeleteModel` | `language?` | `"ok"` |
| `wakeStart` | `options: WakeStartOptions` | `WakeStatus` (`starting`) |
| `wakeStop` | `reason` | `WakeStatus` |
| `wakePause`, `wakeResume` | | `WakeStatus` |
| `wakeLastStop`, `wakeClearLastStop` | | `WakeLastStop` or null; `"ok"` |
| `wakeWriteSnapshot` | `accountKey`, `json` (the file text) | `"ok"`; `invalid` when the key differs from a running session's or the text is not a snapshot of that key |
| `wakeReadQueue` | `accountKey` | the queue file text (an empty envelope when none) |
| `wakeAckQueue` | `accountKey`, `ids` | the remaining count |
| `wakeClearAccount` | `accountKey` | `"ok"`: stops that key's session, deletes its folder |
| `wakeClearOthers` | `accountKey` | `"ok"`: stops another key's session, deletes every other folder |

Events: `window` `CustomEvent('lotties:wake', {detail})` sent with `callAsyncJavaScript(_:arguments:in:in:)` (no string
building); `detail` is `{type: 'state', status}` or `{type: 'queue', accountKey, count}`; the subscription drops other
accounts' statuses as `wakeWord.ts` does. They arrive only while the WebView runs, so the page also reads `wakeStatus` and
drains on mount, `visibilitychange` (visible), `pageshow` and app resume. No reply or event holds recognised text or a
sentence.

**17.3.3 Core entry points.** `globalThis.LottiesWakeCore = { version: 1, call(name: string, input: string): string }`.
`call` never throws: `{"ok":true,"value":...}` or `{"ok":false,"error":"bad_input"|"unknown_entry"|"exception"}` (no
message text). Types in `wakeWord/core/coreContract.ts` [P1]:

```ts
type Lang = 'pt-BR' | 'en';
// call('version', '{}')    -> { core: 1, snapshotFormat: 1, queueFormat: 1, bundle: string }
// call('selfCheck', '{}')  -> { ok: boolean, problems: string[] }   // fixed cases in both languages; codes only
// call('wakeData', '{"language":"pt-BR"}') -> CoreWakeData
interface CoreWakeData {
  language: Lang; locale: string;                         // default voice tag: pt-BR, en-US
  wake: { phrases: string[]; distractors: string[]; unk: '[unk]'; confidenceMin: number };
  confirm: { yes: string[]; no: string[]; listenMs: number };
  selfWake: string[];                                     // spellings and words native must never say
  timings: { commandStartWindowMs: number; toneAfterSilenceMs: number; afterToneWindowMs: number;
             commandMaxMs: number; pauseMinutes: number };
  session: { limitChoicesHours: number[]; allowUntilStopped: boolean; stopBelowBatteryPercent: number };
  commandGrammar: WakeCommandGrammar;                     // the committed JSON
  modelPin: { name: string; sha256: string; bytes: number };   // native compares it with the bundled model
  sentences: { notConfirmed: string; openApp: string; checkInApp: string };   // native's own, from the catalog
}
// call('decide', CoreDecideInput) -> CoreDecision
interface CoreDecideInput {
  language: Lang; nowMs: number; accountKey: string;
  utterance: { id: string; spokenAt: number; alternatives: string[]; confidences: (number | null)[] };
  snapshot: unknown;        // the snapshot file as parsed JSON, or null
  queue: unknown;           // the queue file as parsed JSON, or null
}
type CoreApply = { op: 'append'; entry: WakeQueueEntry } | { op: 'remove'; id: string };
type CoreDecision =
  | { kind: 'ignored' }
  | { kind: 'info'; code: string; speech: string }
  | { kind: 'refused'; code: string; speech: string }
  | { kind: 'control'; control: 'pause' | 'stop'; speech: string }
  | { kind: 'write'; code: string; apply: CoreApply; speech: string }
  | { kind: 'ask'; code: string; speech: string; pending: CorePending };
interface CorePending {     // opaque to native, memory only, handed back to `confirm`
  v: 1; id: string; language: Lang; spokenAt: number; babyId: string;
  command: HandsFreeCommand; plan: WakePlan; asked: TierReason[]; undoQueued: string | null;
}
// call('confirmation', { language, alternatives, confidences }) -> { answer: 'yes' | 'no' | 'none' }  // parseConfirmation
// call('confirm', { language, nowMs, accountKey, pending, snapshot, queue }) -> CoreDecision ('write' or 'refused')
```

`decide` checks the snapshot (format, version, `accountKey` equal to the input's, `blocked`) and the spoken moment
(`spokenMoment`), projects the queue, understands (`understandWake` with the language's config), plans (`planOnSlice` at
the spoken moment), tiers (`wakeTier` with `amountsAgree`, `statement`, `checkTwins: true`, `noisy: false` and the
snapshot's `confirmEveryWrite`) and answers. Tier A: `write` with `append` (`tier: 'A'`, `asked: []`, `confirmedAt:
null`). Tier B: `ask` (`twinAskSpeech` when `duplicate` is a reason, else `askSpeech`); an undo whose target is a queued,
unwritten entry (`queuedUndoTarget`) asks too, with `pending.undoQueued` naming it. Native calls `confirmation` with the
yes/no stage's text and, as confidence, the lowest word confidence of that result (Android's `ConfirmRules` threshold
then applies through `parseConfirmation`), and `confirm` only after a yes: it plans the same command at the same spoken
moment on the snapshot and queue **as they are now**; `samePlan` with `pending.plan` gives `write` (`append` with `tier:
'B'`, `asked`, `confirmedAt: nowMs`, which `queueEntryOf` requires within 60 s of `spokenAt`, so a later yes is `refused`;
or `remove`), else `refused` (`changed`). `code` is the outcome or refusal code (native counters only, never shown as words); `entry.id` is
the utterance id; `entry.target` is the event id the plan stops, pauses, resumes or deletes (null for a create). The core
keeps no state between calls.

**17.3.4 Files.**

```jsonc
// snapshot.json: written by the page (wakeWriteSnapshot), read by the core
{ "format": "lotties-wake-snapshot", "version": 1, "accountKey": "a<40 hex>", "writtenAt": 1764560000000,
  "confirmEveryWrite": true,
  "blocked": null,              // or "no_baby", "role_cannot_log", "consent_required" (then "slice": null)
  "slice": { /* PlanningSlice version 1, with "account" and "last.account" = the account key */ } }

// queue.json: written by native only (appends from the core's output, removals, acknowledgements)
{ "format": "lotties-wake-queue", "version": 1, "accountKey": "a<40 hex>",
  "entries": [ { "id": "<uuid, lower case>", "account": "a<40 hex>", "babyId": "...", "spokenAt": 1764561000000,
                 "command": { "kind": "sleep_start" }, "tier": "B", "asked": ["may_be_question", "always_ask"],
                 "confirmedAt": 1764561006000, "preOutcome": "sleep_started", "target": null,
                 "told": "<64 hex>" } ] }

// last-state.json: native only, times and codes
{ "format": "lotties-wake-last-state", "version": 1, "running": true, "sessionId": "...", "accountKey": "a<40 hex>",
  "startedAt": 0, "beatAt": 0, "uptimeAtBeat": 0.0, "stoppedAt": null, "reason": null }
```

`queueEntryOf` [P1] reads exactly these members (T1's reader gains `asked` and `target`; `account` is compared with the
account key); `planningSliceOf` and `wakeSnapshotOf` [P1] read the snapshot as strictly. Native appends only an object the
core returned whose `id` equals the utterance id, keeps at most 100 entries (a full queue is a refusal), and never
interprets `command`.

**17.3.5 Vector file** (CI only, never committed): `{"format": "lotties-wake-core-vectors", "version": 1,
"bundleSha256": "...", "tz": "UTC", "cases": [{"name": "decide", "input": "<json>", "output": "<json>"}]}`; the Swift
test fails when `bundleSha256` is not the bundle it loads.

### 17.4 Work packages

| Package | Owns (no file in two packages) | Tier | Depends on | Order |
| --- | --- | --- | --- | --- |
| **P0** Early device probe on the prototype | `code/mobile/ios/WakeSpike/Sources/LottiesWakeSpike/**`, `code/mobile/ios/WakeSpike/LottiesWakeSpikeCore/**`, `docs/IPHONE-WAKE-TEST.md` | savvy-medium | none | first, in parallel with P1 |
| **P1** Shared TypeScript: core bundle, policy, grammar, drain | `code/web/src/handsFree/{wakeRules,wakeQueue,planningSlice,handsFreeRunner,commandGrammar}.ts` and their tests, `commandGrammar.json`, `commandGrammar.en.json`, `handsFree/wakeSnapshot.ts` (new), `handsFree/onlyWriter.test.ts`, `code/web/src/test/handsFreeContexts.ts`, `code/web/src/wakeWord/{wakeSpeech,wakeHost,wakeSettings}.ts` and their tests, `wakeWord/{pageSpeechText,queueDrain,lockedResults}.ts` (new) and tests, `wakeWord/core/**` (new), `code/web/src/i18n/{catalogEn,catalogPtBR}.ts`, `i18n/locales/{en,pt-BR}/wakeCore.json` (new), `code/web/vite.wake-core.config.ts` and `tsconfig.wake-core.json` (new), `code/web/package.json` (scripts only), the root `.gitignore` (`dist-wake-core/`) | savvy-careful | none | first, in parallel with P0 |
| **P2** iOS native package and wake variant | `code/mobile/ios/Wake/**` (new), `code/mobile/ios/App/App/LottiesBridgeViewController.swift`, `code/mobile/ios/WakeSpike/scripts/check-app.sh`, `.github/workflows/ios-wake.yml` (new) | savvy-heavy | the contracts of 17.3; P1 for the vector job to pass; P0 device item 1 for `Speaker` | its pure core may start at once; `Speaker` after P0's answer; merges after P1 |
| **P3** Page side on iOS, settings, sign-out | `code/web/src/platform/{wakeWordTypes,wakeWord}.ts`, `platform/wakeWordIos.ts` (new) and the platform tests, `code/web/src/wakeWord/{featureFlag,wakeController,useWakeController,HandsFreeWakeHost,WakeWordSetting,WakeExplainer,WakeModelPanel,WakeStatusLine,wakeStateText,wakeSignOut,fakeWakePlatform,WakeLab}` and their tests, `wakeWord/wakeWordSwitch.test.tsx`, `wakeWord/{iosQueueHost.ts,LockedResults.tsx}` (new), `code/web/src/session/useSignOut.ts`, `code/web/src/auth/useEndedSessionUnsynced.ts`, `i18n/locales/{en,pt-BR}/wakeWord.json` | savvy-careful | P1 | after P1 |
| **P4** Privacy, voice guide, docs | `code/web/src/legal/{privacy.en,privacy.pt-BR,dataFlows}.ts`, `legal/dataFlows.test.ts`, `legal/consentVersions.json`, `code/api/src/Lotties.Domain/Consents/ConsentVersions.cs` and the test that pins it, `docs/design/33-privacy-audit.md`, `docs/VOICE-COMMANDS.md`, `code/web/src/assistants/voiceCommands.ts` and `voiceCommands.test.ts`, `i18n/locales/{en,pt-BR}/voiceCommands.json`, `docs/design/51-wake-word.md`, `docs/agents/filemap.md`, `docs/IPHONE-WAKE-LOGGING-TEST.md` (new) | savvy-medium | P1, P2, P3 as built | last |

**P0. Early device probe (before the full build): yes.** Small, on the prototype that already builds, logs, reports and
uploads, and its first answer decides P2's `Speaker` and whether the default policy can log anything locked. Contents: (a)
a switch on the prototype's screen (its plain list, 15.3) "after each wake, speak and ask": after every wake in free
listening, a fixed sentence per language through `AVSpeechSynthesizer.write` into the recording engine (D7), or through
`speak()` when a second switch says so (the control), then a 4 s yes/no Vosk window (the config's yes and no words,
distractors, echo guard 400/1,200 ms, confidence = the lowest word confidence) whose answer is logged; (b) `set_words` and
the patient endpointer on the command recogniser in free listening; (c) a JavaScriptCore probe at every heartbeat (a
fixed script: a loop and a JSON round trip; its time and success); (d) at start, the number and quality of offline voices
for pt-BR and English. New log codes, times and codes only as 15.3: `probe_speech` (`write` or `speak`; `full`, `cut`,
`failed` or `no_voice`; ms; screen locked; app state; wireless route), `probe_confirm` (`yes`, `no` or `none`;
confidence; guard ms), `probe_js` (ms, ok), `probe_voices`. Recognised text only under the existing switch. Acceptance:
`ios-wake-spike.yml` green (the Linux core tests cover the new pure helpers: yes/no reading, echo-guard timing),
`check-app.sh prototype` passes, normal builds unchanged; owner steps in Portuguese in `docs/IPHONE-WAKE-TEST.md`;
upload only with the owner's approval (15.6). Answers device items 1 to 6.

**P1. Shared TypeScript.** D2's grammar, D3's core and bundle, D5's drain (runner entry, `queueDrain.ts`,
`lockedResults.ts`, the drained list, the shared "would write" predicate), D6 (rules, settings, the Android host), the
types and readers of 17.3, the `wakeCore.speech` sentences (`notConfirmed`, `openApp`, `checkInApp`, `asOfPhone`,
`pauseUntilOpened`, both languages, under `wakeSpeech.test.ts`'s rules: no wake word, no confirm word ending a question,
no names, facts only). Tests: the bundle test (D3), the speech backend parity, the slice guard extended to 24 h after
the snapshot with no other writer, every drain verdict on a real store (`fake-indexeddb`: written; replayed after a crash
between write and acknowledgement; changed; needs_confirmation; duplicate against `asked`; not_allowed; expired; failed
after three throws; unreadable), undo of a queued entry and of a written one, the undo slot never moved back, order by
spoken moment, `onlyWriter.test.ts` (the drain is the runner's third caller and only `queueDrain.ts` calls it), the
Android host with the policy on (every write asked, the duplicate question kept) and off (existing tests unchanged),
D2's grammar test. Acceptance: `npm --prefix code/web run lint`, `test`, `build` and `build:wake-core` pass;
`wake-model-check.yml` passes on the pull request with the new grammar words.

**P2. iOS native.** `Wake/Package.swift` (`LottiesWake`: AVFoundation, Vosk, bridge; `LottiesWakeJS`: the JavaScriptCore
host, macOS and iOS; `CVosk` and `libvosk` as the prototype; local dependency `LottiesWakeCore`);
`Wake/LottiesWakeCore/` (Foundation only, Linux: `WakeMachine`, `EchoGuard`, `ConfirmWindow`, `SelfWake`, `ReWake`,
`WakeMatcher`/`WakeDebounce`/`RingBuffer`/`VoskResults` copied from the prototype with their tests, `QueueFile` (append,
remove, acknowledge, cap, atomic rename, one lock), `LastState`, `SessionRules`, `WakeWire` (the status JSON));
`Wake/Sources/LottiesWakeJS/WakeCoreHost.swift`; `Wake/Sources/LottiesWake/` (`WakeService` (a session's owner),
`AudioPipeline` (session, engine, converter, tap, player node), `VoskStages` (spotter; command: patient, words, 3
alternatives; yes/no), `Speaker` (D7), `Interruptions`, `WakeFiles` (paths, protection, backup exclusion), `WakeBridge`
(17.3.2, events), `Meters`); `Wake/scripts/prepare_wake_variant.py` (reuses `WakeSpike/vosk/build-vosk-ios.sh` and
`WakeSpike/scripts/fetch_models.py` by path); `Wake/.gitignore`. Workflow `ios-wake.yml`, by hand and on pull requests
touching `code/mobile/ios/Wake/**`, the bridge file, `check-app.sh`, `code/web/src/wakeWord/core/**` or
`code/web/src/handsFree/**`: `vosk` (the prototype's script and cache key), `models`, `core` (`swift test` of
`LottiesWakeCore` on Linux), `js` (macOS: `npm ci`, `build:wake-core`, the vector writer in both time zones, `swift test`
of `LottiesWakeJS`, `xcodebuild test` of it on an iOS simulator), `variant` (web build with `VITE_WAKE_WORD=true`, `cap
sync`, prepare, unsigned build, `check-app.sh wake`, and `check-app.sh default` must fail on it), and the TestFlight
upload only by hand with the owner's approval (15.6's job, same app id). Guards: a source test (no `print`, `NSLog`,
`os_log`, `Logger` or `URLSession` in the package; files only in `WakeFiles`'s folder); the machine appends only a core
`write`; a confirmation without a fully spoken question is `none`. Acceptance: every job green; the iOS compile check and
the release's `check-app.sh default` unchanged on a normal build.

**P3. Page side.** `wakeWordIos.ts` (17.3.1 and 17.3.2, error mapping, events filtered by account); `iosQueueHost.ts`
(D4's snapshot triggers, drain triggers, `settleWakeQueue()` for sign-out); `HandsFreeWakeHost.tsx` mounts it on iOS;
`WakeController` and the settings on iOS (no notifications row, no model download or delete, no battery guide; texts for
the `interrupted` pause and the `core_problem` stop; a `user` pause resumes when the app opens after `pausedUntil`); the
policy switch on both platforms (default on, D6's consequences visible); the list (`LockedResults.tsx` over
`lockedResults.ts`); `WakeLab` hidden on iOS; sign-out drains first (D4); `wakeWordSwitch.test.tsx` covers every new
lazy reach (flag off: nothing in the static graph). The visual direction for the new or changed screens comes in P3's
brief from the orchestrator; P3 stops and reports if the brief leaves one open. Tests: a fake WebKit handler (every
method, `unavailable`, error codes, another account's events dropped), snapshot triggers and the account-key mapping,
drain on event and visibility, the sign-out and account-switch order, the setting's default, axe on the new screens
(light, dark, night; en, pt-BR). Acceptance: lint, test, build; a flag-off build unchanged.

**P4. Privacy and docs.** 17.1.4; `docs/VOICE-COMMANDS.md` and the catalog: the Wake word tab names the iPhone
(unverified until the checklist runs) and the "acaba de dormir" / "she just fell asleep" phrasings as asked first
(`voiceCommands.test.ts`); as-built notes under this section; `docs/agents/filemap.md` for every new file of P0 to P3; the
owner's T10 guide in Portuguese (`docs/IPHONE-WAKE-LOGGING-TEST.md`: install, the checklist below, the way back to the
normal build as 15.6). A CLAUDE.md line on the iOS queue (parsed commands only, snapshot outside the App Group, drained
through the runner) is proposed in P4's report for the orchestrator to apply. Acceptance: `dataFlows.test.ts`, the
consent version tests (web and API), `voiceCommands.test.ts`, lint.

**Device checklist (owner, in this order; the first is the riskiest unknown).** P0 build:
1. Locked 5 min, then 1 h: after each wake the sentence through `write` (and `speak()` as control) is heard to its end;
   also with music from another app playing and with AirPods.
2. Right after the sentence, locked: "sim", "não", silence and the TV give the right logged answer; the phone never
   answers its own sentence (speaker and AirPods).
3. Locked, while listening and during the question: an incoming call (declined, answered), Siri, an alarm or timer, a
   non-mixable audio app. Does listening come back by itself; if not, when Lotties is opened?
4. The offline voices for pt-BR and English on the phone.
5. The JavaScriptCore probe after 1 h locked.
6. Battery per hour with a sentence after each wake.

T10 build:

7. Locked: "lótis, acaba de dormir", question, "sim", "anotado"; after unlocking the sleep start is in the log at the
   spoken moment, "Added by Hands-free", and it syncs.
8. Policy off, locked: "lótis, mamadeira de 120" is logged without a question; "lótis, dormiu" still asks.
9. Locked: "lótis, fralda de xixi", then "lótis, desfazer", "sim": after unlocking nothing was written.
10. Another phone stops the running sleep; then, locked, "lótis, acordou", "sim": after unlocking nothing is written and
    the command is in the "Said while the phone was locked" list.
11. "lótis", 2 s of silence, "lótis, fralda de xixi": one diaper, no refusal.
12. The guided test's 10 command prompts said for real, locked: how many exact with the patient endpointer.
13. Lotties swiped away with queued commands, then opened: they are written; the state line says listening stopped.
14. Sign-out right after a locked command: it is pushed or counted in the warning; no wake files remain.
15. "lótis, pausa a escuta" locked: the microphone indicator goes off; opening Lotties after 30 min resumes listening.
16. A 2 h limit, locked: it stops on time.
17. A night with the TV on and the policy on: nothing written that nobody asked for.
18. Back to the normal TestFlight build (15.6): data intact.

### 17.6 As built (P1, 2026-12-01; fix round 1)

Shared TypeScript of 17.4 P1, on `feat/ios-wake-p1`. What differs from or adds to 17.2 and 17.3:

- **Queue entry, strict.** Every member of 17.3.4 is required. Tier A: `asked: []`, `confirmedAt: null`; tier B:
  `asked` non-empty (known `TierReason`s, each once) and a `confirmedAt` within 60 s. New member **`told`**: the
  SHA-256 hex (64 digits), in canonical JSON (members sorted, the family's words and `formula_name` left out;
  `wakeQueue.ts` `toldOf(plan, events)`, pure SHA-256 of `session/sha256.ts`, no `TextEncoder`), of what was said (the
  whole outcome: every spoken sentence is made from it), what each write does (a create with its whole payload; a
  stop, pause or resume with its target, `endedAt` or `updatedVia`, and only the payload members it adds, changes
  (new value) or removes, compared with the target as stored; a delete with its target) and how the undo slot moves
  (fix round 2: never the untouched rest of an existing entry, so another phone's place, note or unread kind never
  blocks "acordou", and the write keeps them; what the command derives from the stored payload, pause times, seconds,
  sides, stays covered because it changes members; an undo of an edited entry is refused by the undo rules). The core
  fills it at speak time (and after a "sim"); the drain writes only when the plan on the real data has the same
  fingerprint, so nothing is written that the person was not told (a side, a sleep kind, a formula, a timed bottle, a
  length, a paused time...). The predicate stays one (`drainCheck`), shared by the drain and `projectQueue`; it never
  reads the policy. Only codes, numbers, ids and times enter the fingerprint; the file holds only its hex.
- **Readers.** `wakeSnapshotOf`, `wakeQueueFileOf`, the file types and `toldOf` are in `handsFree/wakeQueue.ts`,
  `planningSliceOf` in `planningSlice.ts`: `handsFree/wakeSnapshot.ts` (`buildWakeSnapshot`) reads the store, so the
  core cannot import it. The slice now also keeps entries of the rule kinds created in the last 2 minutes (the repeat
  check) and copies entry and type members explicitly (the reader refuses any other).
- **Signatures.** `buildWakeSnapshot` input takes an optional `timeBottles` (default: this device's setting, as the
  drain reads it); `drainWakeQueue` takes an optional `{ now }` and resolves `{written, listed, remaining}`;
  `WakeQueueIo.readQueue` may resolve the file's text or its parsed JSON; a file that is not this account's queue is
  not read, written or acknowledged (zeros). `drainWakeEntry` gives `changed` for a spoken moment more than 5 minutes
  ahead of the page's clock, and decides `expired` itself (`maxAgeMs`, 48 h from the drain) only after its replay
  checks, so an entry written before is never listed as expired. Not done (it could hide a command that was really not
  written): recognising a stop, pause, resume or undo written before a crash once the person has edited its target
  again (it is listed `changed`; never written twice). The drain's inputs are the snapshot's: the same reads (events, types, formulas, "Time
  bottle feedings", the undo slot); units never change a plan.
- **Rows.** Rows are stored before the acknowledgement; a written or replayed id removes any earlier row of its own
  (an acknowledgement that failed); one row per id.
- **Core (17.3.3).** `refused.code` is the outcome code, the parser's reason for `not_understood`, or one of
  `no_snapshot`, `queue_unreadable`, `consent_required`, `no_baby`, `role_cannot_log`, `clock`, `changed`, `late`,
  `drained`. A bare wake word (parser reason `empty`) is `ignored`. `confirm` also refuses (`changed`) when a repeat
  appeared after the question. The core reads the utterance id in lower case and returns it so: native makes its
  UUIDs lower case (Swift's `uuidString` is upper case). `version.bundle` is the build's commit (or
  `LOTTIES_WAKE_CORE_ID`), `source` outside the bundle. `CoreWakeData.modelPin.sha256` is `string | null` as the pin.
- **Undo against the drain (P2, P3).** `decide` and `confirm` take an optional `inFlight: string[]`: the ids the last
  `wakeReadQueue` reply handed to the page and that are not acknowledged yet. Native keeps that set under the same
  lock as its queue file (a new read replaces it, an acknowledgement removes its ids), passes it on every `decide` and
  `confirm`, and never applies `remove` to an id in it (refusal tone and `checkInApp`). The core never returns such a
  `remove`: an undo of an in-flight entry is asked and appended as an undo entry (target = that id), which the next
  drain applies after the entry is written (or lists, if it was not); a question asked before the drain took the entry
  and confirmed after is refused (`drained`, `checkInApp`). The drain guarantees: it writes an entry only after reading
  it, acknowledges it only after the write and the record, and never writes an id twice.
- **Guards.** `wakeCore.types.test.ts` runs `tsc -p tsconfig.wake-core.json` under `npm test`; the vm context also
  removes what iOS 16 lacks (iterator helpers, `Iterator`, Set algebra, `Object.groupBy`, `Map.groupBy`,
  `Promise.withResolvers`, `Array.fromAsync`, `isWellFormed`), and the scan catches iterator helper chains. The vector
  file holds a subset of the compared cases (about 5,600, 55 MB): every vector on every log with one units/policy pair
  each, every corpus sentence bare and after one wake form, the first sentences after every form, and every queue,
  blocked, confirm and data case.
- **Outside P1's files** (kept minimal): the pure parts of `now/nursing.ts` and `presets/status.ts` moved to
  `now/nursingFacts.ts` and `presets/sleepKind.ts` (re-exported); `handsFreeRules.ts` sorts by code point;
  `units/system.ts` reads `navigator` through `globalThis`; `session/sha256.ts` encodes UTF-8 itself; `tapRules.ts`
  decides `always_ask` (never reached) and `tapPipeline.test.ts` lists it; `eslint.config.js` ignores
  `dist-wake-core`.

### 17.7 As built (P2, iOS native, 2026-12-01)

On `feat/ios-wake-p2`, merged into `feat/ios-wake-t10`. **No Swift of T10 has compiled or run yet**: every line below is
the code as written and its tests as written, UNVERIFIED until `ios-wake.yml` runs green and the device checklist (17.4,
items 7 to 18) runs.

- **Packages.** `code/mobile/ios/Wake/Package.swift`: library `LottiesWake` (iOS 15). `Wake/LottiesWakeCore/`
  (Foundation only, Linux-tested: the state machine, guards, `ConfirmSequence`, `ReWake`, the queue file rules, the last
  state, the status JSON). `Wake/LottiesWakeJS/`: the JavaScriptCore host, a separate local package (macOS and iOS
  tests). `Wake/Sources/LottiesWake/`: `WakeService` (a session's owner), `WakeBridge` (17.3.2 and its events),
  `AudioPipeline`, `VoskStages`, `Speaker`, `Interruptions`, `Meters`, `WakeFiles`, `WakeBundle`; `Sources/CVosk` as
  the prototype. `Wake/scripts/prepare_wake_variant.py` adds the package to the app on a CI runner;
  `.github/workflows/ios-wake.yml` (jobs `vosk`, `models`, `core`, `js`, `variant`; the TestFlight upload stays by hand
  with the owner's approval); `WakeSpike/scripts/check-app.sh` gained the `wake` mode.
- **D7 changed: the "answer now" cue.** The question is spoken to its end (`.dataPlayedBack`), then the echo guard (400
  ms), then a short cue (two 60 ms blips at 1,320 Hz) played through the recording engine; once the cue is reported
  played back, 150 ms more audio is discarded, then the 4 s yes/no window opens. A result whose first word starts within
  150 ms of the opening counts as `none` (nobody answers a cue that fast; no sound level is used). The cue and its guard
  never reach the yes/no recogniser or the spotter. The 0.6 yes threshold is unchanged. The whole confirming phase times
  out at 10,820 ms. The person therefore hears: the question, a double beep, and answers after it (the owner's guide and
  the screens say "answer after the beep").
- **Wake and command timing.** Stage 2 starts at once on the ring buffer from the wake's end; 1 s without a partial gives
  the wake tone and then 5 s for the command; the command's deadline is its speech start plus `commandMaxMs`, then a
  forced final with 2 s of grace. A re-wake (D2) at most twice per wake, and the restart point must move forward at least
  200 ms.
- **Pause and interruptions.** A pause is honoured in any running phase, `starting` included. A resume that fails stays
  paused `interrupted` with `resumeTries` counted in the status (the page ignores `resumeTries`).
- **Core host.** One `JSContext` per session on its own queue; `console` is deleted before the bundle loads; a call over 2
  s or an exception stops the session with `core_problem` (fail closed).
- **Queue.** The core's entry is appended as the raw JSON text it returned, never re-encoded; at most 100 entries; the
  in-flight set (17.6, undo against the drain) is kept under the same lock as the queue file; a queue file that cannot be
  read is never taken for an empty queue (no append, refusal); last-state writes, deletes and reads go through the same
  file queue; the account clean-up deletes only account folders.
- **Files.** Atomic writes, `completeUntilFirstUserAuthentication`, excluded from backup, under `Application
  Support/LottiesWake`. `wakeClearAccount` stops that key's session with `signed_out`; `wakeClearOthers` stops another
  key's session with `account_switch`.
- **Purpose string.** The variant's microphone purpose strings (en, pt-BR) say what the code does (P2 fix 4).

### 17.8 As built (P3, page side, 2026-12-01)

On `feat/ios-wake-p3`, merged into `feat/ios-wake-t10`. Lint, tests and build ran on the page; nothing on a device.

- **Platform.** `platform/wakeWordIos.ts` implements 17.3.1 over the WebKit handler (error codes mapped, events of
  other accounts dropped).
- **Queue host.** `wakeWord/iosQueueHost.ts`, owned by `wakeController.ts`: the snapshot (300 ms debounce; at once when
  hidden), the drain on a `queue` event while visible, on `visibilitychange`, `pageshow` and app resume, only with a
  current core consent. `settleWakeQueue()` at sign-out stops listening first, waits for a drain in flight, drains
  afresh, and only then are the unsynced changes counted. `closeWakeAccount` / `reopenWakeAccount` block a snapshot
  write that would land after `wakeClearAccount`.
- **Decisions taken in P3.** (M3) `clearOthers` runs at **every** mount, not only at an account switch. Sign-out and the
  sign-out dialog stop listening (`settleWakeQueue()` stops the session with `user`, a quiet stop, before its drain), so
  nothing is queued after the last drain. A
  lost consent and an expired token stop listening: `HandsFreeWakeHost` stops with `consent_required` or `signed_out`
  when the shell goes away for those reasons; the files stay until the same account signs in again (17.2 D4 "Consent
  lost"). `consent/consentStatusStore.ts` and two layout effects in `ConsentProvider.tsx` were added **outside P3's
  row** so the host can read the consent state when the shell unmounts.
- **Screens.** The list `wakeWord/LockedResultsList.tsx` (17.4 called it `LockedResults.tsx`), titled "Comandos de voz
  não anotados" / "Voice commands not logged"; the policy switch "Perguntar antes de anotar" / "Ask before logging"
  (both platforms, default on; on iOS its description says to answer after the beep; with night tones and the switch
  on, a warning says nothing is logged); `WakeLab` and the listen-only switch hidden on iOS; the explainer's iPhone
  points (`wakeWord.explainer.pointsIos.*`).

### 17.9 As built (P4, privacy and docs, 2026-12-01)

- **Policy 22, minor** (consent entry `2026-12-01.1`, in `consentVersions.json` and `ConsentVersions.cs`): the hands-free
  row, the microphone note, retention and device storage describe the iPhone mode; the sentence on which commands ask
  now names "Ask before logging" (both platforms). The owner may want this entry material (design 33 section 24.1).
- **`dataFlows.ts`**: a separate on-device flow `wakeWordIphone` (`platforms: ['ios']`, microphone only, `modelFrom:
  'insideApp'`, `derivedText: 'memoryOnly'`, `queuedCommands: 'deviceUntilApplied'`) rather than `platforms: ['android',
  'ios']` on `wakeWord` as 17.1.4 planned: the two differ in permissions, model source, stored data and tests, and one
  entry could not state both truthfully. `dataFlows.test.ts` pins its words in both languages.
- **Audit**: design 33 section 24.1. **Voice guide**: the Wake word tab names the iPhone, unverified, and the "acaba de
  dormir" / "she just fell asleep" phrasings, asked first. **Owner guide**: `docs/IPHONE-WAKE-LOGGING-TEST.md`.

### 17.10 Check by entry: was it logged right? (design, 2026-12-01)

Owner idea (2026-12-01, after the 63.4 report): let the person say, in the app, whether each voice entry was right, and
if not, what it should have been; the answers measure the mode in real use. The guided tests measure what was said in a
test; this measures what was logged at home, with a sleeping baby, noise and calls.

**Not in this section:** turning the mode on by default (a separate owner decision: it needs a new policy version, the
consent entry, and the stores' microphone and data forms, 3.2 and 7), anything sent to a server, and any automatic
change of thresholds from the answers.

**Which entries.** Those the hands-free mode created (`via: handsfree`): wake word entries on Android and iPhone, and
tap-and-speak. Not Alexa, Siri or MCP entries.

**Where the person checks.**
- *Entry sheet* (editable and read-only): for such an entry made in the last 7 days, a quiet row "Was this logged right?"
  with **Right** and **Wrong**. Right records the verdict. Wrong asks "What should it have been?" with the four entry
  kinds (`bottle`, `nursing`, `sleep`, `diaper`) and "Nothing, I did not ask for this" (a false wake); the person then
  edits or deletes the entry with the normal controls (the correction itself is not recorded as text). A third choice,
  "Right kind, a value is wrong", records `wrong_value` and opens the normal editor.
- *Settings > Voice assistants > Hands-free* (the wake word settings on a phone with the mode): "Voice entries to check"
  lists unchecked entries of the last 7 days (kind, time, no words), one tap opens the sheet. The count shows as a badge.
- A person never has to check; unchecked is a result too.

**Automatic signals (no tap).** The hands-free undo (60 min) records `undone`. A person's delete of a voice entry within
24 h records `deleted`, and an edit of a value within 24 h records `edited`. These are weaker than a tap: a tap on the
same entry replaces them. Not editing is never counted as right.

**What a row holds (and never holds).** `eventId` (local dedupe only), `source` (`wake` | `tap`), `platform`, `language`,
`entry` (kind written), `asked` (`yes` | `no` | `none`: whether a spoken "sim" was asked and answered), `verdict`
(`right` | `wrong_kind` | `wrong_value` | `not_requested` | `undone` | `deleted` | `edited`), `meant` (one of the four
kinds, only for `wrong_kind`), `spokenAt`, `loggedAt` (when the row was made: a delete or an edit counts within 24 h of the later of the two), `checkedAt`. Never: words said or heard, values (amounts, times, durations),
notes, baby id or name, person names, audio, confidence, device identifiers. A closed set per field; anything else is
dropped on read (as `lastWrite.ts` does).

**The missed case.** Wake attempts that logged nothing leave no entry to check. The wake status line and the Settings page
get "I spoke and nothing happened": one tap adds a `missed` row (platform, language, time, `source: wake`; whether the
screen was locked is not stored). No text, no audio.

**Storage.** Per account on the device, next to the undo slot (`settings/`), at most 500 rows (oldest dropped), never
synced, never in the baby backup, never sent on its own. Cleared at sign-out, at an account switch and by a "Clear
results" button; not at opt-out (the person may still want to share). Account deletion clears it with the other local
data.

**What leaves the device, and when.** Only when the person taps "Share results": a text report through the system share
sheet, as the wake report does. It holds counts per source and kind (checked, right, wrong kind, wrong value, not
requested, unchecked, undone, deleted, edited, missed) and the rows without `eventId`. Reading it: *check rate* =
checked / total; *right rate among checked* = right / (right + wrong_kind + wrong_value + not_requested); the report
prints both with the sentence that people may check errors more than successes, and never calls the mode accurate.

**Privacy.** A new kind of data stored on the device (policy sentence, `dataFlows.ts` on-device entry, audit 33), and a
share that is the person's own action. No new third party, no server. Never claims the app learns from the answers.

**Work packages (this section).** V1 core: model, storage, hooks, tests. V2 entry sheet row and flows. V3 settings list,
missed button, report and share. V4 policy, audit, docs. N1 (separate, native): a counter of audio fed to the spotter,
shown in the wake status and the report, so a spotter that went deaf after an interruption (63.4, attempts 16 and 17) is
visible; the audio-session mode (`default` or `measurement`) as a build-time test option; and the two open P2 items
(an entry appended during an interruption is not announced; the page ignores `resumeTries`).

### 17.5 Risks and owner question

Risks:
- **Speech while locked** (D7, device item 1): if `write` also stops at lock, no question can be heard locked, and with
  the default policy nothing is logged locked (O1).
- **Interruptions** may leave listening paused until Lotties is opened (D8); with no lock-screen indicator (T11) the
  person notices it by the missing microphone indicator or the next time she opens the app.
- **Staleness**: while locked the snapshot does not see another phone's entries (no sync without the page). An answer or
  a tier can be wrong at speak time; the drain plans again and lists every difference; the two questions say "as far as
  this phone knows" after 15 min. A command confirmed by voice can still not be written; the list shows it.
- **Another account's undrained queue is deleted unread** at an account switch without a sign-out of the first (D4);
  rare, since switching normally signs out, which drains.
- **No energy gate and no noisy state on iOS** (D10): more TV wakes than Android; the default policy and the drain's
  checks limit false writes; no soak on iOS yet.
- **Night tones with the default policy log nothing** (D6); the screens must say it.
- **JavaScriptCore differences** (regex, time zone): caught by the vm guard and the macOS and simulator vector runs; the
  phone's `selfCheck` fails closed.
- **Memory**: Vosk (about 300 MB at run time) and a JSContext in a background app; the prototype ran 10 h 40 min
  without being ended; an end shows as `killed`.
- **Android's bare re-wake**: a second "lótis" inside Android's command window still ends as "not understood"; a small
  follow-up in `WakeMachine.kt` once iOS proves the rule (not in T10).
- **App Review 2.5.4** (3.2) stays unanswered: T10 is internal TestFlight only. **Native code without a Mac**: every
  Swift try is a CI run; P2 is the heavy package.

Owner question (the only real blocker, and only if P0 fails):
- **O1. No sentence can be spoken while locked** (device item 1 fails for `write` and `speak()`). Options: (a)
  pre-render at session start, in the foreground, the sentences without numbers and the number words, and ask locked only
  what can be said with them; (b) while locked, write only tier A commands with tones and no question, which needs the
  policy off; (c) no logging while locked (listening only in the foreground). **Recommendation: (a)** if P0 shows that
  pre-rendered buffers play locked; else **(c)**, because (b) writes values nobody heard repeated back.

Gates, not questions: each TestFlight upload (P0, then T10) needs the owner's approval (15.6: it replaces the installed
Lotties); the policy version (22, or 21 in place) depends on whether 21 is live, which the orchestrator checks.

### 17.11 As built: the wake cycle log and the iPhone wake report (build 63.5 follow-up, 2026-12-04)

**Why.** On build 63.5 (iPhone, pt-BR) the owner said "lótis", heard the beep, said a command, and nothing was logged
and nothing explained why. The iPhone had no shareable wake report (the `/lab/voice` wake mode is Android only) and the
diagnostic line covered stage 1 only, and only while a session ran.

**Owner decision (2026-12-04).** In the wake test build only (`VITE_WAKE_WORD` and the `LottiesWake` package, which store
builds refuse), the phone records **what the recognisers heard** after each wake, on the device only, never audio. No
privacy policy change now: only the owner and his wife use this TestFlight build. **Before any store build or a merge
of this to main, the privacy policy (design 33 section 24.1, `legal/dataFlows.ts` `wakeWordIphone`) must name it**:
text heard after each wake (up to 20 cycles, 24 h) kept on the phone and in a report the person shares.

**Cycle log (native).** `LottiesWakeCore/WakeCycle.swift`: `WakeMachine` feeds a `CycleRecorder` at every transition
(never an effect: the machine's effects and their tests are unchanged) and hands each ended cycle out with
`takeEndedCycles()`. One record per wake: wake time (spoken moment), when it was reported, spelling, confidence,
final/partial, `screenLocked`, `listenOnly`, night, voice; a trail of steps with ms after the wake (`wake`, `unk`,
`tone`, `speech`, `rewake`, `result`, `empty`, `decided`, `question`, `write`, `written`, `said`/`not_said`, `cue`,
`answer`, `answer_read`, `confirm_decided`, `confirm_timeout`, `end`); whether the wake tone played; the speech start
(`none`, `unk_only`, `words`); stage 2's n-best text and its end (`text`, `empty`, `nothing`), re-wakes; the core's
decision (kind and code) and the one after a "yes"; the question (`spoken`, `cut`, `unheard`); the cue (`played`,
`failed`); the answer as the yes/no recogniser gave it, the core's reading, ms from the window's opening to the first
counted word, and words dropped as too soon after the beep; the outcome and its code (`queued`, `removed`, `refused`,
`ignored`, `info`, `control`, `not_confirmed`, `question_cut`, `question_unheard` night/no_voice, `sentence_refused`,
`nothing_heard`, `silent_return`, `listen_only`, `core_error` unreadable/unexpected, `core_timeout`, `write_failed`,
`write_timeout`, `drained`, `interrupted`, `paused`, `stopped` with the stop reason, e.g. `core_problem`). Never a
sentence the phone said, never audio.

**Storage choice: native, `Application Support/LottiesWake/<accountKey>/cycles.json`** (WakeFiles: atomic,
`completeUntilFirstUserAuthentication`, excluded from backup), written by `WakeService` on its file queue at each
cycle's end, every 60 s and at the stop, with the session's last diagnostic (`SavedDiagnostic`: F1 counters, the
spotter's numbers, audio mode, last wake). Why native and not web storage: the cycles happen while the phone is locked
and the WebView is suspended, and the app may be closed before the page runs again; native already owns a per-account
folder that is deleted at sign-out and opt-out (`wakeClearAccount`) and at an account switch (`wakeClearOthers`), so the
log goes with it without a new clean-up path. `CycleLog` keeps the last 20 cycles and nothing that ended more than 24 h
ago (also pruned on read). `session/deviceState.ts` `clearAccountDeviceState` also deletes every account's log
(`wakeClearCycles`, through `wakeWord/wakeSignOut.ts` `clearWakeCycles`). Bridge: `wakeCycles {accountKey}` returns the
pruned file text (the only reply that holds heard text; never in an event), `wakeClearCycles`.

**F1 counters.** `CycleCounters` (codes and counts) go in `status.diagnostic.cycles`: `wakes`, `stage2_began`,
`wake_tone`, `speech_words`, `partial_unk_only`, `result_text`, `result_empty`, `rewake`, `nothing_heard`,
`listen_only`, `decide_*` (ignored, info, refused, control, write, ask, unreadable), `core_timeout`, `core_failure`,
`question_spoken`, `question_cut`, `question_unheard`, `cue_played`, `cue_failed`, `answer_yes`, `answer_no`,
`answer_none`, `queued`, `not_confirmed`, `write_failed`, `silent_return`, `interrupted`. The report prints them, and
now also `status.lastWake` (with `screenLocked`).

**iPhone wake report.** Settings > Experimental > Hands-free > "Ouvir “lótis”", iOS only: "Wake report"
(`WakeReportPanel.tsx`), preview, Share (the app's share sheet), Copy (also the way out when sharing fails), also when
no session runs (the saved diagnostic). The preview warns that people speaking nearby may appear. `wakeReport.ts` takes
`platform` (header and `meta.platform` now say iPhone or Android; `meta.ios` from the user agent) and `cycles`
(`cycleLog` in the JSON); it never holds the account key or a session id.

**F2.** `VoskResults.partialSpeech`: only a stage 2 partial with a word other than `[unk]` starts the command; an
`[unk]`-only partial is counted and logged (`unk`) and starts nothing, so noise neither skips the wake tone nor starts
the 8 s command limit (investigation path 2). Linux-tested in `WakeCycleTests.swift`.

**F3.** The guided wake test's listen-only session (`WakeController.endGuided`) stops when the test is ended, when its
last prompt is done and when the lab is left; Settings shows "Listen only is on" while a session only listens. On the
iPhone the guided test cannot start at all (`WakeLab` is hidden on iOS, `/lab/voice`'s wake mode is Android only), so
investigation path 1 cannot be the 63.5 cause; the guard is for Android and any future iOS lab.

**Unverified.** No Swift of this has compiled or run (no Mac; `ios-wake.yml` runs `LottiesWakeCore` on Linux); the
cycle log, the counters, the bridge methods and the panel on a real iPhone are device checks.

## 18. Understanding more: four questions, pooled reading, night notifications (2026-12-07, branch `feat/wake-intent`)

Field lists from TestFlight build 63.6 showed three gaps: questions about diapers and sleep were refused as "a question";
an unsure recogniser (a fragment as the best guess, "frauda" for "fralda") made the strict rule refuse a clear command; and
in night mode a refused or unasked command was only a tone, so nobody knew what happened. Deterministic and on device
only: no cloud, no model, nothing new leaves the phone. Nothing here has run on a phone; the Swift part has not compiled.

### 18.1 Two more read-only questions

`voice/commandParser.ts` `askCommand` gives `ask_last_diaper` (optionally a kind: wet, dirty, both) and `ask_last_sleep`, for
tap and speak and the wake word, in pt-BR and en, from the same question shape as the last feed (a question opener or
"last"/"since", exactly one topic among feed, diaper, sleep; never with another day or "next"/"próxima"). "Quando é a
próxima mamada" is no longer read as the last feed (it is refused). English "is she asleep", "did she wake up" ask the last
sleep. `handsFreeRules.ts` answers `last_diaper` / `no_diapers` (a mixed diaper answers wet and dirty) and `last_sleep`
(running, or the last that ended; nap or night) / `no_sleeps`; the iPhone snapshot (`planningSlice.ts`) keeps only the
newest past diaper of each stored content and the newest past sleep session, so the slice gives the same plan as the full
context (guard test). The command grammar is pt-BR version 4 and en version 3: new phrases use only words already in the
model (test).

### 18.2 A question it cannot answer says so

The wake answer `refused.reason.question` now says "I can't answer that yet. I can tell you the last feed, the milk today,
the last diaper and the last sleep." / "Ainda não sei responder isso. Sei a última mamada, o leite de hoje, a última fralda
e o último sono." (sentence cap 110 characters kept); tap and speak's `voiceLab.reason.question` says the same inside its
"Nothing logged (...)" line.

### 18.3 Reading the whole n-best list (`handsFree/wakeIntent.ts`, wake only)

Only when the strict n-best rule refuses for a soft reason (`alternatives_disagree`, `fragment`, `unknown_word`,
`no_intent`, `question`, `cut_short`). Words of five or more letters outside the vocabulary that are one edit (OSA) from a
single near word ("frauda", "ultma") are corrected and the alternative is read again. Never pooled: a single alternative
with nothing corrected (tap and wake keep the same answers on the adversarial corpus); a list with the wake spelling inside
an alternative; any medicine, negation or delete word, also as a near word; a hard refusal reason.

- **Questions** are answered when every alternative that reads an intent reads the same read-only question.
- **Writes** need the best alternative itself to read the command, every command in the list equal, no number, dose verb,
  out-of-vocabulary word or question anywhere, and every other alternative a subset of the best one's words plus linking
  words. Such a write is never written directly: it carries `loose`, and `wakeTier` makes it tier B with the new reason
  `heard_loosely`, so it is logged only after a spoken "sim" / "yes", whatever "Ask before logging" says. At night (no
  question can be asked) it is not logged and the night notification says so.
- Vectors: `handsFree/wakeFieldVectors.json` (the owner's field lists, pooling cases and 24 adversarial lists: "madeira",
  "lotes" on TV, two kinds, two intents, negation, medicine, "água de coco", "my husband fell asleep", a cut sentence...).

### 18.4 Night notifications (iPhone)

With tones only, `WakeMachine.respond` adds `notify(text:)` right after its `say(nil)`: the answer, the refusal, the
"logged" sentence or the control sentence that was not spoken. A question that cannot be asked at night notifies the core
sentence `notLoggedNight` ("Nada anotado: no modo noturno não posso pedir confirmação. Anote no aplicativo." / "Nothing
logged: in night mode I can't ask you to confirm. Please log it in the app."); an older core without it keeps tones only.
Listen-only and the day never notify. `WakeNotifications.swift` posts one local notification (fixed identifier, so it
replaces the last; no sound; `.passive`; `trigger: nil`) only when notifications are authorized, provisional or ephemeral;
at the start of a night session with the status not determined it shows the iOS permission dialog (owner decision 2026-12-07). It is
removed at sign-out, account switch, opt-out, a consent stop and `wakeClearOthers`. Successful writes notify too: it cost
nothing more (the same path). Privacy: design 33 section 24.3 (policy 22 extended before release).

Android is not changed: its machine (`WakeMachine.kt`) is separate and already has the listening notification; showing the
night answer there (update that notification's text, or a second one) is a follow-up decision.

### 18.5 Behaviour changes to know

"Quando é a próxima mamada" no longer answers the last feed; five former question refusals ("há quanto tempo ela está
dormindo", "is she asleep", "did she wake up"...) now answer the last sleep; a loose write asks even with "Ask before
logging" off; grammar versions changed (a phone with an older bundled core keeps working: native reads the grammar from the
core it ships with).

### 18.6 The Alexa intents, mapped (`handsFree/wakeAlexaCoverage.test.ts` fails on a new Alexa intent)

| State | Intents |
| --- | --- |
| Covered | SleepStart, SleepEnd, Bottle, Nursing (start and stop), Diaper, LastFeed, SleepStatus (`ask_last_sleep`), LastDiaper (`ask_last_diaper`), BottleToday (`ask_milk_today`), RequestDeleteLast (only "undo" of its own last entry), Medication (`log_medication`, one active medicine, no name; 18.7), MedicationReminder (`ask_medication_reminder`; 18.7) |
| Question missing | DiapersToday, FeedsToday, SleepToday (need today's entries of that kind in the snapshot), BabyProfile (birth date), DiapersAverage, BottleAverage (several days), NextFeed, NextNapWindow, NextDiaper (estimates: the Domain predictions do not run in the core) |
| Write missing | Bath, TummyTime, BreastPump, NasalSuction, BellyMassage, Fussy, NailTrim, SpitUp, Teething, Outdoor, SkinCare (new tier B writes and grammar words), BellyPain, Temperature, Symptom (health values: owner decision first), Milestone |
| Excluded | NextAppointment, DueVaccines (not on the phone for the core), CryReasons (answer and red flags too long), DaySummary, WeekSummary (long), Panel (Echo Show), SetBabyHelp, ListBabies (the wake mode logs for the baby selected in the app and says no names) |

Next cheapest: DiapersToday, FeedsToday and SleepToday (the snapshot already holds today's bottles; it would add today's
diapers, feeds and sleeps as times and kinds only).

### 18.7 Medication (owner decision 2026-12-07: include, with Alexa's limits; built on `feat/wake-medication`)

Built and tested against the parser, the rules, a real local store and the core's TypeScript; not run on a phone, the Swift
side unchanged (it needs none: it reads tiers and reasons generically) and not compiled here.

1. **Sentences** (`handsFree/wakeMedication.ts`): after the wake form, exactly "dei o remédio" / "gave the medicine" (a
   dose) or "tem algum remédio para dar", "tem remédio para dar" / "is any medicine due" (the reminders). Nothing before,
   between or after; no number token; a dose with a question mark refuses. The strict parser still refuses every medicine
   word (`not_understood` reason `medication`); `parseWakeAlternatives` turns that refusal into the command only when every
   alternative of the n-best list is the same exact sentence. The pooled reading (`wakeIntent.ts`) never produces either
   (it reads through the strict parser). `parseWakeCommand` (one sentence) and tap and speak keep refusing. The refusal's
   sentence now says what works: "Não anotei. Para remédio, diga só: dei o remédio." / "I didn't log it. For a medicine,
   say only: gave the medicine."
2. **Facts** (`handsFree/medicationFacts.ts`, pure; read by `medicationRead.ts`): the medicines with a prescription active
   on the local today and a registered medication (sorted by prescription id), and the reminder answer as the app computes
   it (`medications/statusCalculator.ts`, no weight): due count and the next scheduled time within 12 hours, plus `until`,
   the first moment the answer may differ (exclusive; sampled minute by minute over 12 hours for the snapshot, and never
   past the next scheduled time, so a 14:00 dose read at 10:00 holds until 14:00, not 13:59; live plans hold only at
   their moment). Each medicine carries `revision` and the list carries `medicinesValid` (item 9).
3. **Write** (`log_medication`, `handsFreeRules.ts`): refused without the medication type (`not_available`), with no
   medicine (`no_medicine`), with two or more (`several_medicines`) or a per-kg dose (`medicine_per_kg`: the app computes
   that one and asks); else one instant medication entry `{ medications: [{ medicationId, name, dose: { amount, unit },
   prescriptionId }] }` with `via: handsfree`, the shape of the app's `prescriptionEntry` for a fixed dose. No early or
   interval check and no `override` flag (Alexa's `LogMedication` does neither). Roles: `canLog`, as every write. Always
   tier B with reason `medication` (`wakeTier`), whatever "Ask before logging" says; `tapGate` turns that into the
   `medication` refusal. `writeWake` refuses a medication dose unless `asked === 'yes'`, whatever the caller decided. A
   repeat of the same medicine within 2 minutes adds `duplicate`. Undo applies unchanged (entry kind `medication`); the
   voice-check ledger skips medication entries. At night (tones only) the iPhone's generic tier-B rule applies: nothing is
   logged and the notification says "Nothing logged: in night mode I can't ask you to confirm."
4. **Queue and drain** (iPhone): the queue holds the kind and, for a dose, the `revision` (item 9). `drainCheck` adds `doseLoggedSince`: a dose of the same
   medicine created after the spoken moment, started at or after it, or created within the 2 minutes before it (unless the
   question named the repeat) makes the entry `duplicate`; a stopped prescription, another prescription or a second
   medicine changes the plan or its `told` fingerprint (`changed`). `told` and the slice's create leave out the medicine's
   name and dose (`withoutMedicineDetails`), so phone and page agree on the same data.
5. **Reminder** (`ask_medication_reminder`): a Doctor gets `not_allowed`; else `medication_reminder { due, nextAt }` while
   the facts hold (`at <= now < until` and no medication entry dated after `at`), otherwise `reminder_unknown` ("open the
   app"). Every spoken answer, the stale "as far as this phone knows" one included, ends with the notice. Decision: the
   spoken notice says "the app" / "o aplicativo" where Alexa says "Lotties", because a sentence may not name the wake word
   (`namesWakeWord`; native refuses to speak it); the meaning is otherwise Alexa's sentence, and the answer exceeds the
   110-character cap (the cap test strips the notice).
6. **Snapshot** (`planningSlice.ts`, version 2; `snapshotFormat` and `core` unchanged): `medication: { medicines:
   [{ medicationId, prescriptionId, perKg, revision }], medicinesValid: { from, until } | null, reminder }`; medication entries of the last 2 minutes and future ones, payload
   cut to the ids. Never a name, an amount, a unit, a schedule or an interval. The page's plan copies the name and dose from
   its own store; nothing names the medicine aloud, so `sayMedicineNames` is not needed and not used (stricter than Alexa).
7. **Grammar**: pt-BR version 5, English version 4 (section 16 rules). New words: algum, dar, dei, remédio, tem / any, due,
   gave, is, medicine. Not verified against the models here (no model on this machine; only the CI vocabulary check can
   prove them): a missing word makes native refuse to listen in that language.
8. **Docs**: CLAUDE.md, design 49b, docs/VOICE-COMMANDS.md and the catalog (marked not yet tried on a phone), design 33
   section 24.4 and policy 22 extended in place (minor). Tests: `handsFree/wakeMedication.test.ts` (sentences, near misses,
   pooled reading, tap, rules, both adversarial corpora on a log with one medicine, reminders, speech, facts, snapshot,
   and a real store: no write without "sim" on Android, no drain without a confirmation, duplicates, changed
   prescriptions).
9. **Tester round (2026-12-08)**, each with a regression test (`handsFree/wakeMedicationFixes.test.ts`,
   `wakeWord/iosQueueHost.test.ts`):
   - **The medicine list expires.** The facts carry `medicinesValid`, the local day the list was read for (device
     calendar, `setHours(0, 0, 0, 0)` to the next midnight, so a DST day is 23 or 25 hours): the first moment the set of
     active prescriptions can change by time alone, since course dates are whole days. `planLogMedication` refuses with
     `medicines_unknown` ("I can't tell which medicines are active now. Please log it in the app.") when the plan's moment
     is outside it and the slice lists any medicine, so a locked iPhone never says "logged" for a dose the drain would drop
     (a prescription ending today, a second medicine starting tomorrow). The slice reader refuses a list with medicines and
     no validity, or `from >= until`.
   - **The snapshot follows prescriptions and medicines.** `iosQueueHost.ts`'s live query also counts `prescriptions`
     and `medications`, so a stopped, added or edited prescription rewrites the file at once.
   - **Revision.** Each medicine in the slice has `revision`: the first 32 hex digits of SHA-256 over the local database
     name (`db.name`, never in the file, so the code cannot be matched to a name or dose by guessing) and the
     prescription id, medication id, name, dose amount, unit, per-kg flag and rounding step. A queued dose carries the
     revision of the medicine it planned (`doseRevision`); the drain recomputes it from the page's store and returns
     `changed` on any difference, writing nothing. An entry without `revision` (written by an older core) or with a
     revision of a prescription that no longer exists counts as changed. No name, amount or unit is in the slice or the
     entry; the revision is opaque.
   - **The opt-in screen** no longer says "It never logs a medicine." / "Ele nunca anota um remédio." (both platforms,
     both languages); it says what "gave the medicine" does and lists a medicine dose among what still asks first. The
     hands-free tab's safety note now says "Tap to speak never logs a medicine"; tap and speak's own wording (voice lab,
     the privacy policy's tap paragraph) stays, as it is still true. The explainer is not part of the consent digest;
     the privacy policy was not changed in this round.
   - **The dose question warns first** (owner decision 2026-12-08): every medicine dose question, on Android and the
     iPhone, the first ask and the repeat ask ("there is already a dose logged just now"), starts with "Este celular pode
     não saber de doses dadas por outra pessoa." / "This phone may not know about doses given by someone else."
     (`medicationWarning`, `wakeWord.speech.ask.medicationWarning`). Never dropped or shortened: the question passes the
     110-character cap (the cap test strips the leading warning, as it strips the reminder notice). Checked: the warning
     names no wake word (`namesWakeWord`, native `SelfWake`) and does not end with a confirm word; the question still ends
     with the instruction. Native has no length limit (`SpeechRules.allowed` checks empty, self-wake and confirm-word
     endings only), the Android speaker's watchdog grows with the text (4 s + 120 ms per character), the iPhone's
     playback deadline is the rendered audio's length, and the yes window opens only after the question was spoken to
     its end, so a longer question is not cut and does not shorten the window.
10. **Known limits (not fixed)**:
   - **Routine day.** The app compares a part-of-the-day prescription's course dates with the routine day (it starts at
     05:00, `medications/dayParts.ts`); the wake facts use the calendar day. Between midnight and 05:00 the app may still
     count a course that ended "yesterday" as active while the wake mode does not (or the reverse for one starting
     today), so the two may disagree on how many medicines are active in that window. The wake mode then refuses
     (`no_medicine` or `several_medicines`) or logs only the one medicine its own reading finds active.
   - **Two prescriptions of one medicine.** Two active prescriptions of the same registered medicine count as two
     medicines: the wake mode refuses with `several_medicines`, whose sentence speaks of "more than one medicine" though
     the family may think of it as one.

### 18.8 Phrases added by an admin (design 53)

Admin-published voice phrases (docs/design/53-voice-synonym-catalog.md) teach the wake parser whole sentences it refuses
today, mapped to existing commands only; medicine, undo, negation and the wake word stay locked. A matched phrase that
writes and is not trusted adds the tier B reason `added_phrase` (asks "sim"). Android: the page reads the cached list and
sends extra grammar phrases (`commandGrammar.extra`, dropped by native when the model lacks a word; design 53 sections
5.6, 5.7). iPhone, locked: the list travels in the snapshot file (`phrases` member) and the core reads it only when its
bundle id matches (design 53 section 5.8). Users see them under "Also understood" on the Voice commands page.

### 18.9 Bottles with broken pieces, and the common amount (owner decision 2026-12-08, `handsFree/wakeBottle.ts`, pt-BR only)

Field report: on the iPhone, "mamadeira de cento e vinte" came with alternatives such as "mamadeira de cento e vinte e"
(`cut_number`) and "mamadeira cinco e vinte" (`ambiguous_amount`), and the n-best rule refused the whole list
(`alternatives_disagree`) although the best one read fine. Two rules run after the strict n-best rule and its number-noise
check (`withoutNumberNoise`), in the wake mode in pt-BR only; tap and speak and English are unchanged.

- **A. Broken pieces of the same bottle.** Only when the strict rule refused with `alternatives_disagree`, the best
  alternative is a complete bottle with an amount, not read through a voice phrase, and every other alternative is
  either junk (`empty`, `no_intent`) with no number and no dose verb, the same bottle (same content, any amount), or a
  `cut_number` / `ambiguous_amount` refusal whose words, numbers, "e", "de" and volume units left out, are exactly the
  best one's (so no "ou", no other intent or content, no word outside the vocabulary, no wake spelling, no "às" or
  "minutos"). The list then reads the best bottle with `loose`: always tier B `heard_loosely` (a spoken "sim" first,
  whatever "Ask before logging" says; at night not logged). Never a direct write.
- **B. The common amount.** When the complete bottle readings (strict, not through a phrase, same content) name different
  amounts, the best one's is not a common amount (30, 60, 90, 120, 150, 180, 210, 240 ml) and exactly one other amount
  is, the command (and `index`) is that alternative's. Metric only (`units: 'metric'`). The list still names more than
  one amount, so it stays tier B `amounts_disagree`. If the best is common, or no other or several others are, the best
  is kept. This is a deliberate, narrow exception to "the best alternative is never skipped" (section 5.1).
- Unchanged: the medicine and negation vetoes; a best alternative that is itself cut or ambiguous refuses; different
  intents or contents refuse; the number-noise rule (["mamadeira de 120", "madeira de 2 metros"] refuses); `amountsMl`
  lists every amount tap reads; voice phrases (design 53) get no new power (a phrase-read best is never read by these
  rules).
- Vector changed: `wakeCommandVectors.json` wn-18 (["mamadeira de cento e vinte", "mamadeira de cento e"]) was
  `alternatives_disagree`, now the 120 ml bottle read loosely (asked first). Vectors: wn-33 to wn-48,
  `wakeFieldVectors.json` field-11 to field-13 (the field lists) and adv-25 to adv-40; tests `wakeBottle.test.ts`. The
  iPhone gets the rules with the core bundle (`ios-wake.yml` builds it and its vector file from these sources; nothing
  generated is committed).

### 18.10 A more natural voice and the Live Activity (T11 built, 2026-12-09, branch `feat/wake-bottle`; unverified on a device)

**Voice (D7 changed).** `Speaker.pickVoice` now asks LottiesWakeCore `VoicePick.choose` for the best installed voice of
each candidate tag (`VoiceTags`, unchanged: pt-BR only pt-BR, never pt-PT; English the locale, the region, US, GB, then
any English voice): premium before enhanced before the default voice; for equal quality the system's own voice of that
tag (`AVSpeechSynthesisVoice(language:)`), then a stable order. Never a novelty or Personal Voice (`voiceTraits`, iOS 17)
nor an Eloquence or old `com.apple.speech.synthesis.voice.*` voice, whatever its quality. English keeps its tag order: a
premium en-GB voice does not beat a default en-US voice for an en-US session. The status carries `voiceQuality`
(`premium`, `enhanced`, `default`; never the voice's name), the iOS settings show it while listening and, for the
default voice, say where to download a better one (Settings > Accessibility > Spoken Content > Voices, worded as "the
names may differ"; it applies at the next start); the wake report and the saved diagnostic carry it.

**Live Activity (T11 as built; replaces the row "Pause and Stop": no buttons).** One per session (`LiveActivity.swift`,
iOS 16.2+): requested at the session's start (a tap, the app in front), updated while listening in the background,
ended at the stop (at once for a stop by the person, by voice, sign-out, account switch, opt-out, consent or role;
otherwise it shows "listening stopped, open the app" until iOS or the person removes it), and every one left by an
earlier run ended when the bridge starts and before a session starts. Local only: `pushType: nil`, no push token, no
server, no `AlertConfiguration`, no sound or vibration. The widget (`Wake/Widget/LottiesWakeActivityWidget.swift`, added
to `LottiesWidgets` by `prepare_wake_variant.py` with `NSSupportsLiveActivities`; the normal build has neither) shows an
SF Symbol (`mic`, `waveform`, `mic.slash`), a bold state line and one detail line, the same in the Dynamic Island's
compact, minimal and expanded forms. What it shows is pure (`LottiesWakeCore/WakeActivity.swift`, Linux-tested), in the
session language, from `wakeData.activity` and the core's label (`label` on a write or a question,
`wakeWord/liveActivityText.ts`):

| Moment | State line / detail |
| --- | --- |
| Listening | "Ouvindo" / "Diga “Lótis”" ("Listening" / "Say “Lotties”") |
| After the wake word, the command | "Pode falar" / "Diga o comando" ("Go ahead" / "Say the command") |
| A question | "Mamadeira 120 ml?" (the label; "Anotar?" without one) / "Responda sim ou não" |
| Appended to the phone's queue | "Na fila" / the label ("Queued"): never "logged" before the page wrote it |
| The page wrote it (`wakeAckQueue` now sends `written`, the drain's written and replayed ids) | "Anotado" / the label |
| A confirmed undo | "Removido" / the label |
| Drained meanwhile, or the write timed out | "Confira no aplicativo" / the core's `checkInApp` |
| Refused, not confirmed, question cut, no voice, night's refusal | "Não anotei" / the core's sentence, or a fixed reason |
| An answer to a question, a pause or stop by voice | back to listening (an answer is not shown) |
| Paused | "Escuta pausada" / when it comes back |
| Stale (the app was killed: no heartbeat for 3 minutes) | "Pode não estar ouvindo" / "Abra o aplicativo para conferir" |

A result stays 30 s or until the next wake. Content limits are the night notification's (18.4, 18.7): the core's own
words and labels only; never a baby's or a person's name, a formula's name, free text or what was heard; a medicine
dose shows only "Dose de remédio dada" / "Medicine dose given" (no name, amount, unit or interval).

**The wake tone.** "Bipe ao ouvir" / "Beep when listening" (iOS settings, `beepOnWake`, default off, sent in the start
options, fixed for the session). The tone of the "wake, then 1 s of silence" row (D7) plays when it is on, or whenever
no Live Activity shows (iOS before 16.2, Live Activities off for Lotties, a failed request, ended or dismissed, past
Apple's 8 hours): `WakeTone.plays`, read at every tick. Without the tone nothing else moves: the window after it is
timed from the same moment and no echo guard is owed (`wake_tone_silent` counter). The yes/no cue, the success and
refusal tones and the spoken answers are unchanged. Android is unchanged (its listening notification stays).

Not verified on a device (no Mac here; only `ios-wake.yml` compiles Swift): that the activity can be updated while the
app runs in the background with its audio, that the widget picks up the attributes of the package module (same type
name, compiled into both), the Dynamic Island layout, and the weak link of ActivityKit on iOS 16.0/16.1.

### 18.11 The lock screen widget "Comandos" (T13 built, 2026-12-09, branch `feat/wake-widget`; unverified on a device)

(Asked for as "T12"; numbered T13 here because T12 is the optional true "lótis" model of the task table.)

**What.** A lock screen widget "Comandos" / "Commands" for build 63.12 that works without the wake word, whether a wake
session runs or not: **Falar** / Speak, **Fralda** / Diaper, **Dormiu** / Asleep (**Acordou** / Woke up while the baby
sleeps). Rectangular: the three; circular: Speak only. Signed out or no baby: "Abra o Lotties" / "Open Lotties" and no
link or button. The words are fixed (`LottiesWakeCore/LockScreenCommands.swift`, Linux-tested; the widget picks the
language with `LottiesText.t`, as every Lotties widget): never a baby's or a person's name (whatever
`hideNamesOnLockScreen` says: the widget never reads a name), no medicine, no free text, nothing heard.

**Where (decision, lowest risk).** Only in the wake variant: `prepare_wake_variant.py` compiles
`Wake/Widget/LottiesCommandsWidget.swift` and `LockScreenCommands.swift` into the existing widget extension
(`app.lotties.app.widgets`, same App Group) and adds `LottiesCommandsWidget()` to its bundle, as T11 does for the Live
Activity. The normal build and its widget are untouched (no Swift it compiles changed), so the store app cannot break
and the owner tests it in the "Lotties Wake" TestFlight build. Moving it to the normal build later is one line in the
bundle plus the two files in the project, once a device confirms it.

**Speak.** A widget cannot use the microphone, and an accessory widget has one tap target: the widget's
`widgetURL(app.lotties.app://handsfree/speak)` (outside the buttons). iOS asks to unlock, the app opens, and the web
follows the link (`platform/handsFreeSpeakLink.ts`, started with the other native links in `startNativeShell.ts`, the
phone builds' `VITE_VOICE_LAB` only) to `/lab/voice?listen=widget`: the hands-free page drops the parameter (Back or a
reload does not listen again; the launch link is followed once per web view, a cold start's double delivery counts once)
and, once the page is in front, listens for one command through tap and speak (`useHandsFree.speakOnce`, the runner and
its rules unchanged: tap and speak still never logs a medicine). Hands-free off (or not offered): Settings >
Experimental opens with "The Speak button of the lock screen widget uses hands-free..." and nothing listens. No baby:
the page's "create a baby first", nothing listens.

**The wake session during Speak (`wakeWord/wakeLoan.ts`).** Never two listeners on the microphone, never a session left
in the 30-minute pause: before the listen, a session of this account that holds the microphone (any running phase,
an interruption pause included) gets the person's pause (native closes the microphone before it answers, D8); the
listen runs only if native answered "paused by the person" for the same session; then, always (a command, Cancel, an
error, the app going to the background, the page closing), `giveBack` asks native again and resumes it if it is still
that pause (once more if native ignored the first resume; a failed resume is native's interruption pause, which it
retries itself). A session the person had paused stays paused (and the page listens); another account's session, a
pause native did not confirm or an unknown status: the page does not listen. A cold start from the widget asks native
first and does not wait for the wake host when nothing listens. While the command runs, the Live Activity shows
"Escuta pausada" for those seconds, and a wake cycle in progress at the tap is dropped (as by any pause).

**Diaper, Asleep / Woke up.** `Button(intent:)` with the existing intents only: `LogActivityIntent` (`.diaper`: a wet
diaper, source `widget`), `BabyFellAsleepIntent`, `BabyWokeUpIntent` (source `siri`, as the home screen widgets' sleep
button). No new write path: the App Group outbox with client ids, drained by the app; the snapshot and every widget
refresh after it. The widget extension's deployment target is iOS 17.0, so there is no iOS 16 path (no fallback code:
it would never run).

**Guards.** `LockScreenCommandsTests` (Linux): the layout, the texts, the icons in the widget's asset catalog, and the
widget's source (only those three intents, three buttons, one `widgetURL` from `LockScreenCommands.speakLink`, no
`Link`, no name, no medicine word, no literal text, no logger or network), the link equal to the web's constant, the
prepare script adding it and the normal bundle not naming it. Web: `handsFreeSpeakLink.test.ts`, `wakeLoan.test.ts`,
`voiceLab/widgetListen.test.tsx` (with a fake wake service: paused at the listen, listening after, also after Cancel,
leaving the page or the background), `voiceLabRoute.test.tsx`, the voice commands catalog (`wakeLockWidget`, its button
names checked against the Swift texts).

**Privacy.** No new data, flow or third party: the widget reads the snapshot the widgets already read and writes the
outbox the widgets already write; the Speak listen is tap and speak's (on the phone, nothing kept). A widget on the lock
screen is a "Lotties widget" for the silent widget refresh the policy already names (33 section 24.7).

Not verified on a device: interactive `Button(intent:)` in a lock screen accessory widget (iOS 17), that the
three buttons (wrappers `LockedDiaperIntent`, `LockedFellAsleepIntent`, `LockedWokeUpIntent` with
`authenticationPolicy = .requiresAuthentication`, owner decision 2026-12-09, so a locked phone logs nothing; the home
screen intents keep their policy) ask for Face ID or the passcode first, that the
`widgetURL` tap asks to unlock and opens the app with the link (scene `openURLContexts` forwarded by `SceneDelegate`),
that a reload after a WebView crash keeps sessionStorage (else the page may listen once more), the layout and the
SF Symbol `mic.fill` next to the Tabler icons, and the pause and resume of a running session around the tap-and-speak
listen on a real iPhone.
