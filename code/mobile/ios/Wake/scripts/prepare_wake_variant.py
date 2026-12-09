"""Turns a checked-out, synced iOS project into the WAKE variant of T10 (hands-free logging on a locked iPhone), on a
CI runner only.

Never run for a normal build. It changes the working copy of the runner (nothing is committed):
  1. Wake/Vendor/libvosk.xcframework and Wake/Sources/CVosk/include/vosk_api.h from the Vosk build
     (code/mobile/ios/WakeSpike/vosk/build-vosk-ios.sh, the prototype's recipe and cache key);
  2. Wake/Sources/LottiesWake/Bundle: both checked models (code/mobile/ios/WakeSpike/scripts/fetch_models.py: size,
     published MD5, pinned SHA-256; only `<language>/model`, the wake data comes from the core), the core bundle
     lotties-wake-core.js (npm --prefix code/web run build:wake-core, checked against its .sha256), build.json (the
     commit, the Vosk pins, each model's name, size and SHA-256, the core's SHA-256) and NOTICES.txt;
  3. CapApp-SPM/Package.swift (rewritten by `cap sync`): adds the LottiesWake package and product;
  4. App/Info.plist: UIBackgroundModes gains "audio", the marker key LottiesWakeBuild, the display name "Lotties Wake",
     the audio session mode test option LottiesWakeAudioMode ("default", or "measurement" with --audio-mode or the
     environment variable WAKE_AUDIO_MODE; read by AudioPipeline, design 51 17.10 N1) and the wake variant's microphone
     purpose string (also in the en and pt-BR InfoPlist.strings); no quick action (the mode starts in Settings);
     NSSupportsLiveActivities, for the session's Live Activity (design 51 T11);
  5. the widget extension (App.xcodeproj and App/LottiesWidgets/LottiesWidgets.swift): compiles
     Wake/Sources/LottiesWake/WakeActivityAttributes.swift and Wake/Widget/LottiesWakeActivityWidget.swift, and its
     bundle gains LottiesWakeActivityWidget, which draws the Live Activity; it also compiles
     Wake/LottiesWakeCore/Sources/LottiesWakeCore/LockScreenCommands.swift and Wake/Widget/LottiesCommandsWidget.swift,
     and the bundle gains LottiesCommandsWidget, the lock screen widget "Comandos" (design 51 T13, section 18.11).
code/mobile/ios/WakeSpike/scripts/check-app.sh <App.app> wake then proves the built app is the wake variant, and
`default` fails on it. Usage:
  python3 -I prepare_wake_variant.py --vosk <dir> --models <dir> --core <dist-wake-core dir> --commit <git sha>
      [--audio-mode default|measurement]
docs/design/51-wake-word.md section 17 (D9).
"""

import argparse
import hashlib
import json
import os
import pathlib
import plistlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parents[5]
IOS = ROOT / "code/mobile/ios"
WAKE = IOS / "Wake"
SPIKE = IOS / "WakeSpike"
CAP_SPM = IOS / "App/CapApp-SPM/Package.swift"
INFO_PLIST = IOS / "App/App/Info.plist"
STRINGS = {"en": IOS / "App/App/en.lproj/InfoPlist.strings", "pt-BR": IOS / "App/App/pt-BR.lproj/InfoPlist.strings"}
PBXPROJ = IOS / "App/App.xcodeproj/project.pbxproj"
WIDGET_BUNDLE = IOS / "App/LottiesWidgets/LottiesWidgets.swift"
# The wake variant's files in the widget extension, by path from the project's folder (App/): the Live Activity's two
# (design 51 T11), then the lock screen widget "Comandos" and its rules (T13): (file reference id, build file id, name,
# path). Ids and names are new to the project (checked); no name is part of another.
WIDGET_FILES = (
    ("C0DEA11A0000000000000001", "C0DEA11A0000000000000003", "WakeActivityAttributes.swift",
     "../Wake/Sources/LottiesWake/WakeActivityAttributes.swift"),
    ("C0DEA11A0000000000000002", "C0DEA11A0000000000000004", "LottiesWakeActivityWidget.swift",
     "../Wake/Widget/LottiesWakeActivityWidget.swift"),
    ("C0DEA11A0000000000000005", "C0DEA11A0000000000000007", "LockScreenCommands.swift",
     "../Wake/LottiesWakeCore/Sources/LottiesWakeCore/LockScreenCommands.swift"),
    ("C0DEA11A0000000000000006", "C0DEA11A0000000000000008", "LottiesCommandsWidget.swift",
     "../Wake/Widget/LottiesCommandsWidget.swift"),
)
# The widgets the wake variant adds to the extension's bundle, in this order.
WAKE_WIDGETS = ("LottiesWakeActivityWidget", "LottiesCommandsWidget")
CORE_FILE = "lotties-wake-core.js"
LANGUAGES = ("pt-BR", "en")
# The audio session mode of the build, a test option (N1): the default is what the app always did; `measurement` turns
# iOS's input processing off. The Info.plist key is read by AudioPipeline (LottiesWakeCore AudioModeOption).
AUDIO_MODES = ("default", "measurement")
AUDIO_MODE_KEY = "LottiesWakeAudioMode"

