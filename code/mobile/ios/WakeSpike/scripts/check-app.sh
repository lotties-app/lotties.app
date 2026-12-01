#!/usr/bin/env bash
# Guard of the iPhone wake word builds: the prototype (docs/design/51-wake-word.md section 15) and the T10 wake variant
# (section 17, D9).
#   check-app.sh <path/App.app> default    fails if the built app has ANY sign of either: the audio background mode,
#                                          the prototype marker or quick action, the LottiesWakeSpike resource bundle,
#                                          a speech model file, Vosk/Kaldi/prototype code in a binary; or of T10: the
#                                          LottiesWakeBuild marker, a LottiesWake resource bundle, lotties-wake-core.js
#                                          anywhere in the app, LottiesWake code in a binary.
#   check-app.sh <path/App.app> prototype  fails unless the app has ALL of the prototype's signs (proves the checks see
#                                          the prototype).
#   check-app.sh <path/App.app> wake       fails unless the app has ALL of T10's signs (the audio background mode, the
#                                          LottiesWakeBuild marker, the LottiesWake resource bundle, the models,
#                                          lotties-wake-core.js, Vosk and LottiesWake code in a binary) and none of the
#                                          prototype's own (its marker, its quick action, its bundle, its code).
# Runs in the iOS compile check and the mobile release (default), in the prototype workflow (prototype) and in the wake
# workflow (wake; and default on the same app, which must fail). macOS; bash 3.2 compatible (no associative arrays).
set -euo pipefail

app="${1:?usage: check-app.sh <App.app> default|prototype|wake}"
mode="${2:?usage: check-app.sh <App.app> default|prototype|wake}"
test -d "$app" || { echo "::error::$app is not a directory"; exit 1; }
test -f "$app/Info.plist" || { echo "::error::$app/Info.plist is missing"; exit 1; }
case "$mode" in default|prototype|wake) ;; *) echo "::error::mode must be default, prototype or wake"; exit 1 ;; esac

plist="$app/Info.plist"

# Every sign is a variable s_<name>: 1 present, 0 absent.
set_sign() { eval "s_$1=$2"; }
has() { eval "test \"\${s_$1}\" = 1"; }

modes="$(plutil -extract UIBackgroundModes json -o - "$plist" 2>/dev/null || echo '[]')"
if printf '%s' "$modes" | grep '"audio"' >/dev/null; then set_sign audio 1; else set_sign audio 0; fi

if plutil -extract LottiesWakeSpikeBuild raw -o - "$plist" >/dev/null 2>&1; then set_sign spike_marker 1; else set_sign spike_marker 0; fi
if plutil -extract LottiesWakeBuild raw -o - "$plist" >/dev/null 2>&1; then set_sign wake_marker 1; else set_sign wake_marker 0; fi

shortcuts="$(plutil -extract UIApplicationShortcutItems json -o - "$plist" 2>/dev/null || echo '[]')"
if printf '%s' "$shortcuts" | grep 'app.lotties.app.wake-spike' >/dev/null; then set_sign spike_quick_action 1; else set_sign spike_quick_action 0; fi

# Files outside the web assets (public/ is the web app, whose own text may mention the wake model by name).
spike_bundle="$(find "$app" -path "$app/public" -prune -o -name 'LottiesWakeSpike*' -print | sed -n 1p)"
if [ -n "$spike_bundle" ]; then set_sign spike_bundle 1; else set_sign spike_bundle 0; fi
wake_bundle="$(find "$app" -path "$app/public" -prune -o \( -name 'LottiesWake*' ! -name 'LottiesWakeSpike*' \) -print | sed -n 1p)"
if [ -n "$wake_bundle" ]; then set_sign wake_bundle 1; else set_sign wake_bundle 0; fi
model_hit="$(find "$app" -path "$app/public" -prune -o \( -name 'final.mdl' -o -name '*.fst' -o -iname '*vosk*' \) -print | sed -n 1p)"
if [ -n "$model_hit" ]; then set_sign models 1; else set_sign models 0; fi
# The T10 core bundle anywhere in the app, the web assets included (it never belongs in dist/).
core_hit="$(find "$app" -name 'lotties-wake-core.js*' -print | sed -n 1p)"
if [ -n "$core_hit" ]; then set_sign wake_core 1; else set_sign wake_core 0; fi

# Every Mach-O binary of the app (the app, embedded frameworks, the widget extension).
binaries=("$app/$(plutil -extract CFBundleExecutable raw -o - "$plist")")
while IFS= read -r -d '' file; do
  if file -b "$file" | grep 'Mach-O' >/dev/null; then binaries+=("$file"); fi
done < <(find "$app/Frameworks" "$app/PlugIns" -type f -perm -u+x -print0 2>/dev/null || true)
set_sign vosk_code 0
set_sign spike_code 0
set_sign wake_code 0
strings_file="$(mktemp)"
trap 'rm -f "$strings_file"' EXIT
for binary in "${binaries[@]}"; do
  test -f "$binary" || continue
  # Into a file first: grep then reads all of it, so `strings` never dies of a closed pipe (pipefail is on).
  strings -a "$binary" > "$strings_file"
  # Source paths that Kaldi's and Vosk's asserts and logs compile in (__FILE__).
  if grep -E 'vosk-api|vosk_api|kaldi-matrix\.cc|kaldi-error\.cc' "$strings_file" >/dev/null; then set_sign vosk_code 1; fi
  if grep -E 'LottiesWakeSpike|app\.lotties\.app\.wake-spike' "$strings_file" >/dev/null; then set_sign spike_code 1; fi
  # LottiesWake as a module of its own, not only inside the prototype's name.
  if sed 's/LottiesWakeSpike//g' "$strings_file" | grep 'LottiesWake' >/dev/null; then set_sign wake_code 1; fi
done
if has vosk_code || has spike_code; then set_sign vosk_or_spike_code 1; else set_sign vosk_or_spike_code 0; fi

prototype_signs="audio spike_marker spike_quick_action spike_bundle models vosk_or_spike_code"
wake_signs="audio wake_marker wake_bundle models wake_core vosk_code wake_code"
wake_forbidden="spike_marker spike_quick_action spike_bundle spike_code"
all_signs="audio spike_marker spike_quick_action spike_bundle models vosk_or_spike_code wake_marker wake_bundle wake_core wake_code"

echo "Checked $app ($mode): ${#binaries[@]} binaries"
for name in $all_signs vosk_code spike_code; do
  if has "$name"; then echo "  present: $name"; else echo "  absent:  $name"; fi
done

problems=""
case "$mode" in
  default)
    for name in $all_signs; do if has "$name"; then problems="$problems $name"; fi; done
    if [ -n "$problems" ]; then
      echo "::error::This build contains a wake word build (${problems# }). A normal build must never contain it."
      exit 1
    fi
    ;;
  prototype)
    for name in $prototype_signs; do if ! has "$name"; then problems="$problems $name"; fi; done
    if [ -n "$problems" ]; then
      echo "::error::The prototype build lacks: ${problems# }"
      exit 1
    fi
    ;;
  wake)
    for name in $wake_signs; do if ! has "$name"; then problems="$problems missing_$name"; fi; done
    for name in $wake_forbidden; do if has "$name"; then problems="$problems has_$name"; fi; done
    if [ -n "$problems" ]; then
      echo "::error::The wake build is not as expected: ${problems# }"
      exit 1
    fi
    ;;
esac
echo "OK: $mode build as expected."
