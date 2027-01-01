#!/usr/bin/env bash
# Windows dev helper (Git Bash): rebuild the bundle, refresh release/win-unpacked, stamp the HopMap
# icon + names on the exe, and relaunch. Replaces the manual steps of AGENTS.md; electron-builder's
# full `npm run dist` needs symlink privileges here (winCodeSign), this does not.
set -euo pipefail
cd "$(dirname "$0")/.."

D=release/win-unpacked
EXE="$D/HopMap Viewer.exe"

npm run build
taskkill //IM "HopMap Viewer.exe" //F >/dev/null 2>&1 || true

# (Re)copy the Electron runtime when it is missing or its version changed, or when it is the one of electron-builder
# (an app.asar is next to it): its fuses allow app.asar only, and would refuse resources/app/ below.
if [ ! -f "$EXE" ] || [ -f "$D/resources/app.asar" ] || ! cmp -s node_modules/electron/dist/version "$D/version"; then
  mkdir -p "$D"
  cp -r node_modules/electron/dist/. "$D/"
  mv -f "$D/electron.exe" "$EXE"
fi

A="$D/resources/app"
mkdir -p "$A"
rm -rf "$A/electron" "$A/public" "$A/src" "$A/node_modules"
cp -r electron public server.js package.json "$A/"
mkdir -p "$A/src" && cp -r src/i18n "$A/src/"   # the main process reads the catalogues (dialog, menu)
mkdir -p "$A/node_modules" && cp -r node_modules/pond-desktop "$A/node_modules/"
rm -f "$D/resources/app.asar"   # would shadow resources/app/ (stale build)

# rcedit ships in electron-builder's cache (downloaded by an earlier `npm run dist`).
RCEDIT=$(ls -t "$HOME"/AppData/Local/electron-builder/Cache/winCodeSign/*/rcedit-x64.exe 2>/dev/null | head -1 || true)
if [ -n "$RCEDIT" ]; then
  "$RCEDIT" "$EXE" \
    --set-icon electron/icon.ico \
    --set-version-string ProductName "HopMap Viewer" \
    --set-version-string FileDescription "HopMap Viewer" \
    --set-version-string OriginalFilename "HopMap Viewer.exe"
  echo "exe icon stamped"
else
  echo "WARNING: rcedit not found, the exe keeps Electron's icon" >&2
fi

cmd //c start "" "release\\win-unpacked\\HopMap Viewer.exe"
echo launched
