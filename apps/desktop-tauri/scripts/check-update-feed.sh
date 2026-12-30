#!/usr/bin/env bash
# Checks the latest.json of a desktop release: `check-update-feed.sh <tag> <latest.json>`.
#
# Every build job of a release writes latest.json, so a lost write would drop a platform, and an app
# whose platform is not there finds no update. macOS is always required; Windows and Linux only when
# the release holds their installer, so a rollback to a release from before they existed still works.
# Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail

tag="$1"
feed="$2"
version="${tag#desktop-tauri-v}"

jq -e --arg v "$version" '.version == $v or .version == ("v" + $v)' "$feed" > /dev/null \
  || { echo "::error::latest.json is not version $version"; exit 1; }

assets="$(gh release view "$tag" -R "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')"
platforms="darwin-aarch64 darwin-x86_64"
has() { grep -q -e "$1\$" <<< "$assets"; }
if has '-setup\.exe'; then platforms="$platforms windows-x86_64"; fi
if has '\.AppImage'; then platforms="$platforms linux-x86_64"; fi
if has '\.deb'; then platforms="$platforms linux-x86_64-deb"; fi
if has '\.rpm'; then platforms="$platforms linux-x86_64-rpm"; fi

echo "Checking: $platforms"
missing=""
for platform in $platforms; do
  jq -e --arg p "$platform" '.platforms[$p].url and .platforms[$p].signature' "$feed" > /dev/null \
    || missing="$missing $platform"
done
if [ -n "$missing" ]; then
  echo "::error::latest.json has no signed entry for:$missing"
  exit 1
fi