# What the code does (WakeService, WakeMachine): listening goes on, also with the screen locked, until the person stops
# or pauses it, the session limit she chose ends or the battery runs low; an interruption pauses it and it may stay
# paused until the app is opened (D8). Nothing more is claimed.
MIC_TEXT = {
    "en": "Test build: the microphone listens for the wake word, also with the screen locked, until you stop or pause "
    "it, the time limit you chose ends or the battery runs low. A call, Siri or an alarm pauses it, and it may stay "
    "paused until you open Lotties. Hands-free also uses it after you tap to speak. The sound is analysed on this "
    "iPhone and never recorded or sent.",
    "pt-BR": "Versão de teste: o microfone ouve a palavra de ativação, também com a tela bloqueada, até você parar ou "
    "pausar, acabar o tempo que você escolheu ou a bateria ficar fraca. Uma ligação, a Siri ou um alarme pausam a "
    "escuta, que pode ficar pausada até você abrir o Lotties. O Mãos livres também usa o microfone depois que você "
    "toca para falar. O som é analisado neste iPhone e nunca gravado nem enviado.",
}


def replace_once(text, old, new, what):
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{what}: expected one '{old}', found {count}")
    return text.replace(old, new)


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def place_vosk(vosk):
    vendor = WAKE / "Vendor"
    if vendor.exists():
        shutil.rmtree(vendor)
    vendor.mkdir(parents=True)
    shutil.copytree(vosk / "libvosk.xcframework", vendor / "libvosk.xcframework")
    include = WAKE / "Sources/CVosk/include"
    include.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(vosk / "include/vosk_api.h", include / "vosk_api.h")


def check_core(core):
    script = core / CORE_FILE
    pinned = core / f"{CORE_FILE}.sha256"
    if not script.is_file() or not pinned.is_file():
        raise SystemExit(f"{core}: {CORE_FILE} and its .sha256 are required (npm run build:wake-core)")
    expected = pinned.read_text(encoding="utf-8").split()[0]
    actual = sha256_of(script)
    if actual != expected:
        raise SystemExit(f"{CORE_FILE}: sha256 {actual}, its .sha256 says {expected}")
    return script, actual


