#!/bin/sh
# PuffinWatch installer for Linux and macOS. Installs or updates, no Node or Docker needed.
#
#   curl -fsSL https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download/install.sh | sh
#
# Join a team in the same step (links this computer and starts the background agent):
#   curl -fsSL .../install.sh | sh -s -- --server https://your-team-server
#
# Options: --server URL   --name "Work laptop"   --no-agent   --no-modify-path   --uninstall
# Puts the binary in ~/.puffinwatch/bin, links it into ~/.local/bin, and adds a PuffinWatch
# launcher with an icon to your app menu (Linux desktop) or ~/Applications (macOS).
# Unless ~/.local/bin is already on your PATH, it adds one line to your shell startup files
# (~/.profile, ~/.bashrc, ~/.zshrc) and prints which ones. --no-modify-path skips that.
# The download is checked: the signature of SHA256SUMS first (needs openssl), then the checksum.
set -eu

BASE="${PUFFINWATCH_DOWNLOAD_URL:-https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download}"
HOME_DIR="${PUFFINWATCH_HOME:-${LIMITCLOCK_HOME:-$HOME/.puffinwatch}}"
BIN_DIR="$HOME_DIR/bin"
BIN="$BIN_DIR/puffinwatch"
LINK_DIR="$HOME/.local/bin"
SERVER="${PUFFINWATCH_SERVER:-${LIMITCLOCK_SERVER:-}}"
# PuffinWatch used to be called LimitClock: an install under the old name is replaced, and `limitclock` keeps working.
OLD_HOME="$HOME/.limitclock"
OLD_BIN="$OLD_HOME/bin/limitclock"
NAME=""
AGENT=1
UNINSTALL=0
NO_MODIFY_PATH=0
# The public key that signs SHA256SUMS. The release script fills it in when it builds this file.
SIGNING_KEY='@@SIGNING_KEY_PEM@@'

while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="${2:?--server needs a URL}"; shift 2 ;;
    --name) NAME="${2:?--name needs a value}"; shift 2 ;;
    --no-agent) AGENT=0; shift ;;
    --no-modify-path) NO_MODIFY_PATH=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
