#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
app="$root/dist/Codash.app"
port=${CODASH_PORT:-4360}
case "$port" in
  ''|*[!0-9]*) echo 'Set CODASH_PORT to a port from 1024 to 65535.' >&2; exit 1 ;;
esac
if [ "$port" -lt 1024 ] || [ "$port" -gt 65535 ]; then
  echo 'Set CODASH_PORT to a port from 1024 to 65535.' >&2
  exit 1
fi

mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$root/dist/ModuleCache"
cp "$root/mac/Codash.icns" "$app/Contents/Resources/Codash.icns"
cp "$root/web/cosuite.svg" "$app/Contents/Resources/cosuite.svg"
cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Codash</string>
  <key>CFBundleIdentifier</key><string>nz.j20.codash</string>
  <key>CFBundleName</key><string>Codash</string>
  <key>CFBundleDisplayName</key><string>Codash</string>
  <key>CFBundleIconFile</key><string>Codash.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>CodashPort</key><string>$port</string>
</dict>
</plist>
EOF

swiftc -parse-as-library -O -target "$(uname -m)-apple-macos13.0" \
  -module-cache-path "$root/dist/ModuleCache" \
  "$root/mac/Codash.swift" -o "$app/Contents/MacOS/Codash"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$app"
