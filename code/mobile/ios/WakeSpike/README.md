# iPhone wake word prototype (spike)

A diagnostic build of the iPhone app that answers three questions before the iOS wake mode is built
(docs/design/51-wake-word.md section 15): does Vosk, built from source for iOS, hear "lótis" / "lotties" and short
commands; does it keep listening with the screen locked; what happens after a call, Siri, an alarm or another app.

It writes nothing (no entry, no baby data, no outbox, no server call), does not touch the web app, never stores audio
or recognised text. Its guided test puts recognised text into the report only when the tester turns that on (memory
only; it leaves the phone only through the tester's own share or copy). It is opened from the Home Screen quick action
"Wake word test" of the prototype build only.

- `vosk/` the from-source build of the engine (pinned commits, `build-vosk-ios.sh`).
- `Sources/` the Swift package `LottiesWakeSpike` (engine, session, log, screen, guided test and report export) and
  the `CVosk` header target.
- `LottiesWakeSpikeCore/` the pure logic (Vosk answers, wake matcher, ring buffer, grammar words, guided test prompts,
  scoring and report), Foundation only, with tests against the bundled wake data:
  `swift test --package-path code/mobile/ios/WakeSpike/LottiesWakeSpikeCore` (the workflow's `core` job, on Linux).
- `scripts/fetch_models.py` downloads and checks the models; `scripts/prepare_variant.py` turns a CI checkout into the
  prototype variant; `scripts/check-app.sh` is the guard (normal builds fail if they contain any of this).
- `data/` the English wake data: byte copies of the final files of branch `feat/wake-en` (PR #138, head ed147e2;
  `wakeConfig.en.json` and `wakeModel.en.json` from c104acc, `commandGrammar.en.json` from 745e15b) until it is merged.
  Wake phrases `lottie`, `lot ease`, `hey lottie`, `ask lottie` ("lottie's" is not in the model's vocabulary). The
  repository's own files win once they exist.
- `THIRD_PARTY_NOTICES.md` the components and licences the prototype carries.
- The owner's test checklist (pt-BR): docs/IPHONE-WAKE-TEST.md.

Generated on the runner and gitignored: `Vendor/` (the XCFramework), `Sources/CVosk/include/`, the model bundle.

First build (2026-11-29): the engine builds from source in about 9 minutes on the `macos-26` runner (`libvosk.a`
45.8 MB, XCFramework 44 MB) and the prototype compiles unsigned for an iPhone (143 MB with both models). Nothing has
run on a device yet: that is the owner's test.
