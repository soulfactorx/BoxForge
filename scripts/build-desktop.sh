#!/usr/bin/env bash
# Builds the desktop app for the system it runs on, into build/bin:
#   Windows  boxforge.exe        (run it in Git Bash)
#   macOS    BoxForge.app        (one program for Intel and Apple chips)
#   Linux    boxforge            (GTK 3 and WebKitGTK 4.1)
# The name, version and so on are wails.json's; a version given as the
# argument is used instead. SKIP_UI=1 leaves frontend/dist as it is.
set -euo pipefail
cd "$(dirname "$0")/.."

info() { sed -n "s/^ *\"$1\": *\"\(.*\)\",\{0,1\}\$/\1/p" wails.json | tr -d '\r' | head -1; }
version="${1:-$(info productVersion)}"
number="${version%%-*}" # what the systems take: 1.2.3
name="$(info productName)"
wails=(go run "$(go list -m -f '{{.Path}}/cmd/wails3@{{.Version}}' github.com/wailsapp/wails/v3)")
ld="-s -w -X github.com/soulfactorx/boxforge/internal/version.Version=$version"

if [ -z "${SKIP_UI:-}" ]; then (cd frontend && npm ci && npm run build); fi
out=build/bin
rm -rf "$out"
mkdir -p "$out"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp" rsrc_windows_*.syso' EXIT
icons() { env -u GOOS -u GOARCH -u CGO_ENABLED "${wails[@]}" generate icons -input build/appicon.png -windowsfilename "$tmp/icon.ico" -macfilename "$tmp/iconfile.icns"; }

case "${GOOS:-$(go env GOOS)}" in
windows)
  icons
  arch="$(go env GOARCH)"
  sed "s/@VERSION@/$number/" build/windows.manifest > "$tmp/manifest"
  cat > "$tmp/info.json" <<JSON
{"fixed": {"file_version": "$number"},
 "info": {"0000": {"ProductVersion": "$version", "CompanyName": "$(info companyName)", "FileDescription": "$name",
  "LegalCopyright": "$(info copyright)", "ProductName": "$name", "Comments": "$(info comments)"}}}
JSON
  env -u GOOS -u GOARCH -u CGO_ENABLED "${wails[@]}" generate syso -arch "$arch" -icon "$tmp/icon.ico" -manifest "$tmp/manifest" -info "$tmp/info.json" -out "rsrc_windows_$arch.syso"
  CGO_ENABLED=0 GOOS=windows go build -trimpath -tags production -ldflags "$ld -H windowsgui" -o "$out/boxforge.exe" .
  ;;
darwin)
  icons
  export CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=12.0 CGO_CFLAGS=-mmacosx-version-min=12.0 CGO_LDFLAGS=-mmacosx-version-min=12.0
  for arch in amd64 arm64; do
    GOARCH=$arch go build -trimpath -tags production -ldflags "$ld" -o "$tmp/$arch" .
  done
  app="$out/$name.app/Contents"
  mkdir -p "$app/MacOS" "$app/Resources"
  # An update puts a new program in the app that is there: its name in it stays.
  lipo -create -output "$app/MacOS/boxforge" "$tmp/amd64" "$tmp/arm64"
  cp "$tmp/iconfile.icns" "$app/Resources/iconfile.icns"
  sed -e "s/@VERSION@/$number/" -e "s/@COMMENTS@/$(info comments)/" -e "s/@COPYRIGHT@/$(info copyright)/" build/Info.plist > "$app/Info.plist"
  # Signed ad hoc: Apple chips run nothing unsigned.
  codesign --force --deep --sign - "$out/$name.app"
  ;;
*)
  go build -trimpath -tags production,gtk3 -ldflags "$ld" -o "$out/boxforge" .
  ;;
esac
ls -l "$out"
