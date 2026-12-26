#!/usr/bin/env bash
# Installs the pinned third-party tools into evals/competitive/tools and downloads the
# squirrelscan binary (checked against the release's SHA256SUMS) into evals/competitive/.bin.
# Lifecycle scripts are skipped: squirrelscan's would self-install into $HOME, and the others
# do not need theirs for what the benchmark runs.
set -euo pipefail
cd "$(dirname "$0")"
npm install --prefix tools --ignore-scripts --no-audit --no-fund
SQ_VERSION=0.0.199
mkdir -p .bin
if [ ! -x .bin/squirrel ]; then
  tmp=$(mktemp -d)
  base="https://github.com/squirrelscan/squirrelscan/releases/download/v${SQ_VERSION}"
  curl -fsSL "$base/squirrel-${SQ_VERSION}-linux-x64" -o "$tmp/squirrel-${SQ_VERSION}-linux-x64"
  curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS"
  (cd "$tmp" && grep " squirrel-${SQ_VERSION}-linux-x64\$" SHA256SUMS | sha256sum -c -)
  install -m 755 "$tmp/squirrel-${SQ_VERSION}-linux-x64" .bin/squirrel
  rm -rf "$tmp"
fi
echo "Chrome for Lighthouse: set CHROME_PATH, or have Playwright's chromium in ~/.cache/ms-playwright."
