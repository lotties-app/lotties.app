# 51. Wake word "lótis": always-listening hands-free, screen locked included (design, 2026-11-28)

Status: **design only, nothing built.** Research from primary sources on 2026-11-28 (sources in section 14). Anything not
read on a primary source, or not run, is marked UNVERIFIED. UI and visual design are the orchestrator's: section 9 lists
screens and states only. Builds on docs/design/49b-hands-free-logging.md (tap and speak, writes real entries, policy 19),
docs/design/49a-voice-lab.md (the guided test) and the product design 49 (branch `feat/hands-free-design`, sections 3.1 to
3.5, 6, 8, 11). Assumes the pause and resume commands of branch `feat/handsfree-pause` (nursing, bottle and sleep timers).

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

For English, the small en-us 0.15 list has `lottie`, `lotty`, `lotus`, `[unk]`, not `lotties`.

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
6. No answer from the page in 3 s: "Não consegui anotar agora. Abra o Lotties." Nothing is written or kept.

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
| **Medication** | "dei o remédio" | | | **always**: "medicines are not logged by voice" | | never |

Not by voice in this design: medication (never); custom event types (their names are the family's free text, not in any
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
    bottle amount (then tier B), may differ.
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
(openfst.org), JNA Apache-2.0 OR LGPL-2.1-or-later (`LICENSE`; its `NOTICE` adds libffi, MIT), the model Apache 2.0
(models page). Only the model is distributed today, so only the model is in the credits.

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
| T11 iOS Live Activity (optional) | Lock-screen state with Pause and Stop, no data | M | T10 | later |
| T12 True "lótis" model (optional) | livekit-wakeword training run, licence check, ONNX Runtime port on Android | M-L | false wakes above target after tuning; owner Q9 | v2 |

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
| Q17 | English | pt-BR only first; English needs its own wake form (`lottie` is in the English model) |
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
app; livekit-wakeword's model licence and Portuguese quality.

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
  guided test steps (and after false wakes during a guided test). Turning the switch off forgets the text the guided
  tests kept; closing the screen forgets the lists, the guided tests and their text and turns the switch off (before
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
