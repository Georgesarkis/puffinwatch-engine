# PuffinWatch installer for Windows. Installs or updates, no Node or Docker needed.
#
#   irm https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download/install.ps1 | iex
#
# Join a team in the same step (links this computer and starts the background agent):
#   $env:PUFFINWATCH_SERVER = 'https://your-team-server'; irm .../install.ps1 | iex
# or, with options:
#   & ([scriptblock]::Create((irm .../install.ps1))) -Server https://your-team-server -Name 'Work PC'
#
# Options: -Server URL  -Name "Work PC"  -NoAgent  -NoModifyPath  -Uninstall
# Puts puffinwatch.exe in %USERPROFILE%\.puffinwatch\bin and adds that folder to your user PATH
# (it says so; -NoModifyPath skips it). The download is checked: the signature of SHA256SUMS first,
# then the checksum.
param(
  [string]$Server = $(if ($env:PUFFINWATCH_SERVER) { $env:PUFFINWATCH_SERVER } else { $env:LIMITCLOCK_SERVER }),
  [string]$Name = '',
  [switch]$NoAgent,
  [switch]$NoModifyPath,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
# The public key that signs SHA256SUMS. The release script fills these in when it builds this file.
$SigningKeyModulus = '@@SIGNING_KEY_MODULUS@@'
$SigningKeyExponent = '@@SIGNING_KEY_EXPONENT@@'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar on
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# True when $Signature is a valid RSA PKCS#1 v1.5 SHA-256 signature of $Data (works on Windows PowerShell 5.1).
function Test-PuffinSignature([byte[]]$Data, [byte[]]$Signature, [string]$Modulus, [string]$Exponent) {
  $rsa = [System.Security.Cryptography.RSA]::Create()
  try {
    $p = New-Object System.Security.Cryptography.RSAParameters
    $p.Modulus = [Convert]::FromBase64String($Modulus)
    $p.Exponent = [Convert]::FromBase64String($Exponent)
    $rsa.ImportParameters($p)
    return [bool]$rsa.VerifyData($Data, $Signature, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  } finally {
    $rsa.Dispose()
  }
}

function Show-Puffin {
  Write-Host ''
  Write-Host '      .--.' -ForegroundColor White
  Write-Host '     ( o  >' -NoNewline -ForegroundColor White
  Write-Host '=' -ForegroundColor DarkYellow
  Write-Host '     /|  |\     ' -NoNewline -ForegroundColor White
  Write-Host 'PuffinWatch' -ForegroundColor Cyan
  Write-Host '    (_|__|_)    ' -NoNewline -ForegroundColor White
  Write-Host 'AI coding usage, cost and limits' -ForegroundColor Gray
  Write-Host '      ^  ^' -ForegroundColor DarkYellow
  Write-Host ''
}

# Streams a download with a progress bar. Much faster than Invoke-WebRequest on Windows PowerShell 5.1.
function Get-WithProgress([string]$Url, [string]$OutFile) {
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromMinutes(30)
  $resp = $client.GetAsync($Url, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
  if (-not $resp.IsSuccessStatusCode) { $client.Dispose(); throw "Download failed ($([int]$resp.StatusCode)): $Url" }
  $total = $resp.Content.Headers.ContentLength
  if ($total) { Write-Host ('Downloading PuffinWatch for Windows ({0:N0} MB)...' -f ($total / 1MB)) } else { Write-Host 'Downloading PuffinWatch for Windows...' }
  $in = $resp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
  $out = [IO.File]::Create($OutFile)
  try {
    $buf = New-Object byte[] 262144
    $done = 0
    $last = -1
    while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
      $out.Write($buf, 0, $n)
      $done += $n
      $pct = if ($total) { [int][Math]::Floor(100 * $done / $total) } else { 0 }
      if ($pct -ne $last) {
        $last = $pct
        $bar = ('#' * [int][Math]::Floor($pct / 4)).PadRight(25, '.')
        $size = if ($total) { '{0,5:N1} / {1:N1} MB' -f ($done / 1MB), ($total / 1MB) } else { '{0:N1} MB' -f ($done / 1MB) }
        Write-Host -NoNewline ("`r  [{0}] {1,3}%  {2}" -f $bar, $pct, $size)
      }
    }
    Write-Host ''
  } finally {
    $out.Close(); $in.Close(); $client.Dispose()
  }
}

$Base = if ($env:PUFFINWATCH_DOWNLOAD_URL) { $env:PUFFINWATCH_DOWNLOAD_URL } else { 'https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download' }
$HomeDir = if ($env:PUFFINWATCH_HOME) { $env:PUFFINWATCH_HOME } elseif ($env:LIMITCLOCK_HOME) { $env:LIMITCLOCK_HOME } else { Join-Path $env:USERPROFILE '.puffinwatch' }
$BinDir = Join-Path $HomeDir 'bin'
$Exe = Join-Path $BinDir 'puffinwatch.exe'
$Icon = Join-Path $BinDir 'puffinwatch.ico'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'PuffinWatch.lnk'
$Config = Join-Path $HomeDir 'config.json'
$Alias = Join-Path $BinDir 'limitclock.cmd'   # PuffinWatch used to be called LimitClock; the old command keeps working
$OldHome = Join-Path $env:USERPROFILE '.limitclock'
$OldExe = Join-Path $OldHome 'bin\limitclock.exe'

function Stop-Agent {
  # Ends the background agent so the exe can be replaced (Windows locks running files).
  $ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 turns native stderr into errors
  if (Test-Path $Exe) { try { & $Exe agent uninstall *> $null } catch { } }
  Get-CimInstance Win32_Process -Filter "Name='puffinwatch.exe'" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# Returns $true when it changed the user PATH.
function Set-UserPath([string]$Dir, [bool]$Add) {
  $p = [Environment]::GetEnvironmentVariable('Path', 'User')
  $had = @(if ($p) { $p -split ';' } else { @() }) -contains $Dir
  if ($Add -eq $had) { return $false }
  $parts = @(if ($p) { $p -split ';' | Where-Object { $_ -and $_ -ne $Dir } })
  if ($Add) { $parts += $Dir }
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  return $true
}

if ($Uninstall) {
  # Newer versions remove themselves completely (and ask whether to keep the team link).
  $ErrorActionPreference = 'Continue'
  $full = (Test-Path $Exe) -and ((& $Exe --help 2>&1 | Out-String) -match 'puffinwatch uninstall')
  if ($full) {
    & $Exe uninstall
    Start-Sleep -Seconds 4   # the exe deletes itself just after it exits
    Remove-Item -Force -ErrorAction SilentlyContinue $Exe
    if (Set-UserPath $BinDir $false) { Write-Host "Removed $BinDir from your user PATH." }
    return
  }
  Stop-Agent
  Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $HomeDir 'tray.ps1'), (Join-Path $HomeDir 'agent.vbs'), (Join-Path $HomeDir 'status.json')
  Remove-Item -Force -ErrorAction SilentlyContinue $Exe, $Icon, $Shortcut, $Alias
  if (Set-UserPath $BinDir $false) { Write-Host "Removed $BinDir from your user PATH." }
  Write-Host "PuffinWatch removed. Your team link (if any) is still in $HomeDir; delete that folder to remove it too."
  return
}

if (-not [Environment]::Is64BitOperatingSystem) { throw 'PuffinWatch needs 64-bit Windows.' }
# x64 build; Windows on ARM runs it through its built-in x64 emulation.
$Asset = 'puffinwatch-windows-x64.zip'
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("puffinwatch-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $Tmp | Out-Null
if ($SigningKeyModulus -like '*@@*' -or $SigningKeyExponent -like '*@@*') {
  throw 'This copy of install.ps1 was not made by the release script; use the Connect line from your dashboard.'
}
try {
  Show-Puffin
  Get-WithProgress "$Base/$Asset" (Join-Path $Tmp $Asset)
  Invoke-WebRequest -UseBasicParsing "$Base/SHA256SUMS" -OutFile (Join-Path $Tmp 'SHA256SUMS')
  Invoke-WebRequest -UseBasicParsing "$Base/SHA256SUMS.sig" -OutFile (Join-Path $Tmp 'SHA256SUMS.sig')
  $sumsBytes = [IO.File]::ReadAllBytes((Join-Path $Tmp 'SHA256SUMS'))
  $sigBytes = [IO.File]::ReadAllBytes((Join-Path $Tmp 'SHA256SUMS.sig'))
  if (-not (Test-PuffinSignature $sumsBytes $sigBytes $SigningKeyModulus $SigningKeyExponent)) { throw 'The release signature does not match. Nothing was installed.' }
  $line = Get-Content (Join-Path $Tmp 'SHA256SUMS') | Where-Object { $_ -match " $([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $line) { throw "$Asset is not in SHA256SUMS" }
  $expected = ($line -split ' ')[0]
  $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $Tmp $Asset)).Hash.ToLower()
  if ($expected -ne $actual) { throw "Checksum mismatch for $Asset (download corrupted?)" }
  Write-Host 'Signature and checksum OK.'
  Write-Host 'Unpacking...'
  Expand-Archive -Force (Join-Path $Tmp $Asset) $Tmp

  $wasRunning = $false
  if (Test-Path $Exe) {
    try { $wasRunning = [bool]((& $Exe agent status 2>&1 | Out-String) -match 'Agent: (Running|Ready)') } catch { }
  }
  Stop-Agent
  if (Test-Path $OldExe) {
    # Replace an install under the old name: its agent, exe, Start menu entry and PATH entry.
    $ErrorActionPreference = 'Continue'
    try { $wasRunning = $wasRunning -or [bool]((& $OldExe agent status 2>&1 | Out-String) -match 'Agent: (Running|Ready)') } catch { }
    try { & $OldExe agent uninstall *> $null } catch { }
    $ErrorActionPreference = 'Stop'
    Get-CimInstance Win32_Process -Filter "Name='limitclock.exe'" -ErrorAction SilentlyContinue |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-Item -Force -ErrorAction SilentlyContinue $OldExe, (Join-Path $OldHome 'bin\limitclock.ico'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'LimitClock.lnk')
    [void](Set-UserPath (Join-Path $OldHome 'bin') $false)
    Write-Host 'Replaced the old LimitClock install.'
  }
  New-Item -ItemType Directory -Force $BinDir | Out-Null
  Move-Item -Force (Join-Path $Tmp 'puffinwatch.exe') $Exe
  try { Invoke-WebRequest -UseBasicParsing "$Base/puffinwatch.ico" -OutFile $Icon } catch { }
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Tmp
}

Set-Content -Encoding ASCII -Path $Alias -Value '@"%~dp0puffinwatch.exe" %*'
# Team login saved under the old name: move it over.
$OldConfig = Join-Path $OldHome 'config.json'
if (-not (Test-Path $Config) -and (Test-Path $OldConfig)) { Move-Item $OldConfig $Config }
# Leftovers of the old name: logs and the empty folder.
if (Test-Path $OldHome) {
  Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $OldHome 'agent.log'), (Join-Path $OldHome 'agent.vbs'), (Join-Path $OldHome 'status.json'), (Join-Path $OldHome 'tray.ps1')
  foreach ($d in @((Join-Path $OldHome 'bin'), $OldHome)) { if ((Test-Path $d) -and -not (Get-ChildItem -Force $d)) { Remove-Item -Force $d } }
}
if ($NoModifyPath) {
  Write-Host "Not changing your PATH. Run puffinwatch as $Exe, or add $BinDir to your PATH."
} elseif (Set-UserPath $BinDir $true) {
  Write-Host "Added $BinDir to your user PATH (Windows user environment variables). puffinwatch uninstall removes it. To skip this, install with -NoModifyPath."
}
if (-not $NoModifyPath -and ($env:Path -split ';') -notcontains $BinDir) { $env:Path = "$env:Path;$BinDir" }   # this window too
$exeMb = [int][Math]::Round((Get-Item $Exe).Length / 1MB)
Write-Host "Installed $(& $Exe --version) to $Exe ($exeMb MB)."

# PuffinWatch lives in the tray (next to the clock), not the Start menu. Remove the old shortcut.
Remove-Item -Force -ErrorAction SilentlyContinue $Shortcut


Write-Host ''
if ($Server -or (Test-Path $Config)) {
  # One command does the rest: link (browser opens, click Approve), upload, background agent.
  $connectArgs = @('connect')
  if ($Server) { $connectArgs += @('--server', $Server) }
  if ($Name) { $connectArgs += @('--name', $Name) }
  if ($NoAgent -and -not $wasRunning) { $connectArgs += '--no-agent' }
  & $Exe @connectArgs
  if ($LASTEXITCODE -ne 0) { return }
  Write-Host 'Look for the PuffinWatch icon in the tray, next to the clock (it may be under the ^ arrow).'
} else {
  Write-Host 'Done. Open a new terminal and try: puffinwatch'
  Write-Host 'To join a team later: puffinwatch connect --server <URL>'
}
