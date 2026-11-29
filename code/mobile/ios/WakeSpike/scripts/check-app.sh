#!/usr/bin/env bash
# Guard of the iPhone wake word prototype (docs/design/51-wake-word.md section 15).
#   check-app.sh <path/App.app> default    fails if the built app has ANY sign of the prototype: the audio background
#                                          mode, the prototype marker or quick action, the LottiesWakeSpike resource
#                                          bundle, a speech model file, or Vosk/Kaldi/prototype code in a binary.
#   check-app.sh <path/App.app> prototype  fails unless the app has ALL of them (proves the checks see the prototype).
# Runs in the iOS compile check and the mobile release (default) and in the prototype workflow (prototype). macOS.
set -euo pipefail

app="${1:?usage: check-app.sh <App.app> default|prototype}"
mode="${2:?usage: check-app.sh <App.app> default|prototype}"
test -d "$app" || { echo "::error::$app is not a directory"; exit 1; }
test -f "$app/Info.plist" || { echo "::error::$app/Info.plist is missing"; exit 1; }
case "$mode" in default|prototype) ;; *) echo "::error::mode must be default or prototype"; exit 1 ;; esac

plist="$app/Info.plist"
found=()
missing=()
signal() {
  # signal <name> <0|1 present>
  if [ "$2" = 1 ]; then found+=("$1"); else missing+=("$1"); fi
}

modes="$(plutil -extract UIBackgroundModes json -o - "$plist" 2>/dev/null || echo '[]')"
if printf '%s' "$modes" | grep '"audio"' >/dev/null; then signal "UIBackgroundModes audio" 1; else signal "UIBackgroundModes audio" 0; fi

if plutil -extract LottiesWakeSpikeBuild raw -o - "$plist" >/dev/null 2>&1; then
  signal "LottiesWakeSpikeBuild marker" 1
else
  signal "LottiesWakeSpikeBuild marker" 0
fi

shortcuts="$(plutil -extract UIApplicationShortcutItems json -o - "$plist" 2>/dev/null || echo '[]')"
if printf '%s' "$shortcuts" | grep 'app.lotties.app.wake-spike' >/dev/null; then
  signal "wake test quick action" 1
else
  signal "wake test quick action" 0
fi

# Files outside the web assets (public/ is the web app, whose own text may mention the wake model by name).
bundle_hit="$(find "$app" -path "$app/public" -prune -o -name 'LottiesWakeSpike*' -print | sed -n 1p)"
if [ -n "$bundle_hit" ]; then signal "LottiesWakeSpike resource bundle" 1; else signal "LottiesWakeSpike resource bundle" 0; fi
model_hit="$(find "$app" -path "$app/public" -prune -o \( -name 'final.mdl' -o -name '*.fst' -o -iname '*vosk*' \) -print | sed -n 1p)"
if [ -n "$model_hit" ]; then signal "speech model files" 1; else signal "speech model files" 0; fi

# Every Mach-O binary of the app (the app, embedded frameworks, the widget extension).
binaries=("$app/$(plutil -extract CFBundleExecutable raw -o - "$plist")")
while IFS= read -r -d '' file; do
  if file -b "$file" | grep 'Mach-O' >/dev/null; then binaries+=("$file"); fi
done < <(find "$app/Frameworks" "$app/PlugIns" -type f -perm -u+x -print0 2>/dev/null || true)
code_hit=""
for binary in "${binaries[@]}"; do
  test -f "$binary" || continue
  # Source paths that Kaldi's and Vosk's asserts and logs compile in (__FILE__), and the prototype's own names.
  # grep without -q reads all of its input, so `strings` never dies of a closed pipe (pipefail is on).
  if strings -a "$binary" | grep -E 'vosk-api|vosk_api|kaldi-matrix\.cc|kaldi-error\.cc|LottiesWakeSpike|app\.lotties\.app\.wake-spike' >/dev/null; then
    code_hit="$binary"
    break
  fi
done
if [ -n "$code_hit" ]; then signal "Vosk or prototype code in a binary" 1; else signal "Vosk or prototype code in a binary" 0; fi

echo "Checked $app ($mode): ${#binaries[@]} binaries"
for item in ${found[@]+"${found[@]}"}; do echo "  present: $item"; done
for item in ${missing[@]+"${missing[@]}"}; do echo "  absent:  $item"; done

if [ "$mode" = default ] && [ "${#found[@]}" -gt 0 ]; then
  echo "::error::This build contains the wake word prototype (${found[*]}). A normal build must never contain it."
  exit 1
fi
if [ "$mode" = prototype ] && [ "${#missing[@]}" -gt 0 ]; then
  echo "::error::The prototype build lacks: ${missing[*]}"
  exit 1
fi
echo "OK: $mode build as expected."
