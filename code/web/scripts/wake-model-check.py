#!/usr/bin/env python3
"""Vocabulary check of the wake word data against the real speech models (docs/design/51-wake-word.md section 6.2).

Run by .github/workflows/wake-model-check.yml on a CI runner, never on a developer machine:

    python -I code/web/scripts/wake-model-check.py <work dir> [<language> ...]

Every language of src/handsFree/wakeLanguages.json (pt-BR, en), or only the ones named, each with its own files (the
wake config, the model pin and the stage 2 command grammar the index names):

1. Downloads the model named in the pin and checks the size and MD5 its author publishes
   (https://alphacephei.com/vosk/models/model-list.json). It prints the SHA-256: while the pin is null, that printed
   value is what gets pinned (the MD5 and size match make it the author's file). A pinned SHA-256 that differs stops
   that language before the model is opened.
2. Unzips it with a path check and reports whether it is a lookahead model (HCLr.fst and Gr.fst, in graph/ or in the
   model folder as in these older models), which Vosk's grammar mode needs.
3. Loads it with the vosk package and calls Model.vosk_model_find_word (the C vosk_model_find_word: the word's symbol,
   or -1) for every grammar word of the wake config (same rule as wakeGrammarWords in wakeConfig.ts): wake phrases,
   the garbage word [unk] and its distractors, the yes and no words; then for every word of the stage 2 command
   grammar (commandGrammarWords in commandGrammar.ts, generated from the parser lexicon; its model and language must
   be the pinned model and the language). Any miss fails the run, and every miss is printed: Vosk silently drops a
   missing word from a grammar.
4. Reports, for information only, whether the spoken wake word, nearby spellings and candidate words are in the
   vocabulary (INFO_WORDS).

Fails (exit 1) on a download or checksum problem, a missing word, no garbage path, a model without grammar support,
or a SHA-256 that is not pinned yet, in any language. The models stay in the work dir on the runner; nothing is
uploaded.
"""

import hashlib
import json
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent
HANDS_FREE = WEB / "src" / "handsFree"
LANGUAGES_FILE = HANDS_FREE / "wakeLanguages.json"
# Not grammar words: what the person says, how recognisers tend to write it, and candidate words (design 51 sections
# 2.3 and 15). Printed present or absent, never a failure.
INFO_WORDS = {
    "pt-BR": ["lótis", "lotis", "lôtis", "lóttis", "lottis", "lotties", "lottie", "loti", "lote", "lotus", "loto"],
    "en": [
        # The spoken word and spellings of it
        "lotties", "lottie's", "lottie", "lottys", "lotty", "lotty's", "lotti", "lottis", "lottes", "lotte",
        "lotte's", "lotus", "lot", "lots", "lot's", "latte", "lattes", "latte's", "lattie", "laddie", "lardy",
        "ease", "tees", "teas", "tease", "t's", "lott", "lotts", "charlotte", "charlotte's",
        # Near misses, possible distractors
        "lotion", "lottery", "lotto", "lattice", "naughty", "potty", "dotty", "hottie", "body", "lady", "ladies",
        "lazy", "motto", "a", "of", "is", "totally", "notice", "easier", "lots", "lottes",
        # Forms around the wake word and yes/no
        "hey", "hi", "ok", "okay", "ask", "tell", "please", "can", "could", "would", "you", "yes", "yeah", "yep",
        "yup", "confirm", "correct", "sure", "no", "nope", "cancel",
        # Units and command words the English command grammar may use
        "ml", "mls", "mil", "mils", "milliliter", "milliliters", "millilitre", "millilitres", "cc", "oz", "ounce",
        "ounces", "fluid", "formula", "breast", "milk", "breastmilk", "pumped", "bottle", "diaper", "nappy", "wet",
        "dirty", "poopy", "pooped", "peed", "poo", "pee", "mixed", "changed", "nursing", "breastfeeding", "left",
        "right", "side", "started", "start", "stop", "stopped", "finished", "asleep", "fell", "woke", "up", "nap",
        "undo", "scratch", "that", "pause", "resume", "listening", "log", "add", "record", "note", "mark", "to",
        "when", "was", "the", "last", "feed", "how", "much", "today", "did", "she", "he", "drink", "drank",
        "hundred", "and", "unlatched", "dozed", "off", "went", "sleep", "nodded", "drifted", "timer",
    ],
}


def phrase_words(phrase):
    return [word for word in phrase.split(" ") if word]


def grammar_words(config):
    """Every grammar word once, in first-seen order (wakeGrammarWords in wakeConfig.ts)."""
    words = []
    for phrase in config["wake"]["phrases"]:
        words += phrase_words(phrase)
    words.append(config["garbage"]["word"])
    for phrase in config["garbage"]["distractors"]:
        words += phrase_words(phrase)
    for phrase in config["confirm"]["yes"] + config["confirm"]["no"]:
        words += phrase_words(phrase)
    return list(dict.fromkeys(words))


