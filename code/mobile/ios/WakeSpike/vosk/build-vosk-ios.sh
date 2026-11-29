#!/usr/bin/env bash
# Builds the Vosk speech engine for iOS (arm64 iPhone) from source: OpenFST, the Kaldi libraries Vosk uses and the
# Vosk API, all from the commits pinned in sources.env (each checked against its commit and tree id), with Apple's
# Accelerate framework as BLAS/LAPACK. Output (the first argument, created):
#   libvosk.xcframework/   static library, ios-arm64 slice only (the prototype is built for iPhone, not the simulator)
#   include/vosk_api.h     the C API header of the same commit
#   LICENSES/              COPYING of vosk-api, the Kaldi fork and the OpenFST fork (all Apache-2.0)
#   BUILDINFO.json         pins, toolchain, size and SHA-256 of the library
# Runs on a macOS GitHub runner (.github/workflows/ios-wake-spike.yml); no secret, nothing is uploaded from here.
# Alpha Cephei publishes no iOS build ("Available on request", https://alphacephei.com/vosk/install), and no
# third-party binary is used. docs/design/51-wake-word.md section 15.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=sources.env
source "$here/sources.env"

out="${1:?usage: build-vosk-ios.sh <output-dir> [work-dir]}"
work="${2:-${RUNNER_TEMP:-/tmp}/vosk-ios-work}"
jobs="${JOBS:-$(sysctl -n hw.ncpu)}"
mkdir -p "$out" "$work"
out="$(cd "$out" && pwd)"
work="$(cd "$work" && pwd)"

log() { printf '\n==> %s\n' "$*"; }

for tool in git make autoreconf automake xcrun; do
  command -v "$tool" >/dev/null || { echo "::error::$tool is missing (brew install autoconf automake libtool)"; exit 1; }
done
libtoolize_bin="$(command -v glibtoolize || command -v libtoolize || true)"
test -n "$libtoolize_bin" || { echo "::error::libtoolize is missing (brew install libtool)"; exit 1; }
export LIBTOOLIZE="$libtoolize_bin"

# --- Sources: fetch exactly the pinned commit and check commit and tree ids ------------------------------------
fetch() {
  local name="$1" repo="$2" commit="$3" tree="$4" dir="$work/src/$1"
  log "Fetching $name $commit"
  rm -rf "$dir"
  git init -q "$dir"
  git -C "$dir" fetch -q --depth 1 "$repo" "$commit"
  git -C "$dir" -c advice.detachedHead=false checkout -q FETCH_HEAD
  local got_commit got_tree
  got_commit="$(git -C "$dir" rev-parse HEAD)"
  got_tree="$(git -C "$dir" rev-parse 'HEAD^{tree}')"
  test "$got_commit" = "$commit" || { echo "::error::$name: commit $got_commit, expected $commit"; exit 1; }
  test "$got_tree" = "$tree" || { echo "::error::$name: tree $got_tree, expected $tree"; exit 1; }
  echo "$name: commit $got_commit, tree $got_tree (both match the pin)"
}
fetch vosk-api "$VOSK_API_REPO" "$VOSK_API_COMMIT" "$VOSK_API_TREE"
fetch kaldi "$KALDI_REPO" "$KALDI_COMMIT" "$KALDI_TREE"
fetch openfst "$OPENFST_REPO" "$OPENFST_COMMIT" "$OPENFST_TREE"

# --- Toolchain: Xcode's clang for iPhone (arm64, iphoneos SDK) -------------------------------------------------
sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
sdk_version="$(xcrun --sdk iphoneos --show-sdk-version)"
target="arm64-apple-ios${IOS_MIN}"
mkdir -p "$work/bin" "$work/local"
cat > "$work/bin/ios-cc" <<EOF
#!/bin/sh
exec "$(xcrun --sdk iphoneos -f clang)" -target $target -isysroot "$sdk" -Qunused-arguments "\$@"
EOF
cat > "$work/bin/ios-c++" <<EOF
#!/bin/sh
exec "$(xcrun --sdk iphoneos -f clang++)" -target $target -isysroot "$sdk" -Qunused-arguments "\$@"
EOF
chmod +x "$work/bin/ios-cc" "$work/bin/ios-c++"
ar_bin="$(xcrun --sdk iphoneos -f ar)"
# Old C++ library parts these sources may still use, which libc++ hides in C++17 unless asked (harmless if unused).
libcxx_compat="-D_LIBCPP_ENABLE_CXX17_REMOVED_UNARY_BINARY_FUNCTION -D_LIBCPP_ENABLE_CXX17_REMOVED_RANDOM_SHUFFLE"
libcxx_compat="$libcxx_compat -D_LIBCPP_ENABLE_CXX17_REMOVED_BINDERS -D_LIBCPP_ENABLE_CXX17_REMOVED_AUTO_PTR"
ranlib_bin="$(xcrun --sdk iphoneos -f ranlib)"
echo "SDK iphoneos $sdk_version, target $target, $jobs jobs"

