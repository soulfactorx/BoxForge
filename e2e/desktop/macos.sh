#!/usr/bin/env bash
# Tries the desktop app itself on a real Mac, from outside: it opens, and
# the released app with the new program put in it (what an update does)
# opens too.
#   desktop/macos.sh <BoxForge.app> [<the released app's zip>]
set -uo pipefail
app="$1" zip="${2:-}"
dir="$PWD/test-results/desktop"
mkdir -p "$dir/old"
bad=0
try() { # what, app
  open "$2" || { echo "FAIL $1: open"; bad=1; return; }
  sleep 12
  screencapture -x "$dir/$3.png" || true
  local pid windows
  pid="$(pgrep -x boxforge | head -1)"
  # The windows the system shows for it, by the window server's own list.
  windows="$(swift -e 'import CoreGraphics; let pid = Int(CommandLine.arguments[1])!; for w in (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]) where w["kCGWindowOwnerPID"] as? Int == pid { let b = w["kCGWindowBounds"] as! [String: Any]; print("layer", w["kCGWindowLayer"]!, b["Width"]!, "x", b["Height"]!) }' "${pid:-0}" 2>&1)"
  echo "$windows"
  if [ -n "$pid" ] && echo "$windows" | grep -q "layer 0"; then echo "ok   $1: running with a window"; else echo "FAIL $1"; bad=1; fi
  osascript -e 'tell application id "com.wails.boxforge" to quit' || true
  sleep 4
  if pgrep -x boxforge >/dev/null; then echo "FAIL $1: still running after Quit"; bad=1; pkill -x boxforge; sleep 1; else echo "ok   $1: Quit ends it"; fi
}
codesign --verify --deep "$app" && echo "ok   signed" || bad=1
lipo -archs "$app/Contents/MacOS/boxforge"
try "the new app" "$app" mac-new
if [ -n "$zip" ]; then
  ditto -x -k "$zip" "$dir/old"
  try "the released app" "$dir/old/BoxForge.app" mac-released
  mv "$dir/old/BoxForge.app/Contents/MacOS/boxforge" "$dir/old/BoxForge.app/Contents/MacOS/boxforge.old"
  cp "$app/Contents/MacOS/boxforge" "$dir/old/BoxForge.app/Contents/MacOS/boxforge"
  try "the released app, updated" "$dir/old/BoxForge.app" mac-updated
  rm -rf "$dir/old"
fi
ls -t ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i boxforge | head -3 | while read -r f; do head -60 ~/Library/Logs/DiagnosticReports/"$f"; done
exit $bad
