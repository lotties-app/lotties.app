"""Turns a checked-out, synced iOS project into the wake word PROTOTYPE variant, on a CI runner only.

Never run for a normal build. It changes the working copy of the runner (nothing is committed):
  1. Vendor/libvosk.xcframework and Sources/CVosk/include/vosk_api.h from the Vosk build (build-vosk-ios.sh);
  2. Sources/LottiesWakeSpike/Bundle: the checked models and wake data (fetch_models.py), build.json, NOTICES.txt;
  3. CapApp-SPM/Package.swift (rewritten by `cap sync`): adds the LottiesWakeSpike package and product;
  4. App/Info.plist: UIBackgroundModes gains "audio", the Home Screen quick action "Wake word test", the display name
     "Lotties Wake", a marker key, and the microphone purpose string of the prototype (also in en and pt-BR
     InfoPlist.strings).
scripts/check-app.sh then proves the built app is the prototype (and, in every normal build, that it is not).
Usage: python3 -I prepare_variant.py --vosk <dir> --models <dir> --commit <git sha>
docs/design/51-wake-word.md section 15.
"""

import argparse
import json
import pathlib
import plistlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parents[5]
IOS = ROOT / "code/mobile/ios"
SPIKE = IOS / "WakeSpike"
CAP_SPM = IOS / "App/CapApp-SPM/Package.swift"
INFO_PLIST = IOS / "App/App/Info.plist"
STRINGS = {"en": IOS / "App/App/en.lproj/InfoPlist.strings", "pt-BR": IOS / "App/App/pt-BR.lproj/InfoPlist.strings"}

SHORTCUT_TYPE = "app.lotties.app.wake-spike"
SHORTCUT_TITLE = "Wake word test"
MIC_TEXT = {
    "en": "Test build: the microphone is used by the wake word test, which keeps listening for the wake word with the "
    "screen locked until you stop it, and by hands-free after you tap to speak. The sound is analysed on this iPhone "
    "and never sent. Only the wake word test's guided test v2 records a short clip of each of its attempts, kept on "
    "this iPhone until you delete it or share it yourself.",
    "pt-BR": "Versão de teste: o microfone é usado pelo teste da palavra de ativação, que continua ouvindo a palavra com "
    "a tela bloqueada até você parar, e pelo Mãos livres depois que você toca para falar. O som é analisado neste "
    "iPhone e nunca enviado. Só o teste guiado v2 do teste da palavra grava um áudio curto de cada tentativa, que fica "
    "neste iPhone até você apagar ou compartilhar.",
}
SHORTCUT_TITLE_PT = "Teste da palavra de ativação"


def replace_once(text, old, new, what):
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{what}: expected one '{old}', found {count}")
    return text.replace(old, new)


def patch_package():
    text = CAP_SPM.read_text(encoding="utf-8")
    if "LottiesWakeSpike" in text:
        raise SystemExit("CapApp-SPM/Package.swift already references LottiesWakeSpike")
    match = re.search(r'\.package\(url: "https://github\.com/ionic-team/capacitor-swift-pm\.git"[^)]*\)', text)
    if not match:
        raise SystemExit("CapApp-SPM/Package.swift: capacitor-swift-pm dependency not found")
    text = text.replace(
        match.group(0), match.group(0) + ',\n        .package(name: "LottiesWakeSpike", path: "../../WakeSpike")', 1)
    text = replace_once(
        text,
        '.product(name: "Capacitor", package: "capacitor-swift-pm"),',
        '.product(name: "Capacitor", package: "capacitor-swift-pm"),\n'
        '                .product(name: "LottiesWakeSpike", package: "LottiesWakeSpike"),',
        "CapApp-SPM/Package.swift")
    CAP_SPM.write_text(text, encoding="utf-8")


def patch_info_plist(commit):
    with open(INFO_PLIST, "rb") as f:
        info = plistlib.load(f)
    modes = info.setdefault("UIBackgroundModes", [])
    if "audio" in modes:
        raise SystemExit("Info.plist already has the audio background mode")
    modes.append("audio")
    info["CFBundleDisplayName"] = "Lotties Wake"
    info["NSMicrophoneUsageDescription"] = MIC_TEXT["en"]
    info["UIApplicationShortcutItems"] = [{
        "UIApplicationShortcutItemType": SHORTCUT_TYPE,
        "UIApplicationShortcutItemTitle": SHORTCUT_TITLE,
        "UIApplicationShortcutItemIconType": "UIApplicationShortcutIconTypePlay",
    }]
    info["LottiesWakeSpikeBuild"] = commit
    with open(INFO_PLIST, "wb") as f:
        plistlib.dump(info, f)


def patch_strings():
    for lang, path in STRINGS.items():
        text = path.read_text(encoding="utf-8")
        text, count = re.subn(r'"NSMicrophoneUsageDescription" = ".*?";',
                              f'"NSMicrophoneUsageDescription" = "{MIC_TEXT[lang]}";', text)
        if count != 1:
            raise SystemExit(f"{path}: NSMicrophoneUsageDescription not found once")
        title = SHORTCUT_TITLE if lang == "en" else SHORTCUT_TITLE_PT
        text += f'\n"{SHORTCUT_TITLE}" = "{title}";\n'
        path.write_text(text, encoding="utf-8")


def place_vosk(vosk):
    vendor = SPIKE / "Vendor"
    if vendor.exists():
        shutil.rmtree(vendor)
    vendor.mkdir(parents=True)
    shutil.copytree(vosk / "libvosk.xcframework", vendor / "libvosk.xcframework")
    include = SPIKE / "Sources/CVosk/include"
    include.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(vosk / "include/vosk_api.h", include / "vosk_api.h")


def place_bundle(vosk, models, commit):
    bundle = SPIKE / "Sources/LottiesWakeSpike/Bundle"
    if bundle.exists():
        shutil.rmtree(bundle)
    bundle.mkdir(parents=True)
    summary = json.loads((models / "models.json").read_text(encoding="utf-8"))
    for lang in summary:
        shutil.copytree(models / lang, bundle / lang)
    build = {
        "repoCommit": commit,
        "vosk": json.loads((vosk / "BUILDINFO.json").read_text(encoding="utf-8")),
        "languages": summary,
    }
    (bundle / "build.json").write_text(json.dumps(build, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    notices = [(SPIKE / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")]
    for name in ("vosk-api", "kaldi", "openfst"):
        notices.append(f"\n\n===== {name}: COPYING =====\n\n")
        notices.append((vosk / f"LICENSES/{name}-COPYING").read_text(encoding="utf-8", errors="replace"))
    (bundle / "NOTICES.txt").write_text("".join(notices), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vosk", required=True, type=pathlib.Path)
    parser.add_argument("--models", required=True, type=pathlib.Path)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    place_vosk(args.vosk.resolve())
    place_bundle(args.vosk.resolve(), args.models.resolve(), args.commit)
    patch_package()
    patch_info_plist(args.commit)
    patch_strings()
    print("Prototype variant prepared:")
    print(f"  {CAP_SPM.relative_to(ROOT)}: + LottiesWakeSpike")
    print(f"  {INFO_PLIST.relative_to(ROOT)}: UIBackgroundModes + audio, quick action {SHORTCUT_TYPE}, name Lotties Wake")
    for path in sorted((SPIKE / "Sources/LottiesWakeSpike/Bundle").rglob("*")):
        if path.is_file() and path.stat().st_size > 1_000_000:
            print(f"  bundle {path.relative_to(SPIKE)} {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