def command_grammar_words(grammar):
    """Every word of the command grammar once, in first-seen order (commandGrammarWords in commandGrammar.ts)."""
    words = []
    for phrase in grammar["phrases"]:
        words += phrase_words(phrase)
    return list(dict.fromkeys(words))


def download(url, target):
    md5 = hashlib.md5()
    sha256 = hashlib.sha256()
    size = 0
    request = urllib.request.Request(url, headers={"User-Agent": "lotties-wake-model-check"})
    with urllib.request.urlopen(request, timeout=120) as response, open(target, "wb") as out:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            md5.update(chunk)
            sha256.update(chunk)
            size += len(chunk)
            out.write(chunk)
    return size, md5.hexdigest(), sha256.hexdigest()


def safe_extract(archive, dest):
    """Extracts a zip refusing absolute paths, '..' and links; returns the member names."""
    root = dest.resolve()
    with zipfile.ZipFile(archive) as zf:
        names = zf.namelist()
        for info in zf.infolist():
            target = (dest / info.filename).resolve()
            if not str(target).startswith(str(root) + os.sep) and target != root:
                raise ValueError(f"unsafe path in the archive: {info.filename}")
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError(f"symbolic link in the archive: {info.filename}")
        zf.extractall(dest)
    return names


def check_language(language, files, work, summary):
    """Checks one language; returns its failures (empty: OK). Appends its part of the step summary."""
    config = json.loads((HANDS_FREE / files["config"]).read_text(encoding="utf-8"))
    pin = json.loads((HANDS_FREE / files["model"]).read_text(encoding="utf-8"))
    command_grammar = json.loads((HANDS_FREE / files["commandGrammar"]).read_text(encoding="utf-8"))
    failures = []
    summary += [f"## Wake model check: {language} ({pin['name']})", ""]
    print(f"===== {language}: {files['config']}, {files['model']}, {files['commandGrammar']}")

    for label, data in (("wake config", config), ("command grammar", command_grammar)):
        if data["model"] != pin["name"]:
            return [f"{label} names model {data['model']}, the pin is {pin['name']}"]
        if data["language"] != language:
            return [f"{label} is for language {data['language']}, not {language}"]

    work.mkdir(parents=True, exist_ok=True)
    archive = work / f"{pin['name']}.zip"
    print(f"Downloading {pin['url']}")
    try:
        size, md5, sha256 = download(pin["url"], archive)
    except Exception as error:  # noqa: BLE001 - any download failure stops the check
        return [f"download: {error}"]
    print(f"size   {size} (published {pin['bytes']})")
    print(f"md5    {md5} (published {pin['md5']})")
    print(f"sha256 {sha256} (pinned {pin['sha256']})")
    summary += [
        "| | Downloaded | Expected |",
        "| --- | --- | --- |",
        f"| size | {size} | {pin['bytes']} (published) |",
        f"| md5 | `{md5}` | `{pin['md5']}` (published) |",
        f"| sha256 | `{sha256}` | `{pin['sha256']}` (pinned) |",
        "",
    ]
    if size != pin["bytes"] or md5 != pin["md5"]:
        print("FAIL the file is not the one the model's author publishes (size or MD5): not opened")
        summary.append("**FAIL**: size or MD5 differs from the published values; the model was not opened.")
        return ["size or MD5 differs from the published values"]
    if pin["sha256"] is None:
        failures.append(f"sha256 not pinned: pin {sha256} in {files['model']} (size and MD5 match the published file)")
    elif sha256 != pin["sha256"]:
        print("FAIL the SHA-256 differs from the pin: not opened")
        summary.append("**FAIL**: SHA-256 differs from the pin; the model was not opened.")
        return ["SHA-256 differs from the pin"]

    extracted = work / "model"
    try:
        names = safe_extract(archive, extracted)
    except (ValueError, zipfile.BadZipFile) as error:
        return [f"unzip: {error}"]
    print(f"Archive: {len(names)} entries")
    for name in names:
        print(f"  {name}")
    model_dir = extracted / pin["name"]
    if not model_dir.is_dir():
        return [f"the archive has no top-level folder {pin['name']}"]
    notices = [n for n in names if Path(n).name.lower().split(".")[0] in ("license", "copying", "notice", "readme")]
    print(f"Licence or notice files in the archive: {notices or 'none'}")
    # Vosk reads the lookahead graph from graph/ (newer models) or from the model folder itself (older ones).
    graph_dirs = [d for d in (model_dir / "graph", model_dir) if all((d / f).is_file() for f in ("HCLr.fst", "Gr.fst"))]
    lookahead = bool(graph_dirs)
    where = graph_dirs[0].relative_to(extracted).as_posix() if graph_dirs else "none"
    print(f"Lookahead model (HCLr.fst and Gr.fst, needed by grammar mode): {lookahead} (in {where})")
    if not lookahead:
        failures.append("not a lookahead model: Vosk grammar mode would be ignored")

    import vosk  # noqa: PLC0415 - installed by the workflow only

    # 0 keeps Kaldi's LOG and WARNING lines (model loading, "Ignoring word missing in vocabulary") in the job log.
    vosk.SetLogLevel(0)
    model = vosk.Model(str(model_dir))
    found = lambda word: model.vosk_model_find_word(word) >= 0  # noqa: E731

    words = grammar_words(config)
    missing = [word for word in words if not found(word)]
    print("Grammar words:")
    for word in words:
        print(f"  {'ok     ' if word not in missing else 'MISSING'} {word}")
    for word in missing:
        failures.append(f"grammar word not in the vocabulary: {word}")

    command_words = [word for word in command_grammar_words(command_grammar) if word not in words]
    command_missing = [word for word in command_words if not found(word)]
    print(f"Command grammar v{command_grammar['version']}: {len(command_grammar['phrases'])} phrases, "
          f"{len(command_words)} more words:")
    for word in command_words:
        print(f"  {'ok     ' if word not in command_missing else 'MISSING'} {word}")
    for word in command_missing:
        failures.append(f"command grammar word not in the vocabulary: {word}")

    garbage = config["garbage"]
    distractors = [w for phrase in garbage["distractors"] for w in phrase_words(phrase)]
    unk = found(garbage["word"])
    distractors_ok = bool(distractors) and all(found(word) for word in distractors)
    print(f"Garbage path: {garbage['word']} in the vocabulary: {unk}; distractors usable: {distractors_ok}")
    if not unk and not distractors_ok:
        failures.append(f"no garbage path: {garbage['word']} is missing and there are no usable distractors")

    rate = config["audio"]["sampleRateHz"]
    if lookahead and not missing:
        # Smoke test of grammar mode: the wake grammar as the hosts build it (wake phrases, [unk] when the model has
        # it, then the distractors) on one second of silence (expects no wake).
        grammar = config["wake"]["phrases"] + ([garbage["word"]] if unk else []) + garbage["distractors"]
        recognizer = vosk.KaldiRecognizer(model, rate, json.dumps(grammar, ensure_ascii=False))
        recognizer.AcceptWaveform(b"\x00\x00" * rate)
        print(f"Grammar recognizer on 1 s of silence: {recognizer.FinalResult().strip()}")
    if lookahead and not missing and not command_missing:
        recognizer = vosk.KaldiRecognizer(model, rate, json.dumps(command_grammar["phrases"], ensure_ascii=False))
        recognizer.AcceptWaveform(b"\x00\x00" * rate)
        print(f"Command grammar recognizer on 1 s of silence: {recognizer.FinalResult().strip()}")

    info = {word: found(word) for word in dict.fromkeys([config["spokenWakeWord"], *INFO_WORDS.get(language, [])])}
    print("For information (not grammar words):")
    for word, present in info.items():
        print(f"  {'present' if present else 'absent '} {word}")

    summary += [
        "| Grammar word | In the vocabulary |",
        "| --- | --- |",
        *[f"| `{word}` | {'yes' if word not in missing else '**no**'} |" for word in words],
        "",
        f"Command grammar v{command_grammar['version']} ({len(command_grammar['phrases'])} phrases): "
        f"{len(command_words) - len(command_missing)} of {len(command_words)} more words found"
        + (f"; missing: {', '.join(f'`{w}`' for w in command_missing)}" if command_missing else "")
        + ".",
        "",
        f"Lookahead model: {lookahead}. Garbage `{garbage['word']}`: {unk}. Licence or notice files in the archive: "
        f"{', '.join(notices) or 'none'}.",
        "",
        "For information: " + ", ".join(f"`{w}` {'present' if p else 'absent'}" for w, p in info.items()),
        "",
    ]
    return failures


def main(argv):
    if len(argv) < 2:
        print("usage: wake-model-check.py <work dir> [<language> ...]", file=sys.stderr)
        return 2
    work = Path(argv[1])
    languages = json.loads(LANGUAGES_FILE.read_text(encoding="utf-8"))
    wanted = argv[2:] or list(languages)
    unknown = [language for language in wanted if language not in languages]
    if unknown:
        print(f"unknown language(s): {', '.join(unknown)}; wakeLanguages.json has {', '.join(languages)}")
        return 2
    summary = []
    failed = {}
    for language in wanted:
        failures = check_language(language, languages[language], work / language, summary)
        if failures:
            failed[language] = failures
            print(f"FAIL {language}")
            for failure in failures:
                print(f"  - {failure}")
            summary += [f"**FAIL** ({language})", "", *[f"- {failure}" for failure in failures], ""]
        else:
            print(f"OK {language}: every grammar word (wake, yes/no, command grammar) is in the vocabulary and the "
                  "model is the pinned file")
            summary += [f"**OK** ({language})", ""]
    write_summary(summary)
    return 1 if failed else 0


def write_summary(lines):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as out:
            out.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
