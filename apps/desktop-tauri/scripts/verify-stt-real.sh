#!/usr/bin/env bash
# The release check for the local speech-to-text engine. It runs the ignored tests in
# src-tauri/tests/stt_real.rs: the real app executable as `--stt-worker`, the real Parakeet model
# (the exact files pinned in stt-catalog.json) and the app's own gate, on:
#
#   - 3 s of digital silence and 2 s of low white noise: no transcript;
#   - four 2 ms clicks in 2 s: no transcript (too little voice to decode);
#   - English and Spanish speech made with espeak-ng: the words come back;
#   - the single spoken word "Thanks." (padded with 0.5 s of silence): kept, not dropped.
#
# It is NOT part of verify-rust.sh: it downloads about 670 MB once and loads a 1 GB model. Run it
# by hand before a release that touches src-tauri/src/stt/, on Linux x64.
#
# Needs: curl, sha256sum, python3, cargo, espeak-ng. ffmpeg resamples the speech when present;
# without it the test resamples with the app's own resampler.
#
# Environment:
#   RUMIK_STT_MODEL_DIR  a directory that already holds the four verified files (skips the download)
#   XDG_CACHE_HOME       where the download is cached (default ~/.cache): rumik-stt-real/<revision>
set -euo pipefail

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  echo "verify-stt-real: Linux x64 only (found $(uname -s) $(uname -m))." >&2
  exit 1
fi

for tool in curl sha256sum python3 cargo espeak-ng; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "verify-stt-real: '$tool' is required but was not found." >&2
    exit 1
  fi
done

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CATALOG="$APP_DIR/src-tauri/src/stt/stt-catalog.json"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Prints the repository and revision on the first line, then "<file> <bytes> <sha256>" per file.
CATALOG_LINES="$(python3 -I - "$CATALOG" <<'PY'
import json, sys
catalog = json.load(open(sys.argv[1], encoding="utf-8"))
entry = next(m for m in catalog["models"] if m["id"] == "parakeet-tdt-0.6b-v3-int8")
print(entry["source"]["repository"], entry["source"]["revision"])
for f in entry["files"]:
    print(f["file"], f["bytes"], f["sha256"])
PY
)"
read -r REPOSITORY REVISION <<<"$(printf '%s\n' "$CATALOG_LINES" | head -n 1)"
FILES="$(printf '%s\n' "$CATALOG_LINES" | tail -n +2)"

# check_file <path> <bytes> <sha256>: true when the file has exactly that size and hash.
check_file() {
  [ -f "$1" ] && [ "$(stat -c %s "$1")" = "$2" ] && [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$3" ]
}

MODEL_DIR="${RUMIK_STT_MODEL_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/rumik-stt-real/$REVISION}"
mkdir -p "$MODEL_DIR"
while read -r file bytes sha256; do
  if check_file "$MODEL_DIR/$file" "$bytes" "$sha256"; then
    echo "verify-stt-real: $file verified"
    continue
  fi
  if [ -n "${RUMIK_STT_MODEL_DIR:-}" ] && [ -f "$MODEL_DIR/$file" ]; then
    echo "verify-stt-real: $file in RUMIK_STT_MODEL_DIR does not match the catalog" >&2
    exit 1
  fi
  echo "verify-stt-real: downloading $file"
  curl --fail --location --silent --show-error --retry 3 \
    --output "$MODEL_DIR/$file.part" \
    "https://huggingface.co/$REPOSITORY/resolve/$REVISION/$file"
  if ! check_file "$MODEL_DIR/$file.part" "$bytes" "$sha256"; then
    echo "verify-stt-real: size or SHA-256 mismatch for $file" >&2
    rm -f "$MODEL_DIR/$file.part"
    exit 1
  fi
  mv "$MODEL_DIR/$file.part" "$MODEL_DIR/$file"
done <<<"$FILES"

# speak <voice> <text> <name>: espeak-ng writes 22.05 kHz; ffmpeg turns it into 16 kHz mono
# 16-bit when present, else the test resamples.
speak() {
  espeak-ng -v "$1" -s 150 -w "$WORK/$3.raw.wav" "$2"
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -loglevel error -y -i "$WORK/$3.raw.wav" -ar 16000 -ac 1 -sample_fmt s16 "$WORK/$3.wav"
  else
    mv "$WORK/$3.raw.wav" "$WORK/$3.wav"
  fi
}
speak en "The quick brown fox jumps over the lazy dog" en
speak es "Hola, esto es una prueba de dictado" es
speak en "Thanks." short

cd "$APP_DIR/src-tauri"
RUMIK_STT_MODEL_DIR="$MODEL_DIR" \
RUMIK_STT_WAV_EN="$WORK/en.wav" \
RUMIK_STT_WAV_ES="$WORK/es.wav" \
RUMIK_STT_WAV_SHORT="$WORK/short.wav" \
  cargo test --test stt_real -- --ignored --nocapture --test-threads=1
echo "verify-stt-real: OK"
