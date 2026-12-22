#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$DIR/FlyMy Voice Cursor.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$DIR/Info.plist" "$APP/Contents/Info.plist"
[ -f "$DIR/AppIcon.icns" ] && cp "$DIR/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
[ -d "$DIR/Fonts" ] && cp -R "$DIR/Fonts" "$APP/Contents/Resources/Fonts"
SDK="/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk"
[ -d "$SDK" ] || SDK="/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
swiftc -O -sdk "$SDK" -target arm64-apple-macosx14.0 \
  -framework AppKit -framework AVFoundation -framework CoreGraphics \
  -framework CoreText -framework ImageIO -framework Speech \
  -framework UniformTypeIdentifiers \
  "$DIR/FlyMyVoiceCursor.swift" \
  -o "$APP/Contents/MacOS/FlyMyVoiceCursor"
codesign --force --deep --sign - "$APP"
echo "BUILT: $APP"
if [ "${INSTALL_APPS:-0}" = "1" ]; then
  rm -rf "/Applications/FlyMy Voice Cursor.app"
  cp -R "$APP" "/Applications/FlyMy Voice Cursor.app"
  echo "INSTALLED: /Applications/FlyMy Voice Cursor.app"
fi
