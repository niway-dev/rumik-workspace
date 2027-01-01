#!/usr/bin/env bash
# Keeps the newest desktop releases and deletes the older ones: `prune-releases.sh <served-tag> [keep]`.
#
# Counts published `desktop-tauri-v<x.y.z>` releases by version, not by date, and keeps the newest
# `keep` (3) plus the one the update feed serves, whose files installed apps download. A draft does
# not count; one older than every kept version was abandoned and goes too. Git tags always stay, so
# an old version can still be built. It never touches the `desktop-tauri-latest` feed release or the
# web and CLI releases. Needs GH_TOKEN (contents: write) and GITHUB_REPOSITORY.
set -euo pipefail

served="$1"
keep="${2:-3}"
[[ "$keep" =~ ^[1-9][0-9]*$ ]] || { echo "::error::keep must be a positive number, not $keep"; exit 1; }

# One line per release, newest version first: <tag> <id> <draft>.
releases="$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq '.[] | select(.tag_name | test("^desktop-tauri-v[0-9]+\\.[0-9]+\\.[0-9]+$")) | "\(.tag_name) \(.id) \(.draft)"' \
  | sort -rV)"

published=0
while read -r tag id draft; do
  [ -n "$tag" ] || continue
  if [ "$tag" = "$served" ]; then
    echo "Keep $tag (served by the update feed)"
    if [ "$draft" = "false" ]; then published=$((published + 1)); fi
  elif [ "$published" -ge "$keep" ]; then
    echo "Delete $tag (draft: $draft)"
    gh api -X DELETE "repos/$GITHUB_REPOSITORY/releases/$id" < /dev/null
  else
    echo "Keep $tag (draft: $draft)"
    if [ "$draft" = "false" ]; then published=$((published + 1)); fi
  fi
done <<< "$releases"
