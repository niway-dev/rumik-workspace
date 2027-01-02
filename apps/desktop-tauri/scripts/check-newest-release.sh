#!/usr/bin/env bash
# Fails when a desktop release newer than <tag> is already published, so re-running the jobs of an
# old release cannot take installed apps back to its version.
#
# Usage: GITHUB_REPOSITORY=<owner/repo> check-newest-release.sh <tag>
set -euo pipefail

tag="$1"
published="$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq '.[] | select(.draft == false) | .tag_name | select(test("^desktop-tauri-v[0-9]+\\.[0-9]+\\.[0-9]+$"))')"
newest="$(printf '%s\n' "$published" "$tag" | sort -V | tail -n 1)"
if [ "$newest" != "$tag" ]; then
  echo "::error::$newest is already published, which is newer than $tag"
  exit 1
fi
