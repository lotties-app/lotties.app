"""Downloads the two Vosk models the iPhone wake word prototype bundles, checks them and unpacks them with their wake data.

Run on a CI runner only (.github/workflows/ios-wake-spike.yml), with `python3 -I`; never on a developer machine.
For each language: the pinned size, the published MD5 when the pin has one, and the pinned SHA-256 must all match;
an unpinned SHA-256 prints the computed value and fails (that is how a pin is made). The archive is unpacked with a
path check (no absolute path, no "..", no link) under <out>/<lang>/model, next to wake.json and grammar.json.
Sources (docs/design/51-wake-word.md section 15):
  pt-BR  code/web/src/handsFree/wakeModel.json, wakeConfig.json, commandGrammar.json (main)
  en     code/web/src/handsFree/wakeModel.en.json, wakeConfig.en.json, commandGrammar.en.json when they exist and are
         pinned; until then code/mobile/ios/WakeSpike/data/* (byte copies of the final files of branch feat/wake-en,
         PR #138, head ed147e2: wake phrases lottie, lot ease, hey lottie, ask lottie; the same SHA-256 pin).
Usage: python3 -I fetch_models.py <out-dir>
"""

import hashlib
import json
import pathlib
import shutil
import sys
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[5]
HANDS_FREE = ROOT / "code/web/src/handsFree"
SPIKE_DATA = ROOT / "code/mobile/ios/WakeSpike/data"


def pick(repo_name, spike_name, need_sha=False):
    """The repository's file when present (and pinned, for a model), else the prototype's copy."""
    repo = HANDS_FREE / repo_name
    if repo.is_file():
        if not need_sha or json.loads(repo.read_text(encoding="utf-8")).get("sha256"):
            return repo
    if spike_name is None:
        return None
    spike = SPIKE_DATA / spike_name
    return spike if spike.is_file() else None


LANGUAGES = {
    "pt-BR": {
        "model": pick("wakeModel.json", None, need_sha=True),
        "wake": pick("wakeConfig.json", None),
        "grammar": pick("commandGrammar.json", None),
    },
    "en": {
        "model": pick("wakeModel.en.json", "wakeModel.en.json", need_sha=True),
        "wake": pick("wakeConfig.en.json", "wakeConfig.en.json"),
        "grammar": pick("commandGrammar.en.json", "commandGrammar.en.json"),
    },
}


def download(url, dest):
    sha256 = hashlib.sha256()
    md5 = hashlib.md5()
    size = 0
    request = urllib.request.Request(url, headers={"User-Agent": "lotties-ci"})
    with urllib.request.urlopen(request, timeout=120) as response, open(dest, "wb") as out:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
            sha256.update(chunk)
            md5.update(chunk)
            size += len(chunk)
    return size, md5.hexdigest(), sha256.hexdigest()


def unpack(archive, dest):
    """Unpacks the single top folder of a model archive into dest, refusing unsafe paths and links."""
    with zipfile.ZipFile(archive) as zf:
        names = [info for info in zf.infolist() if not info.is_dir()]
        tops = {pathlib.PurePosixPath(info.filename).parts[0] for info in names}
        if len(tops) != 1:
            raise SystemExit(f"expected one top folder in {archive.name}, found {sorted(tops)}")
        for info in names:
            path = pathlib.PurePosixPath(info.filename)
            if path.is_absolute() or ".." in path.parts:
                raise SystemExit(f"unsafe path in {archive.name}: {info.filename}")
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise SystemExit(f"link in {archive.name}: {info.filename}")
            target = dest.joinpath(*path.parts[1:])
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as source, open(target, "wb") as out:
                shutil.copyfileobj(source, out)


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    out = pathlib.Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    summary = {}
    failed = False
    for lang, files in LANGUAGES.items():
        if files["model"] is None or files["wake"] is None:
            raise SystemExit(f"{lang}: no model pin or wake config found")
        pin = json.loads(files["model"].read_text(encoding="utf-8"))
        wake = json.loads(files["wake"].read_text(encoding="utf-8"))
        if wake.get("model") != pin["name"]:
            raise SystemExit(f"{lang}: wake config is for {wake.get('model')}, the pin is {pin['name']}")
        archive = out / f"{pin['name']}.zip"
        print(f"{lang}: downloading {pin['url']}")
        size, md5, sha256 = download(pin["url"], archive)
        print(f"{lang}: {size} bytes, md5 {md5}, sha256 {sha256}")
        if size != pin["bytes"]:
            raise SystemExit(f"{lang}: size {size}, pinned {pin['bytes']}")
        if pin.get("md5") and md5 != pin["md5"]:
            raise SystemExit(f"{lang}: md5 {md5}, published {pin['md5']}")
        if not pin.get("sha256"):
            print(f"::error::{lang}: no SHA-256 pinned in {files['model'].relative_to(ROOT)}; the size and the "
                  f"published MD5 match, so pin sha256 {sha256}")
            failed = True
            continue
        if sha256 != pin["sha256"]:
            raise SystemExit(f"{lang}: sha256 {sha256}, pinned {pin['sha256']}")
        lang_dir = out / lang
        if lang_dir.exists():
            shutil.rmtree(lang_dir)
        unpack(archive, lang_dir / "model")
        archive.unlink()
        shutil.copyfile(files["wake"], lang_dir / "wake.json")
        if files["grammar"] is not None:
            shutil.copyfile(files["grammar"], lang_dir / "grammar.json")
        summary[lang] = {
            "model": pin["name"],
            "bytes": size,
            "sha256": sha256,
            "license": pin.get("license"),
            "licenseSource": pin.get("licenseSource"),
            "url": pin["url"],
            "wakeConfig": str(files["wake"].relative_to(ROOT)).replace("\\", "/"),
            "commandGrammar": str(files["grammar"].relative_to(ROOT)).replace("\\", "/") if files["grammar"] else None,
        }
        print(f"{lang}: ok, unpacked to {lang_dir / 'model'}")
    if failed:
        raise SystemExit(1)
    (out / "models.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
