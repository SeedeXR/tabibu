#!/usr/bin/env bash
# Manual local build of the Tabibu desktop app. Always stamps the version from
# the root VERSION file first (single source of truth), then runs `tauri build`.
#
#   ./scripts/build-app.sh            # universal release .app + DMG (distributable)
#   ./scripts/build-app.sh --native   # release, host arch only (faster)
#   ./scripts/build-app.sh --debug    # quick unoptimized build for testing
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

./scripts/sync-version.sh >/dev/null
VER="$(tr -d '[:space:]' < VERSION)"

UNIVERSAL=0
case "${1:-universal}" in
  --debug)        BUILD=(--debug);                             SUB="debug/bundle";                       LABEL="debug" ;;
  --native)       BUILD=();                                    SUB="release/bundle";                     LABEL="native release" ;;
  universal|"")   BUILD=(--target universal-apple-darwin);     SUB="universal-apple-darwin/release/bundle"; LABEL="universal release"; UNIVERSAL=1 ;;
  -h|--help)      echo "usage: build-app.sh [--debug|--native|universal]"; exit 0 ;;
  *)              echo "unknown option: $1 (try --debug, --native, or no arg)"; exit 1 ;;
esac

# Universal needs both arches; install them (no-op if already present).
# `if` (not `... && ...`) so a false test never trips `set -e`.
if [ "$UNIVERSAL" = 1 ]; then
  rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null
fi

cd app
[ -d node_modules ] || npm install   # Tauri CLI (frontend is static, no bundler)

# A failed DMG step leaves tauri's read-write image (bundle/macos/rw.*.dmg)
# mounted, and that stale mount makes the NEXT bundle_dmg.sh fail too. Detach
# only those images — ones from this checkout's build folder.
# detach_images PREFIX REGEX: detach every attached image whose path starts
# with PREFIX and whose remainder matches REGEX (via its whole-disk device, so
# the image itself detaches). A busy one is reported, never fatal.
detach_images() {
  hdiutil info | awk -v pre="$1" -v re="$2" '
    /^image-path/ { img = $0; sub(/^image-path *: /, "", img)
                    mine = index(img, pre) == 1 && substr(img, length(pre) + 1) ~ re }
    mine && match($1, /^\/dev\/disk[0-9]+/) { print substr($1, RSTART, RLENGTH); mine = 0 }' |
    while read -r dev; do
      if hdiutil detach "$dev" -force >/dev/null 2>&1; then
        echo "  (detached $dev)"
      else
        echo "  ⚠ couldn't detach $dev"
      fi
    done
}
detach_images "$ROOT/app/src-tauri/target/" '/rw\.[^/]*\.dmg$'

IDENTITY="Tabibu Local Signing"
has_identity() { security find-identity -v -p codesigning 2>/dev/null | grep -qF "$IDENTITY"; }
# The designated requirement TCC keys Full Disk Access on: cert-based (stable
# across builds) or a per-build cdhash (ad-hoc — every install loses the grant).
stable_signed() { codesign -d -r- "$1" 2>&1 | grep -q "certificate leaf"; }
# Let tauri sign with the stable identity BEFORE it bundles the DMG, so the .app
# and the DMG's copy carry the SAME signature — an ad-hoc DMG app drops Full
# Disk Access on install. A caller's own APPLE_SIGNING_IDENTITY (a Developer ID
# release, docs/release.md) always wins. If the keychain won't unlock, tauri
# signs ad-hoc and the verification below refuses the result.
if [ -z "${APPLE_SIGNING_IDENTITY:-}" ] && has_identity && "$ROOT/scripts/dev-sign.sh" --unlock; then
  export APPLE_SIGNING_IDENTITY="$IDENTITY"
fi

