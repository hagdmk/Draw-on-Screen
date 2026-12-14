#!/usr/bin/env bash
# Builds a sandboxed, signed Draw on Screen.pkg for the Mac App Store.
#
# Needs, on a Mac with Xcode command line tools, Node and Rust:
#   TEAM_ID             your Apple Developer Team ID (10 characters)
#   PROVISIONING_PROFILE path to the "Mac App Store Connect" provisioning profile for
#                       io.github.hagdmk.drawonscreen
#   APP_IDENTITY        (optional) app signing certificate, default "Apple Distribution"
#   INSTALLER_IDENTITY  (optional) installer certificate, default "3rd Party Mac Developer Installer"
#
#   TEAM_ID=ABCDE12345 PROVISIONING_PROFILE=~/Downloads/DrawOnScreen.provisionprofile \
#     scripts/build-appstore.sh
#
# Upload the resulting .pkg with the Transporter app (or `xcrun altool --upload-app`).
set -euo pipefail

: "${TEAM_ID:?Set TEAM_ID to your Apple Developer Team ID}"
: "${PROVISIONING_PROFILE:?Set PROVISIONING_PROFILE to the Mac App Store provisioning profile}"
APP_IDENTITY="${APP_IDENTITY:-Apple Distribution}"
INSTALLER_IDENTITY="${INSTALLER_IDENTITY:-3rd Party Mac Developer Installer}"

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$root/src-tauri/gen/appstore"
mkdir -p "$work"
profile="$(cd "$(dirname "$PROVISIONING_PROFILE")" && pwd)/$(basename "$PROVISIONING_PROFILE")"

sed "s/TEAM_ID/$TEAM_ID/g" "$root/src-tauri/appstore/Entitlements.plist" > "$work/Entitlements.plist"
cat > "$work/tauri.appstore.conf.json" <<JSON
{
  "bundle": {
    "macOS": {
      "entitlements": "$work/Entitlements.plist",
      "files": { "embedded.provisionprofile": "$profile" }
    }
  }
}
JSON

cd "$root"
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci
APPLE_SIGNING_IDENTITY="$APP_IDENTITY" npx tauri build \
  --bundles app --target universal-apple-darwin --config "$work/tauri.appstore.conf.json"

app="$root/src-tauri/target/universal-apple-darwin/release/bundle/macos/Draw on Screen.app"
pkg="$root/src-tauri/target/universal-apple-darwin/release/bundle/Draw on Screen.pkg"
xcrun productbuild --sign "$INSTALLER_IDENTITY" --component "$app" /Applications "$pkg"

echo
echo "Signed entitlements:"
codesign -d --entitlements - "$app"
echo
echo "Built: $pkg"