# --- OpenFST (static, no binaries; ngram and lookahead FSTs as in Vosk's Android build) -------------------------
log "OpenFST"
cd "$work/src/openfst"
# configure.ac asks automake for -Werror: a newer automake's warnings must not stop the build (no code changes).
sed -i '' 's/ -Werror//' configure.ac
autoreconf -fi >/dev/null 2>"$work/autoreconf.log" || { cat "$work/autoreconf.log"; exit 1; }
CC="$work/bin/ios-cc" CXX="$work/bin/ios-c++" AR="$ar_bin" RANLIB="$ranlib_bin" \
  CFLAGS="-O3 -g0" CXXFLAGS="-O3 -g0 -w -DFST_NO_DYNAMIC_LINKING $libcxx_compat" \
  ./configure --prefix="$work/local" --build="$(uname -m)-apple-darwin" --host=arm-apple-darwin \
    --enable-static --disable-shared --with-pic --disable-bin \
    --enable-lookahead-fsts --enable-ngram-fsts >/dev/null || { tail -60 config.log; exit 1; }
make -j"$jobs" >/dev/null
make install >/dev/null
test -f "$work/local/lib/libfst.a" && test -f "$work/local/lib/libfstngram.a" \
  || { echo "::error::OpenFST did not produce libfst.a and libfstngram.a"; ls -l "$work/local/lib"; exit 1; }

# --- Kaldi: a hand-written kaldi.mk (static, Accelerate's CLAPACK, no CUDA) instead of ./configure, whose Darwin
# profile targets macOS (-msse) and cannot cross-compile for iOS; only the libraries Vosk links are built ----------
log "Kaldi"
kaldi_src="$work/src/kaldi/src"
cat > "$kaldi_src/kaldi.mk" <<EOF
# Written by build-vosk-ios.sh (iOS arm64, static, Accelerate CLAPACK, no CUDA).
CONFIGURE_VERSION := 14
CXX = $work/bin/ios-c++
AR = $ar_bin
AS = as
RANLIB = $ranlib_bin
ARCH = arm64
DEBUG_LEVEL = 1
DOUBLE_PRECISION = 0
OPENFSTINC = $work/local/include
OPENFSTLIBS = $work/local/lib/libfst.a
OPENFSTLDFLAGS =
WITH_CUDADECODER = false
CXXFLAGS = -std=c++17 -I.. -I\$(OPENFSTINC) -O3 -g0 -w \$(EXTRA_CXXFLAGS) $libcxx_compat \\
           -DKALDI_DOUBLEPRECISION=\$(DOUBLE_PRECISION) -DHAVE_EXECINFO_H=1 -DHAVE_CXXABI_H -DHAVE_CLAPACK \\
           -DFST_NO_DYNAMIC_LINKING -pthread
LDFLAGS =
LDLIBS =
EOF
kaldi_libs="base matrix util cudamatrix tree gmm transform hmm lat fstext feat decoder chain nnet2 nnet3 ivector lm rnnlm online2"
for dir in $kaldi_libs; do
  echo "kaldi-$dir"
  make -C "$kaldi_src/$dir" -j"$jobs" "kaldi-$dir.a" >/dev/null
done

# --- Vosk API: its six sources (vosk-api src/Makefile VOSK_SOURCES), compiled as for the Accelerate build ---------
log "Vosk API"
vosk_src="$work/src/vosk-api/src"
mkdir -p "$work/vosk-obj"
for name in recognizer language_model model spk_model vosk_api postprocessor; do
  echo "$name.cc"
  "$work/bin/ios-c++" -std=c++17 -O3 -g0 -w -DFST_NO_DYNAMIC_LINKING -DHAVE_CLAPACK $libcxx_compat \
    -I"$vosk_src" -I"$kaldi_src" -I"$work/local/include" \
    -c "$vosk_src/$name.cc" -o "$work/vosk-obj/$name.o"
