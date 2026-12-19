#!/usr/bin/env bash
# The release check for the local speech-to-text sidecar. It runs the three ignored tests that
# touch the real world, against the exact pinned files the app downloads:
#
#   stt_real_sidecar           real sherpa-onnx server + real Parakeet model + real speech; fails
#                              when the reply has no `ys_log_probs` (the confidence gate would
#                              then silently keep every hallucination).
#   stt_real_runtime_download  the manifest URL and SHA-256 against GitHub, extraction, binary path.
#   stt_real_model_file_resume the model host, its redirect and a Range resume.
#
# It is NOT part of verify-rust.sh: it downloads about 670 MB (the runtime archive and the model).
# Run it by hand before a release that touches src-tauri/src/stt/, on Linux x64.
#
# Needs: curl, sha256sum, tar with bzip2, python3, ffmpeg, cargo.
set -euo pipefail

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  echo "verify-stt-real: Linux x64 only (found $(uname -s) $(uname -m))." >&2
  exit 1
fi

for tool in curl sha256sum tar python3 ffmpeg cargo; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "verify-stt-real: '$tool' is required but was not found." >&2
    if [ "$tool" = "ffmpeg" ]; then
      echo "verify-stt-real: ffmpeg resamples the test speech to 16 kHz mono 16-bit." >&2
    fi
    exit 1
  fi
done

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="$APP_DIR/src-tauri/src/stt"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The speech sample is pinned by the model repository revision (see stt-catalog.json). Its SHA-256
# is the Git LFS object id Hugging Face reports for test_wavs/en.wav at that revision (checked
# 2026-12-19); the catalog does not list it because the app never downloads it.
WAV_SHA256="148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6"

# fetch <url> <destination> <sha256>: download, then refuse anything whose hash differs.
fetch() {
  local url="$1" dest="$2" want="$3" got
  echo "verify-stt-real: downloading $(basename "$dest")"
  curl --fail --location --silent --show-error --retry 3 --output "$dest" "$url"
  got="$(sha256sum "$dest" | cut -d' ' -f1)"
  if [ "$got" != "$want" ]; then
    echo "verify-stt-real: SHA-256 mismatch for $(basename "$dest")" >&2
    echo "  expected $want" >&2
    echo "  got      $got" >&2
    exit 1
  fi
}

# The Linux x64 runtime entry, read from src-tauri/src/stt/manifest.rs so nothing is copied by
# hand. Prints "<url> <sha256> <archive_root>" on one line.
RUNTIME_LINE="$(python3 -I - "$SRC_DIR/manifest.rs" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
start = text.index("target: RuntimeTarget::LinuxX64,")
block = text[start:text.index("},", start)]
def field(name):
    m = re.search(name + r':\s*"([^"]+)"', block)
    if not m:
        sys.exit("manifest.rs: no " + name + " in the LinuxX64 entry")
    return m.group(1)
print(field("url"), field("sha256"), field("archive_root"))
PY
)"
read -r RUNTIME_URL RUNTIME_SHA256 RUNTIME_ROOT <<<"$RUNTIME_LINE"

# The pinned revision and the model files, read from stt-catalog.json. Prints the repository and
# revision on the first line, then one "<file> <sha256>" line per file.
CATALOG_LINES="$(python3 -I - "$SRC_DIR/stt-catalog.json" <<'PY'
import json, sys
catalog = json.load(open(sys.argv[1], encoding="utf-8"))
entry = next(m for m in catalog["models"] if m["id"] == "parakeet-tdt-0.6b-v3-int8")
print(entry["source"]["repository"], entry["source"]["revision"])
for f in entry["files"]:
    print(f["file"], f["sha256"])
PY
)"
read -r REPOSITORY REVISION <<<"$(echo "$CATALOG_LINES" | head -n1)"
HF_BASE="https://huggingface.co/$REPOSITORY/resolve/$REVISION"

# Runtime.
mkdir -p "$WORK/archive" "$WORK/extract" "$WORK/model" "$WORK/audio"
fetch "$RUNTIME_URL" "$WORK/archive/runtime.tar.bz2" "$RUNTIME_SHA256"
tar -xjf "$WORK/archive/runtime.tar.bz2" -C "$WORK/extract"
RUNTIME_DIR="$WORK/extract/$RUNTIME_ROOT"
if [ ! -x "$RUNTIME_DIR/bin/sherpa-onnx-offline-websocket-server" ]; then
  echo "verify-stt-real: the archive has no $RUNTIME_ROOT/bin/sherpa-onnx-offline-websocket-server" >&2
  exit 1
fi

# Model files.
while read -r file sha256; do
  fetch "$HF_BASE/$file" "$WORK/model/$file" "$sha256"
done < <(echo "$CATALOG_LINES" | tail -n +2)

# Speech: the upstream sample, resampled to what the test accepts (16 kHz, mono, 16-bit PCM).
fetch "$HF_BASE/test_wavs/en.wav" "$WORK/audio/en-original.wav" "$WAV_SHA256"
ffmpeg -loglevel error -y -i "$WORK/audio/en-original.wav" -ar 16000 -ac 1 -c:a pcm_s16le \
  "$WORK/audio/en.wav"

export RUMIK_STT_RUNTIME_DIR="$RUNTIME_DIR"
export RUMIK_STT_MODEL_DIR="$WORK/model"
export RUMIK_STT_WAV="$WORK/audio/en.wav"

cd "$APP_DIR/src-tauri"
cargo test -- --ignored stt_real_sidecar stt_real_runtime_download stt_real_model_file_resume
echo "verify-stt-real: all three real-world STT checks passed."
