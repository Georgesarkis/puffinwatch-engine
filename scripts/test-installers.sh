#!/usr/bin/env bash
# Tests the installers with a throwaway signing key and a fake binary. Nothing real is touched.
#   bash scripts/test-installers.sh
# shellcheck disable=SC2016,SC2088  # many expected strings are literal on purpose ($HOME, ~)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
command -v openssl >/dev/null || { echo "SKIP: openssl is not installed"; exit 0; }

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT INT TERM
FAILS=0
ok() { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; FAILS=$((FAILS + 1)); }
contains() { grep -qF -- "$2" <<<"$1"; }
check() { # check "name" command...
  local name="$1"; shift
  if "$@"; then ok "$name"; else bad "$name"; fi
}

# Same asset name as install.sh picks.
case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) echo "SKIP: Linux or macOS only"; exit 0 ;; esac
case "$(uname -m)" in x86_64 | amd64) arch=x64 ;; aarch64 | arm64) arch=arm64 ;; *) echo "SKIP: unsupported CPU"; exit 0 ;; esac
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
if [ "$os" = linux ] && { ldd --version 2>&1 || true; } | grep -qi musl; then arch="$arch-musl"; fi
ASSET="puffinwatch-$os-$arch.gz"

# Throwaway keys.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$T/key.pem" 2>/dev/null
openssl pkey -in "$T/key.pem" -pubout -out "$T/pub.pem"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$T/other.pem" 2>/dev/null

# Fake release: a shell script as the "binary".
mkdir -p "$T/rel"
cat > "$T/fake" <<'FAKE'
#!/bin/sh
case "$1" in
  --version) echo "puffinwatch 9.9.9" ;;
  --help) echo "usage: puffinwatch <command>" ;;
  agent) [ "${2:-}" = status ] && echo "Agent: stopped" ;;
esac
exit 0
FAKE
gzip -9 -c "$T/fake" > "$T/rel/$ASSET"
if command -v sha256sum >/dev/null; then (cd "$T/rel" && sha256sum -- "$ASSET" > SHA256SUMS)
else (cd "$T/rel" && shasum -a 256 -- "$ASSET" > SHA256SUMS); fi
openssl dgst -sha256 -sign "$T/key.pem" -out "$T/rel/SHA256SUMS.sig" "$T/rel/SHA256SUMS"

# Built installers.
node "$ROOT/scripts/inject-signing-key.mjs" "$T/pub.pem" "$ROOT/install/install.sh" "$T/install.sh" > /dev/null
PS_KEY="$(node "$ROOT/scripts/inject-signing-key.mjs" "$T/pub.pem" "$ROOT/install/install.ps1" "$T/install.ps1")"

run_install() { # run_install <home> <script> [args...]; output in $OUT, status in $RC
  local home="$1" script="$2"; shift 2
  mkdir -p "$home"
  set +e
  OUT="$(env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u PUFFINWATCH_HOME -u PUFFINWATCH_SERVER -u LIMITCLOCK_HOME -u LIMITCLOCK_SERVER \
    HOME="$home" SHELL=/bin/bash PUFFINWATCH_DOWNLOAD_URL="file://$DL" sh "$script" --no-agent "$@" 2>&1 </dev/null)"
  RC=$?
  set -e
}
DL="$T/rel"

# a) normal install
H1="$T/h1"
run_install "$H1" "$T/install.sh"
check "a: install succeeds" test "$RC" = 0
check "a: binary installed" test -x "$H1/.puffinwatch/bin/puffinwatch"
check "a: marker in ~/.profile" grep -q '# added by PuffinWatch' "$H1/.profile"
check "a: output names ~/.profile" contains "$OUT" "~/.profile"
check "a: output shows the export line" contains "$OUT" 'export PATH="$HOME/.local/bin:$PATH"'
check "a: output shows MB" contains "$OUT" " MB"
check "a: signature line" contains "$OUT" "Signature and checksum OK."

# b) again: no duplicate
run_install "$H1" "$T/install.sh"
check "b: second run succeeds" test "$RC" = 0
check "b: one marker line only" test "$(grep -c '# added by PuffinWatch' "$H1/.profile")" = 1
check "b: output says already" contains "$OUT" "already"

# c) --no-modify-path
H2="$T/h2"
run_install "$H2" "$T/install.sh" --no-modify-path
check "c: install succeeds" test "$RC" = 0
check "c: no rc file written" test ! -e "$H2/.profile" -a ! -e "$H2/.bashrc" -a ! -e "$H2/.zshrc"
check "c: says PATH untouched" contains "$OUT" "Not changing your PATH"

