#!/bin/sh
set -eu
root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
cd "$root"

# The host may generate declarations during checks. Keep the checkout clean.
scratch=$(mktemp -d "${TMPDIR:-/tmp}/perch-check.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
cp -R mods "$scratch/mods"
for mod in "$scratch"/mods/perch*; do
  HERDR_APP_HOME="$scratch" herdr-app check "$mod"
done

for suite in tests/verify.mjs tests/test-*.cjs tests/test-*.mjs; do
  node "$suite" "$root"
done
/usr/bin/python3 -B -Es tests/test-history.py "$root"