fail() { printf 'PuffinWatch install failed: %s\n' "$*" >&2; exit 1; }
# Shows a path with ~ for the home folder.
tilde() { case "$1" in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
# "a", "a and b", "a, b and c"
join_names() {
  out=""
  n=$#
  i=0
  for x in "$@"; do
    i=$((i + 1))
    if [ "$i" = 1 ]; then out="$x"; elif [ "$i" = "$n" ]; then out="$out and $x"; else out="$out, $x"; fi
  done
  printf '%s' "$out"
}

OS="$(uname -s)"
case "$OS" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "this script is for Linux and macOS. On Windows run in PowerShell: irm $BASE/install.ps1 | iex" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "unsupported CPU $(uname -m). Supported: x64 and arm64." ;;
esac
# Apple Silicon running this shell under Rosetta still gets the native build.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
# Alpine and other musl systems need the musl build.
if [ "$os" = linux ] && { ldd --version 2>&1 || true; } | grep -qi musl; then arch="$arch-musl"; fi
ASSET="puffinwatch-$os-$arch.gz"

desktop_file="$HOME/.local/share/applications/puffinwatch.desktop"
icon_file="$HOME/.local/share/icons/hicolor/256x256/apps/puffinwatch.png"
mac_app="$HOME/Applications/PuffinWatch.app"

if [ "$UNINSTALL" = 1 ]; then
  # Newer versions remove themselves completely (and ask whether to keep the team link).
  if [ -x "$BIN" ] && "$BIN" --help 2>/dev/null | grep -q 'puffinwatch uninstall'; then
    if [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; then "$BIN" uninstall </dev/tty; else "$BIN" uninstall --keep-link; fi
    exit $?
  fi
  [ -x "$BIN" ] && "$BIN" agent uninstall >/dev/null 2>&1 || true
  rm -f "$HOME_DIR/tray.py" "$HOME_DIR/tray.js" "$HOME_DIR/status.json" "$HOME/.config/autostart/puffinwatch-tray.desktop"
  rm -f "$BIN" "$LINK_DIR/puffinwatch" "$LINK_DIR/limitclock" "$desktop_file" "$icon_file" "$BIN_DIR/puffinwatch.png"
  rm -rf "$mac_app"
  rmdir "$BIN_DIR" 2>/dev/null || true
  # The PATH line an install added, and the blank line just before it.
  cleaned=""
  for rc in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do
    grep -qs 'added by PuffinWatch' "$rc" || continue
    rc_tmp="$(mktemp)"
    awk '{ if (index($0, "# added by PuffinWatch")) { if (n > 0 && buf[n] == "") n--; next } buf[++n] = $0 } END { for (i = 1; i <= n; i++) print buf[i] }' "$rc" > "$rc_tmp"
    cat "$rc_tmp" > "$rc"
    rm -f "$rc_tmp"
    cleaned="$cleaned $(tilde "$rc")"
  done
  # shellcheck disable=SC2086
  [ -z "$cleaned" ] || say "Removed the PATH line from $(join_names $cleaned)."
  say "PuffinWatch removed. Your team link (if any) is still in $HOME_DIR; delete that folder to remove it too."
  exit 0
fi

need() { command -v "$1" >/dev/null 2>&1 || fail "needs $1"; }
need curl
need gzip
case "$SIGNING_KEY" in
  *@@*) fail "this copy of install.sh was not made by the release script; use the Connect line from your dashboard" ;;
esac
command -v openssl >/dev/null 2>&1 || fail "needs openssl to check the download's signature (for example: sudo apt install openssl)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

fetch() { curl -fsSL --retry 3 -o "$TMP/$1" "$BASE/$1" || fail "couldn't download $BASE/$1"; }

cat <<'PUFFIN'

      .--.
     ( o  >=
     /|  |\     PuffinWatch
    (_|__|_)    AI coding usage, cost and limits
      ^  ^

PUFFIN
# Real size from the server (the last redirect hop wins).
size="$(curl -fsSLI "$BASE/$ASSET" 2>/dev/null | tr -d '\r' | awk 'tolower($1)=="content-length:"{n=$2} END{if(n>0) printf "%.0f", n/1048576}')" || size=""
if [ -n "$size" ]; then say "Downloading PuffinWatch for $os $arch ($size MB)..."; else say "Downloading PuffinWatch for $os $arch..."; fi
curl -fL --retry 3 --progress-bar -o "$TMP/$ASSET" "$BASE/$ASSET" || fail "couldn't download $BASE/$ASSET"
fetch SHA256SUMS
fetch SHA256SUMS.sig
printf '%s\n' "$SIGNING_KEY" > "$TMP/key.pem"
openssl dgst -sha256 -verify "$TMP/key.pem" -signature "$TMP/SHA256SUMS.sig" "$TMP/SHA256SUMS" >/dev/null 2>&1 || fail "the release signature does not match. Nothing was installed."
expected="$(grep " $ASSET\$" "$TMP/SHA256SUMS" | cut -d' ' -f1)"
[ -n "$expected" ] || fail "$ASSET is not in SHA256SUMS"
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$TMP/$ASSET" | cut -d' ' -f1)"
else actual="$(shasum -a 256 "$TMP/$ASSET" | cut -d' ' -f1)"; fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for $ASSET (download corrupted?)"
say "Signature and checksum OK."
gzip -dc "$TMP/$ASSET" > "$TMP/puffinwatch"
chmod +x "$TMP/puffinwatch"

# Stop a running agent before replacing the binary, and start it again afterwards.
agent_was_running=0
if [ -x "$BIN" ] && "$BIN" agent status 2>/dev/null | grep -Eq 'Agent: (active|running)'; then
  agent_was_running=1
  "$BIN" agent uninstall >/dev/null 2>&1 || true
fi
if [ -x "$OLD_BIN" ]; then
  "$OLD_BIN" agent status 2>/dev/null | grep -Eq 'Agent: (active|running)' && agent_was_running=1
  "$OLD_BIN" agent uninstall >/dev/null 2>&1 || true
  rm -f "$OLD_BIN" "$HOME/.local/share/applications/limitclock.desktop" "$HOME/.local/share/icons/hicolor/256x256/apps/limitclock.png"
  rm -rf "$HOME/Applications/LimitClock.app"
  rmdir "$OLD_HOME/bin" 2>/dev/null || true
  say "Replaced the old LimitClock install."
fi
# Team login saved under the old name: move it over.
if [ ! -f "$HOME_DIR/config.json" ] && [ -f "$OLD_HOME/config.json" ]; then
  mkdir -p "$HOME_DIR" && chmod 700 "$HOME_DIR"
  mv "$OLD_HOME/config.json" "$HOME_DIR/config.json"
fi
# Leftovers of the old name: logs and the empty folder.
if [ -d "$OLD_HOME" ]; then
  rm -f "$OLD_HOME/agent.log" "$OLD_HOME/status.json" "$OLD_HOME"/tray.*
  rmdir "$OLD_HOME/bin" "$OLD_HOME" 2>/dev/null || true
fi

mkdir -p "$BIN_DIR" "$LINK_DIR"
mv -f "$TMP/puffinwatch" "$BIN"
ln -sf "$BIN" "$LINK_DIR/puffinwatch"
ln -sf "$BIN" "$LINK_DIR/limitclock"   # old name, still works
VERSION="$("$BIN" --version 2>/dev/null || echo puffinwatch)"
bytes="$(wc -c <"$BIN" | tr -d ' ')"
say "Installed $VERSION to $(tilde "$BIN") ($(( (bytes + 524288) / 1048576 )) MB)."
# Icon for the tray / menu bar item.
curl -fsSL -o "$BIN_DIR/puffinwatch.png" "$BASE/puffinwatch.png" 2>/dev/null || true

# Put ~/.local/bin on PATH for new shells if it isn't already, and say exactly what was changed.
case ":$PATH:" in
  *":$LINK_DIR:"*) on_path=1 ;;
  *)
    on_path=0
    if [ "$NO_MODIFY_PATH" = 1 ]; then
      say "Not changing your PATH. Run puffinwatch as ~/.local/bin/puffinwatch, or add ~/.local/bin to PATH."
    else
      # shellcheck disable=SC2016  # written literally, the shell expands it when the file is read
      line='export PATH="$HOME/.local/bin:$PATH"  # added by PuffinWatch'
      added=""
      present=""
      for rc in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do
        want=0
        case "$rc" in
          */.profile) want=1 ;;
          */.bashrc) [ -f "$rc" ] && want=1 ;;
          */.zshrc) { [ -f "$rc" ] || [ "$(basename "${SHELL:-}")" = zsh ]; } && want=1 ;;
        esac
        [ "$want" = 1 ] || continue
        if grep -qs 'added by PuffinWatch' "$rc"; then
          present="$present $(tilde "$rc")"
        else
          printf '\n%s\n' "$line" >> "$rc"
          added="$added $(tilde "$rc")"
        fi
      done
      # shellcheck disable=SC2086
      if [ -n "$added" ]; then
        say "Added this line to $(join_names $added) so new terminals find puffinwatch:"
        say "  $line"
        say "(puffinwatch uninstall removes it. To skip this, install with --no-modify-path.)"
      fi
      # shellcheck disable=SC2086
      if [ -n "$present" ]; then say "PATH line already in $(join_names $present)."; fi
    fi
    ;;