done

# --- One static library -----------------------------------------------------------------------------------------
log "libvosk.a"
rm -rf "$out/lib" "$out/include" "$out/LICENSES" "$out/libvosk.xcframework"
mkdir -p "$out/lib" "$out/include" "$out/LICENSES"
kaldi_archives=()
for dir in $kaldi_libs; do kaldi_archives+=("$kaldi_src/$dir/kaldi-$dir.a"); done
xcrun libtool -static -no_warning_for_no_symbols -o "$out/lib/libvosk.a" \
  "$work"/vosk-obj/*.o "${kaldi_archives[@]}" "$work/local/lib/libfst.a" "$work/local/lib/libfstngram.a" \
  2>"$work/libtool.log" || { cat "$work/libtool.log"; exit 1; }
cp "$vosk_src/vosk_api.h" "$out/include/vosk_api.h"
cp "$work/src/vosk-api/COPYING" "$out/LICENSES/vosk-api-COPYING"
cp "$work/src/kaldi/COPYING" "$out/LICENSES/kaldi-COPYING"
cp "$work/src/openfst/COPYING" "$out/LICENSES/openfst-COPYING"

# --- Link check: a small iPhone program that calls every function the prototype uses must link with no missing
# symbol (it is linked, never run) ----------------------------------------------------------------------------------
log "Link check"
cat > "$work/link-check.c" <<'EOF'
#include "vosk_api.h"
int main(void) {
  vosk_set_log_level(-1);
  VoskModel *model = vosk_model_new("/nonexistent");
  if (model == 0) return 1;
  int word = vosk_model_find_word(model, "lotes");
  VoskRecognizer *wake = vosk_recognizer_new_grm(model, 16000.0f, "[\"lotes\", \"[unk]\"]");
  vosk_recognizer_set_words(wake, 1);
  vosk_recognizer_set_partial_words(wake, 1);
  short samples[160] = {0};
  int state = vosk_recognizer_accept_waveform_s(wake, samples, 160);
  const char *a = vosk_recognizer_partial_result(wake);
  const char *b = vosk_recognizer_result(wake);
  const char *c = vosk_recognizer_final_result(wake);
  vosk_recognizer_reset(wake);
  vosk_recognizer_free(wake);
  VoskRecognizer *free_form = vosk_recognizer_new(model, 16000.0f);
  vosk_recognizer_free(free_form);
  vosk_model_free(model);
  return word + state + (a != 0) + (b != 0) + (c != 0);
}
EOF
"$work/bin/ios-cc" -O2 -I"$out/include" "$work/link-check.c" -L"$out/lib" -lvosk -lc++ -framework Accelerate \
  -o "$work/link-check"
xcrun lipo -info "$work/link-check"
echo "Link check passed: every Vosk function the prototype calls resolves (libc++ and Accelerate only)."

# --- XCFramework ------------------------------------------------------------------------------------------------
log "XCFramework"
xcodebuild -create-xcframework -library "$out/lib/libvosk.a" -output "$out/libvosk.xcframework" >/dev/null
lib_bytes="$(stat -f%z "$out/lib/libvosk.a")"
lib_sha="$(shasum -a 256 "$out/lib/libvosk.a" | awk '{print $1}')"
xcode="$(xcodebuild -version | tr '\n' ' ' | sed 's/ *$//')"
cat > "$out/BUILDINFO.json" <<EOF
{
  "library": "libvosk.a",
  "platform": "ios-arm64",
  "iosMin": "$IOS_MIN",
  "sdk": "iphoneos $sdk_version",
  "xcode": "$xcode",
  "bytes": $lib_bytes,
  "sha256": "$lib_sha",
  "blas": "Apple Accelerate",
  "sources": {
    "vosk-api": { "repo": "$VOSK_API_REPO", "commit": "$VOSK_API_COMMIT", "tree": "$VOSK_API_TREE", "license": "Apache-2.0" },
    "kaldi": { "repo": "$KALDI_REPO", "commit": "$KALDI_COMMIT", "tree": "$KALDI_TREE", "license": "Apache-2.0" },
    "openfst": { "repo": "$OPENFST_REPO", "commit": "$OPENFST_COMMIT", "tree": "$OPENFST_TREE", "license": "Apache-2.0" }
  }
}
EOF
rm -rf "$out/lib"
cat "$out/BUILDINFO.json"
du -sh "$out/libvosk.xcframework"
