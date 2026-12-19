#!/bin/bash
# Builds "Church Control.app" (universal: Apple silicon + Intel), plus a .dmg and a .zip, in dist/.
# Runs on a Mac with Xcode or the command-line tools. Usage: mac/build-app.sh [version]
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
VERSION=${1:-$(node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)}
VERSION=${VERSION#v}
NODE_VERSION=${NODE_VERSION:-22.12.0}
OUT=$ROOT/dist
WORK=$OUT/work
APP="$OUT/Church Control.app"
C=$APP/Contents

rm -rf "$APP" "$WORK"; mkdir -p "$WORK" "$C/MacOS" "$C/Helpers" "$C/Resources/app"

echo "== Node.js $NODE_VERSION (arm64 + x64 → universal)"
for arch in arm64 x64; do
  f=node-v$NODE_VERSION-darwin-$arch
  [ -f "$OUT/cache/$f.tar.gz" ] || { mkdir -p "$OUT/cache"; curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$f.tar.gz" -o "$OUT/cache/$f.tar.gz"; }
  tar -xzf "$OUT/cache/$f.tar.gz" -C "$WORK" "$f/bin/node" "$f/LICENSE"
done
lipo -create "$WORK/node-v$NODE_VERSION-darwin-arm64/bin/node" "$WORK/node-v$NODE_VERSION-darwin-x64/bin/node" -output "$C/Helpers/node"
cp "$WORK/node-v$NODE_VERSION-darwin-arm64/LICENSE" "$C/Resources/NODE-LICENSE"

echo "== Audio engine (universal)"
make -C engine clean >/dev/null 2>&1 || true
make -C engine CC="clang -arch arm64 -arch x86_64"
lipo -info engine/build/ccaudio

echo "== Server and web files"
A=$C/Resources/app
cp package.json README.md BLOCKS.md "$A/"
cp -R server web blocks "$A/"
[ -d designs ] && cp -R designs "$A/"
mkdir -p "$A/engine/build" && cp engine/build/ccaudio "$A/engine/build/"
mkdir -p "$A/node_modules"
# ws for WebSockets; ssh2 (pure JS) and its deps for "Send to Crestron panel".
# ssh2's optional native add-ons (cpu-features, nan, buildcheck) stay out: it works without them.
for m in ws ssh2 asn1 safer-buffer bcrypt-pbkdf tweetnacl; do cp -R "node_modules/$m" "$A/node_modules/"; done
find "$A" -name .DS_Store -delete

echo "== Launcher"
for arch in arm64 x86_64; do
  swiftc -O -target $arch-apple-macos12.0 mac/Launcher.swift -o "$WORK/launcher-$arch"
done
lipo -create "$WORK/launcher-arm64" "$WORK/launcher-x86_64" -output "$C/MacOS/Church Control"
sed "s/__VERSION__/$VERSION/g" mac/Info.plist > "$C/Info.plist"
printf 'APPL????' > "$C/PkgInfo"

echo "== Icon"
IS=$WORK/AppIcon.iconset; mkdir -p "$IS"
for s in 16 32 128 256 512; do
  sips -z $s $s mac/AppIcon.png --out "$IS/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) mac/AppIcon.png --out "$IS/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$IS" -o "$C/Resources/AppIcon.icns"

echo "== Sign (ad-hoc)"
codesign --force -s - "$C/Helpers/node"
codesign --force -s - "$A/engine/build/ccaudio"
codesign --force -s - "$APP"
codesign --verify --deep --strict "$APP" && echo "signature ok"

echo "== Package"
NAME="Church-Control-$VERSION-mac"
rm -f "$OUT/$NAME.zip" "$OUT/$NAME.dmg"
ditto -c -k --keepParent "$APP" "$OUT/$NAME.zip"
DMG=$WORK/dmg; mkdir -p "$DMG"; cp -R "$APP" "$DMG/"; ln -s /Applications "$DMG/Applications"
# hdiutil sometimes fails with "Resource busy" while macOS scans the new files: wait and try again.
for try in 1 2 3 4 5; do
  hdiutil create -volname "Church Control" -srcfolder "$DMG" -ov -format UDZO "$OUT/$NAME.dmg" >/dev/null && break
  [ "$try" = 5 ] && { echo "hdiutil failed 5 times"; exit 1; }
  echo "hdiutil failed (try $try), retrying…"; sleep $((try * 5))
done
rm -rf "$WORK"
ls -lh "$OUT"/*.zip "$OUT"/*.dmg