esac

# App menu entry with icon.
if [ "$os" = linux ] && { [ -n "${XDG_CURRENT_DESKTOP:-}" ] || [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
  mkdir -p "$(dirname "$desktop_file")" "$(dirname "$icon_file")"
  curl -fsSL -o "$icon_file" "$BASE/puffinwatch.png" || true
  cat > "$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=PuffinWatch
Comment=AI coding usage, cost and limits
Exec="$BIN" open --pause
Icon=puffinwatch
Terminal=true
Categories=Development;Utility;
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$(dirname "$desktop_file")" 2>/dev/null || true
  say "Added PuffinWatch to your app menu."
fi
if [ "$os" = darwin ]; then
  # A tiny app bundle: opens the team dashboard, or status in Terminal when not linked.
  mkdir -p "$mac_app/Contents/MacOS" "$mac_app/Contents/Resources"
  curl -fsSL -o "$mac_app/Contents/Resources/puffinwatch.icns" "$BASE/puffinwatch.icns" || true
  cat > "$mac_app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>PuffinWatch</string>
  <key>CFBundleIdentifier</key><string>app.puffinwatch.launcher</string>
  <key>CFBundleExecutable</key><string>PuffinWatch</string>
  <key>CFBundleIconFile</key><string>puffinwatch</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
EOF
  cat > "$mac_app/Contents/MacOS/PuffinWatch" <<EOF
#!/bin/sh
if [ -f "$HOME_DIR/config.json" ]; then exec "$BIN" open; fi
exec open -a Terminal "$BIN"
EOF
  chmod +x "$mac_app/Contents/MacOS/PuffinWatch"
  say "Added PuffinWatch to ~/Applications."
fi

say ""
if [ -n "$SERVER" ] || [ -f "$HOME_DIR/config.json" ]; then
  # One command does the rest: link (browser opens, click Approve), upload, background agent.
  set -- connect
  [ -n "$SERVER" ] && set -- "$@" --server "$SERVER"
  [ -n "$NAME" ] && set -- "$@" --name "$NAME"
  [ "$AGENT" = 0 ] && [ "$agent_was_running" = 0 ] && set -- "$@" --no-agent
  "$BIN" "$@" || exit 1
  [ "$on_path" = 1 ] || say "(For the puffinwatch command, open a new terminal first.)"
else
  say "Done. Try: puffinwatch"
  [ "$on_path" = 1 ] || say "(Open a new terminal first, or run: export PATH=\"\$HOME/.local/bin:\$PATH\")"
  say "To join a team later: puffinwatch connect --server <URL>"
fi