def place_bundle(vosk, models, core, commit):
    bundle = WAKE / "Sources/LottiesWake/Bundle"
    if bundle.exists():
        shutil.rmtree(bundle)
    bundle.mkdir(parents=True)
    summary = json.loads((models / "models.json").read_text(encoding="utf-8"))
    for lang in LANGUAGES:
        if lang not in summary:
            raise SystemExit(f"models.json has no {lang} model")
        source = models / lang / "model"
        if not (source / "am/final.mdl").is_file() and not any(source.rglob("final.mdl")):
            raise SystemExit(f"{source}: not a Vosk model")
        shutil.copytree(source, bundle / lang / "model")
    script, core_sha = check_core(core)
    shutil.copyfile(script, bundle / CORE_FILE)
    build = {
        "repoCommit": commit,
        "vosk": json.loads((vosk / "BUILDINFO.json").read_text(encoding="utf-8")),
        "languages": {lang: summary[lang] for lang in LANGUAGES},
        "core": {"file": CORE_FILE, "sha256": core_sha, "bytes": script.stat().st_size},
    }
    (bundle / "build.json").write_text(json.dumps(build, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    notices = [(SPIKE / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")]
    for name in ("vosk-api", "kaldi", "openfst"):
        notices.append(f"\n\n===== {name}: COPYING =====\n\n")
        notices.append((vosk / f"LICENSES/{name}-COPYING").read_text(encoding="utf-8", errors="replace"))
    (bundle / "NOTICES.txt").write_text("".join(notices), encoding="utf-8")
    return core_sha


def patch_package():
    text = CAP_SPM.read_text(encoding="utf-8")
    if "LottiesWake" in text:
        raise SystemExit("CapApp-SPM/Package.swift already references a wake package")
    match = re.search(r'\.package\(url: "https://github\.com/ionic-team/capacitor-swift-pm\.git"[^)]*\)', text)
    if not match:
        raise SystemExit("CapApp-SPM/Package.swift: capacitor-swift-pm dependency not found")
    text = text.replace(
        match.group(0), match.group(0) + ',\n        .package(name: "LottiesWake", path: "../../Wake")', 1)
    text = replace_once(
        text,
        '.product(name: "Capacitor", package: "capacitor-swift-pm"),',
        '.product(name: "Capacitor", package: "capacitor-swift-pm"),\n'
        '                .product(name: "LottiesWake", package: "LottiesWake"),',
        "CapApp-SPM/Package.swift")
    CAP_SPM.write_text(text, encoding="utf-8")


def audio_mode_of(value):
    """The mode named by the option or the environment: empty means the default; anything unknown is refused."""
    mode = (value or "").strip() or "default"
    if mode not in AUDIO_MODES:
        raise SystemExit(f"audio mode '{mode}': expected one of {', '.join(AUDIO_MODES)}")
    return mode


def patch_info_plist(commit, audio_mode):
    with open(INFO_PLIST, "rb") as f:
        info = plistlib.load(f)
    modes = info.setdefault("UIBackgroundModes", [])
    if "audio" in modes:
        raise SystemExit("Info.plist already has the audio background mode")
    for key in ("LottiesWakeSpikeBuild", "LottiesWakeBuild", AUDIO_MODE_KEY, "UIApplicationShortcutItems"):
        if key in info:
            raise SystemExit(f"Info.plist already has {key}")
    modes.append("audio")
    info["CFBundleDisplayName"] = "Lotties Wake"
    info["NSMicrophoneUsageDescription"] = MIC_TEXT["en"]
    if "NSSupportsLiveActivities" in info:
        raise SystemExit("Info.plist already has NSSupportsLiveActivities")
    info["LottiesWakeBuild"] = commit
    info[AUDIO_MODE_KEY] = audio_mode
    # The session's Live Activity (design 51 T11): the normal app never has it.
    info["NSSupportsLiveActivities"] = True
    with open(INFO_PLIST, "wb") as f:
        plistlib.dump(info, f)


def patch_strings():
    for lang, path in STRINGS.items():
        text = path.read_text(encoding="utf-8")
        text, count = re.subn(r'"NSMicrophoneUsageDescription" = ".*?";',
                              f'"NSMicrophoneUsageDescription" = "{MIC_TEXT[lang]}";', text)
        if count != 1:
            raise SystemExit(f"{path}: NSMicrophoneUsageDescription not found once")
        path.write_text(text, encoding="utf-8")


def patch_widget():
    """The wake variant's widgets in the extension (the Live Activity, the lock screen widget "Comandos"): their files in
    the LottiesWidgets target, the widgets in the bundle."""
    text = PBXPROJ.read_text(encoding="utf-8")
    for file_id, build_id, name, path in WIDGET_FILES:
        if file_id in text or build_id in text or name in text:
            raise SystemExit(f"project.pbxproj already has {name} or its ids")
        if not (IOS / "App" / path).resolve().is_file():
            raise SystemExit(f"{path}: not found from code/mobile/ios/App")
        text = replace_once(
            text, "/* End PBXBuildFile section */",
            f"\t\t{build_id} /* {name} in Sources */ = {{isa = PBXBuildFile; fileRef = {file_id} /* {name} */; }};\n"
            "/* End PBXBuildFile section */", "project.pbxproj build files")
        text = replace_once(
            text, "/* End PBXFileReference section */",
            f"\t\t{file_id} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = sourcecode.swift; "
            f"name = {name}; path = {path}; sourceTree = SOURCE_ROOT; }};\n"
            "/* End PBXFileReference section */", "project.pbxproj file references")
        # The LottiesWidgets group, next to the widget's own source.
        text = replace_once(
            text, "C0DE00000000000000000007 /* LottiesWidgets.swift */,\n",
            f"C0DE00000000000000000007 /* LottiesWidgets.swift */,\n\t\t\t\t{file_id} /* {name} */,\n",
            "project.pbxproj LottiesWidgets group")
        # The LottiesWidgets target's Sources phase.
        text = replace_once(
            text, "C0DE00000000000000000012 /* LottiesWidgets.swift in Sources */,\n",
            "C0DE00000000000000000012 /* LottiesWidgets.swift in Sources */,\n"
            f"\t\t\t\t{build_id} /* {name} in Sources */,\n",
            "project.pbxproj LottiesWidgets sources")
    PBXPROJ.write_text(text, encoding="utf-8")
    bundle = WIDGET_BUNDLE.read_text(encoding="utf-8")
    for widget in WAKE_WIDGETS:
        if widget in bundle:
            raise SystemExit(f"LottiesWidgets.swift already has {widget}")
    added = "".join(f"        {widget}()\n" for widget in WAKE_WIDGETS)
    bundle = replace_once(
        bundle, "        LottiesAdaptiveWidget()\n    }\n}",
        "        LottiesAdaptiveWidget()\n" + added + "    }\n}", "LottiesWidgets.swift bundle")
    WIDGET_BUNDLE.write_text(bundle, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vosk", required=True, type=pathlib.Path)
    parser.add_argument("--models", required=True, type=pathlib.Path)
    parser.add_argument("--core", required=True, type=pathlib.Path)
    parser.add_argument("--commit", required=True)
    parser.add_argument(
        "--audio-mode", default=os.environ.get("WAKE_AUDIO_MODE", ""),
        help="default (the normal behaviour) or measurement; empty: the WAKE_AUDIO_MODE environment variable, else default")
    args = parser.parse_args()
    audio_mode = audio_mode_of(args.audio_mode)
    if not re.fullmatch(r"[0-9a-f]{7,40}", args.commit):
        raise SystemExit("--commit must be a git sha")
    place_vosk(args.vosk.resolve())
    core_sha = place_bundle(args.vosk.resolve(), args.models.resolve(), args.core.resolve(), args.commit)
    patch_package()
    patch_info_plist(args.commit, audio_mode)
    patch_strings()
    patch_widget()
    print("Wake variant prepared:")
    print(f"  {CAP_SPM.relative_to(ROOT)}: + LottiesWake")
    print(f"  {INFO_PLIST.relative_to(ROOT)}: UIBackgroundModes + audio, LottiesWakeBuild, name Lotties Wake")
    print(f"  {INFO_PLIST.relative_to(ROOT)}: {AUDIO_MODE_KEY} = {audio_mode}, NSSupportsLiveActivities")
    print(f"  {PBXPROJ.relative_to(ROOT)}, {WIDGET_BUNDLE.relative_to(ROOT)}: + the wake Live Activity widget, "
          "+ the lock screen widget Comandos")
    print(f"  core {CORE_FILE} sha256 {core_sha}")
    for path in sorted((WAKE / "Sources/LottiesWake/Bundle").rglob("*")):
        if path.is_file() and path.stat().st_size > 1_000_000:
            print(f"  bundle {path.relative_to(WAKE)} {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