# d) bad downloads
fail_case() { # fail_case <name> <home> <script> <expected text>
  run_install "$2" "$3"
  check "d: $1 fails" test "$RC" != 0
  check "d: $1 installs nothing" test ! -e "$2/.puffinwatch/bin/puffinwatch"
  check "d: $1 message" contains "$OUT" "$4"
}
cp -R "$T/rel" "$T/rel-tampered"
echo "0000 $ASSET" >> "$T/rel-tampered/SHA256SUMS"
DL="$T/rel-tampered"; fail_case "tampered SHA256SUMS" "$T/d1" "$T/install.sh" "the release signature does not match"
cp -R "$T/rel" "$T/rel-wrongkey"
openssl dgst -sha256 -sign "$T/other.pem" -out "$T/rel-wrongkey/SHA256SUMS.sig" "$T/rel-wrongkey/SHA256SUMS"
DL="$T/rel-wrongkey"; fail_case "wrong-key signature" "$T/d2" "$T/install.sh" "the release signature does not match"
cp -R "$T/rel" "$T/rel-nosig"
rm "$T/rel-nosig/SHA256SUMS.sig"
DL="$T/rel-nosig"; fail_case "missing signature" "$T/d3" "$T/install.sh" "SHA256SUMS.sig"
DL="$T/rel"; fail_case "unbuilt install.sh" "$T/d4" "$ROOT/install/install.sh" "not made by the release script"

# e) uninstall fallback keeps other lines
H3="$T/h3"
mkdir -p "$H3"
printf 'alias ll="ls -l"\n' > "$H3/.bashrc"
DL="$T/rel"
run_install "$H3" "$T/install.sh"
check "e: marker in ~/.bashrc after install" grep -q '# added by PuffinWatch' "$H3/.bashrc"
run_install "$H3" "$T/install.sh" --uninstall
check "e: uninstall succeeds" test "$RC" = 0
check "e: marker gone from ~/.bashrc" test "$(grep -c '# added by PuffinWatch' "$H3/.bashrc" || true)" = 0
check "e: marker gone from ~/.profile" test "$(grep -c '# added by PuffinWatch' "$H3/.profile" || true)" = 0
check "e: other lines kept" grep -qF 'alias ll="ls -l"' "$H3/.bashrc"
check "e: output names the file" contains "$OUT" "~/.bashrc"
check "e: binary removed" test ! -e "$H3/.puffinwatch/bin/puffinwatch"

# f) shellcheck
if command -v shellcheck >/dev/null; then
  check "f: shellcheck" shellcheck "$ROOT/install/install.sh" "$ROOT/scripts/signing-key.sh" "$ROOT/scripts/test-installers.sh"
else
  echo "note  f: shellcheck is not installed, skipped"
fi

# g) PowerShell script
if command -v pwsh >/dev/null; then
  export PS_FILE="$ROOT/install/install.ps1" PS_KEY_JSON="$PS_KEY" SIG_DIR="$T/rel"
  if pwsh -NoProfile -Command '
    $errs = $null; $tokens = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($env:PS_FILE, [ref]$tokens, [ref]$errs)
    if ($errs.Count -gt 0) { $errs | ForEach-Object { Write-Host $_.Message }; exit 1 }
    $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Test-PuffinSignature" }, $true)
    if (-not $fn) { Write-Host "Test-PuffinSignature not found"; exit 1 }
    . ([scriptblock]::Create($fn.Extent.Text))
    $k = $env:PS_KEY_JSON | ConvertFrom-Json
    $data = [IO.File]::ReadAllBytes((Join-Path $env:SIG_DIR "SHA256SUMS"))
    $sig = [IO.File]::ReadAllBytes((Join-Path $env:SIG_DIR "SHA256SUMS.sig"))
    if ((Test-PuffinSignature $data $sig $k.modulus $k.exponent) -ne $true) { Write-Host "good signature rejected"; exit 1 }
    $bad = $data.Clone(); $bad[0] = $bad[0] -bxor 1
    if ((Test-PuffinSignature $bad $sig $k.modulus $k.exponent) -ne $false) { Write-Host "tampered data accepted"; exit 1 }
  '; then ok "g: install.ps1 parses and verifies signatures"; else bad "g: install.ps1 parse or signature check"; fi
else
  echo "note  g: pwsh is not installed, skipped"
fi

echo
if [ "$FAILS" = 0 ]; then echo "PASS: all installer checks passed"; else echo "FAIL: $FAILS check(s) failed"; exit 1; fi