echo "▶ building Tabibu v$VER — $LABEL"
# `${BUILD[@]+...}` so an empty array (--native) doesn't trip `set -u` on bash 3.2.
# Fail-soft: `tauri build` bundles the .app BEFORE the DMG, and DMG bundling
# (bundle_dmg.sh) can fail on its own (e.g. a stale mounted volume) — that must
# NOT skip the stable re-sign below, or the app ships ad-hoc and loses Full Disk
# Access. We tolerate a non-zero exit ONLY if this run wrote a FRESH bundle; a
# real compile failure leaves a stale/absent bundle and must still fail hard
# (else we'd sign and ship a stale app). `ref` marks the build start for the
# freshness test (find -newer, robust to bundle-dir mtime semantics).
ref="$(mktemp)"; trap 'rm -f "$ref"' EXIT
set +e
npx tauri build ${BUILD[@]+"${BUILD[@]}"}
build_rc=$?
set -e

bundle="$ROOT/app/src-tauri/target/$SUB"

# Stable local signing: if you've created the self-signed identity (once, via
# scripts/dev-sign.sh), re-sign the built app with it so macOS keeps Full Disk
# Access + Notification grants across rebuilds. No Apple account needed; this
# only affects this Mac. Otherwise the app stays ad-hoc signed.
APP="$(find "$bundle/macos" -maxdepth 1 -name '*.app' 2>/dev/null | head -1)"
if [ -n "$APP" ] && [ -z "$(find "$APP" -newer "$ref" -print -quit 2>/dev/null)" ]; then
  APP=""   # stale bundle from a prior build — this run wrote nothing into it
fi
if [ -z "$APP" ]; then
  echo "✗ tauri build failed (exit $build_rc): no fresh .app was produced." >&2
  exit "$build_rc"
fi
if [ "$build_rc" -ne 0 ]; then
  echo "⚠ tauri build exited $build_rc (likely DMG bundling) — a fresh .app was produced; signing it and continuing."
fi
# A DMG this run didn't write (its bundling failed) is a stale, possibly ad-hoc
# leftover — delete it rather than list or ship it.
[ -d "$bundle/dmg" ] && find "$bundle/dmg" -maxdepth 1 -name '*.dmg' ! -newer "$ref" -delete
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ] || has_identity; then
  # Verify, don't assume: an ad-hoc app (or DMG) silently costs the user their
  # Full Disk Access grant on install, so that is a build failure, not a tip.
  unlock_hint="(if the signing keychain won't unlock: ./scripts/dev-sign.sh --remove && ./scripts/dev-sign.sh, then grant Full Disk Access once more)"
  stable_signed "$APP" || { echo "✗ $APP is not signed with a stable identity — refusing to ship it. $unlock_hint" >&2; exit 1; }
  for dmg in "$bundle"/dmg/*.dmg; do
    [ -f "$dmg" ] || continue
    detach_images "$dmg" '^$'   # already open (Finder) → a read-only attach would fail
    mnt="$(mktemp -d)"
    if ! hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$dmg" >/dev/null 2>&1; then
      rmdir "$mnt"; echo "✗ couldn't mount $(basename "$dmg") to verify its signature." >&2; exit 1
    fi
    ok=0; stable_signed "$mnt/$(basename "$APP")" && ok=1
    hdiutil detach "$mnt" >/dev/null 2>&1 || true
    [ "$ok" = 1 ] || { echo "✗ $(basename "$dmg") holds an ad-hoc app — installing from it would drop Full Disk Access. $unlock_hint" >&2; exit 1; }
  done
  SIGNED=1
fi

echo
echo "✓ Tabibu v$VER built — $LABEL"
[ -n "$APP" ] && echo "  app: $APP"
[ -d "$bundle/dmg" ] && find "$bundle/dmg" -maxdepth 1 -name "*.dmg" -exec echo "  dmg: {}" \;
echo
if [ "${SIGNED:-0}" = 1 ]; then
  echo "Signed with your local identity — a granted Full Disk Access survives rebuilds."
else
  echo "Ad-hoc signed (no Developer ID). Tip: run ./scripts/dev-sign.sh once, then rebuild —"
  echo "Full Disk Access & notifications then survive rebuilds (no Apple account needed)."
fi
echo "On other Macs it's still unsigned: open via right-click → Open."
