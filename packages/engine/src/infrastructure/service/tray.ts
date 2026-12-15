/**
 * The tray icon (Windows notification area), menu bar item (macOS) and top-bar indicator (Linux).
 * Each is a small script written next to the config and started at sign-in with the agent:
 * it shows the agent's status (from status.json) on hover / in its menu, and offers
 * Open dashboard, Pause/Resume uploads, Show log and Quit. No extra downloads: PowerShell +
 * WinForms on Windows, JavaScript for Automation on macOS, Python 3 + GTK on Linux desktops.
 */

export interface TrayPaths {
  /** Command that starts PuffinWatch: the binary, or node plus the script. */
  cmd: string[];
  logFile: string;
  statusFile: string;
  /** .ico on Windows, .png on macOS/Linux. Missing is fine. */
  iconFile: string;
}

/** Single-quoted PowerShell string. */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** JSON string literal, valid in JavaScript and Python. */
const js = (s: string) => JSON.stringify(s);

export function windowsTrayScript(p: TrayPaths): string {
  const [exe, ...rest] = p.cmd;
  return `# PuffinWatch tray icon. Created by: puffinwatch agent install. Shows the agent's status next to the clock.
$ErrorActionPreference = 'SilentlyContinue'
$created = $false
$global:mutex = New-Object System.Threading.Mutex($true, 'Local\\PuffinWatchTray', [ref]$created)
if (-not $created) { return }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$global:Exe = ${ps(exe!)}
$global:ExeArgs = @(${rest.map(ps).join(", ")})
$global:Log = ${ps(p.logFile)}
$global:StatusFile = ${ps(p.statusFile)}
$global:IconFile = ${ps(p.iconFile)}
$global:paused = $false

function global:Find-Agent {
  @(Get-CimInstance Win32_Process -Filter "Name='puffinwatch.exe' OR Name='node.exe'" | Where-Object { $_.CommandLine -like '*puffinwatch*agent --log*' })
}
function global:Start-Agent {
  $a = @($global:ExeArgs) + @('agent', '--log', ('"' + $global:Log + '"'))
  Start-Process -WindowStyle Hidden -FilePath $global:Exe -ArgumentList $a
}
function global:Stop-Agent { Find-Agent | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } }
function global:Get-StatusText {
  if ($global:paused) { return 'Paused' }
  if ((Find-Agent).Count -eq 0) { return 'Not running' }
  $s = $null
  if (Test-Path $global:StatusFile) { $s = Get-Content -Raw $global:StatusFile | ConvertFrom-Json }
  if ($s -and $s.state -eq 'error') { return 'Upload problem, retrying' }
  if ($s -and $s.state -eq 'unlinked') { return 'Not linked - run puffinwatch login' }
  $t = 'Running'
  if ($s -and $s.version) { $t = 'PuffinWatch ' + $s.version + ' running' }
  if ($s -and $s.lastUpload) { $t += ', last upload ' + ([datetime]$s.lastUpload).ToLocalTime().ToString('HH:mm') }
  if ($s -and $null -ne $s.todayUsd) { $t += ', today ~$' + ('{0:N2}' -f [double]$s.todayUsd) }
  if ($s -and $s.cursorProblem -eq 'no-login') { $t += ', Cursor: not signed in' }
  elseif ($s -and $s.cursorProblem -eq 'expired') { $t += ', Cursor: open Cursor to renew login' }
  elseif ($s -and $s.cursorProblem -eq 'new-login') { $t += ', Cursor: new Grok Build login (not counted yet)' }
  elseif ($s -and $s.cursorProblem) { $t += ', Cursor: problem, see log' }
  elseif ($s -and $s.cursorAt) { $t += ', Cursor checked ' + ([datetime]$s.cursorAt).ToLocalTime().ToString('HH:mm') }
  return $t
}
function global:Open-Dashboard { Start-Process -WindowStyle Hidden -FilePath $global:Exe -ArgumentList (@($global:ExeArgs) + @('open')) }

$global:icon = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $global:IconFile) { $global:icon.Icon = New-Object System.Drawing.Icon($global:IconFile) }
else { $global:icon.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($global:Exe) }
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$global:miStatus = $menu.Items.Add('Starting...')
$global:miStatus.Enabled = $false
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$miOpen = $menu.Items.Add('Open dashboard')
$miOpen.add_Click({ Open-Dashboard })
$global:miPause = $menu.Items.Add('Pause uploads')
$global:miPause.add_Click({
  if ($global:paused) { $global:paused = $false; Start-Agent } else { $global:paused = $true; Stop-Agent }
  Update-Tray
})
$miLog = $menu.Items.Add('Show log')
$miLog.add_Click({ if (Test-Path $global:Log) { Start-Process notepad.exe -ArgumentList ('"' + $global:Log + '"') } })
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$miQuit = $menu.Items.Add('Quit PuffinWatch (until next sign-in)')
$miQuit.add_Click({ Stop-Agent; $global:icon.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$global:icon.ContextMenuStrip = $menu
$global:icon.add_DoubleClick({ Open-Dashboard })

function global:Update-Tray {
  $t = Get-StatusText
  $global:miStatus.Text = $t
  $global:miPause.Text = $(if ($global:paused) { 'Resume uploads' } else { 'Pause uploads' })
  $tip = 'PuffinWatch: ' + $t
  if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
  $global:icon.Text = $tip
}
$global:icon.Visible = $true
Update-Tray
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 15000
$timer.add_Tick({ Update-Tray })
$timer.Start()
[System.Windows.Forms.Application]::Run()
$global:icon.Dispose()
`;
}

/** The PowerShell command line that runs the tray script (works where .ps1 files are blocked by policy). */
export function windowsTrayCommand(trayFile: string): string {
  return `powershell.exe -NoProfile -STA -WindowStyle Hidden -Command ". ([scriptblock]::Create([IO.File]::ReadAllText(${ps(trayFile)})))"`;
}

/** macOS menu bar item, JavaScript for Automation (osascript). Not tested by hand yet. */
export function macTrayScript(p: TrayPaths & { agentLabel: string; agentPlist: string }): string {
  return `// PuffinWatch menu bar item. Created by: puffinwatch agent install. Run with: osascript -l JavaScript <this file>
ObjC.import('Cocoa');
const CMD = ${JSON.stringify(p.cmd)};
const LOG = ${js(p.logFile)};
const STATUS = ${js(p.statusFile)};
const ICON = ${js(p.iconFile)};
const LABEL = ${js(p.agentLabel)};
const PLIST = ${js(p.agentPlist)};
const UID = $.NSProcessInfo.processInfo.environment.objectForKey('UID');
let paused = false;

function run(path, args) {
  try { $.NSTask.launchedTaskWithLaunchPathArguments(path, $(args)); } catch (e) {}
}
function readStatus() {
  const s = $.NSString.stringWithContentsOfFileEncodingError(STATUS, $.NSUTF8StringEncoding, null);
  if (!s || s.isNil()) return null;
  try { return JSON.parse(s.js); } catch (e) { return null; }
}
function statusText() {
  if (paused) return 'Paused';
  const s = readStatus();
  if (!s) return 'Starting...';
  if (s.state === 'error') return 'Upload problem, retrying';
  if (s.state === 'unlinked') return 'Not linked - run puffinwatch login';
  let t = s.version ? 'PuffinWatch ' + s.version + ' running' : 'Running';
  if (s.lastUpload) { const d = new Date(s.lastUpload); t += ', last upload ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  if (s.todayUsd !== null && s.todayUsd !== undefined) t += ', today ~$' + Number(s.todayUsd).toFixed(2);
  if (s.cursorProblem === 'no-login') t += ', Cursor: not signed in';
  else if (s.cursorProblem === 'expired') t += ', Cursor: open Cursor to renew login';
  else if (s.cursorProblem === 'new-login') t += ', Cursor: new Grok Build login (not counted yet)';
  else if (s.cursorProblem) t += ', Cursor: problem, see log';
  else if (s.cursorAt) { const c = new Date(s.cursorAt); t += ', Cursor checked ' + ('0' + c.getHours()).slice(-2) + ':' + ('0' + c.getMinutes()).slice(-2); }
  return t;
}
function uidDomain() { return 'gui/' + $.getuid(); }
ObjC.bindFunction('getuid', ['int', []]);

ObjC.registerSubclass({
  name: 'PuffinWatchTarget',
  methods: {
    'openDashboard:': { types: ['void', ['id']], implementation: function () { run(CMD[0], CMD.slice(1).concat(['open'])); } },
    'togglePause:': { types: ['void', ['id']], implementation: function () {
      if (paused) { run('/bin/launchctl', ['bootstrap', uidDomain(), PLIST]); paused = false; }
      else { run('/bin/launchctl', ['bootout', uidDomain() + '/' + LABEL]); paused = true; }
      update();
    } },
    'showLog:': { types: ['void', ['id']], implementation: function () { run('/usr/bin/open', ['-t', LOG]); } },
    'quit:': { types: ['void', ['id']], implementation: function () { $.NSApp.terminate(null); } },
    'tick:': { types: ['void', ['id']], implementation: function () { update(); } },
  },
});

const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const target = $.PuffinWatchTarget.alloc.init;
const item = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSVariableStatusItemLength);
const img = $.NSImage.alloc.initWithContentsOfFile(ICON);
if (img && !img.isNil()) { img.setSize($.NSMakeSize(18, 18)); item.button.image = img; } else { item.button.title = 'PW'; }
const menu = $.NSMenu.alloc.init;
const statusItem = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent('Starting...', null, '');
statusItem.enabled = false;
menu.addItem(statusItem);
menu.addItem($.NSMenuItem.separatorItem);
function add(title, sel) { const m = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, sel, ''); m.target = target; menu.addItem(m); return m; }
add('Open dashboard', 'openDashboard:');
const pauseItem = add('Pause uploads', 'togglePause:');
add('Show log', 'showLog:');
menu.addItem($.NSMenuItem.separatorItem);
add('Quit PuffinWatch menu', 'quit:');
item.menu = menu;
function update() {
  const t = statusText();
  statusItem.title = t;
  pauseItem.title = paused ? 'Resume uploads' : 'Pause uploads';
  item.button.toolTip = 'PuffinWatch: ' + t;
}
update();
$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(15, target, 'tick:', null, true);
app.run;
`;
}

/** Linux desktop indicator: Python 3 + GTK 3 with Ayatana/AppIndicator, or GtkStatusIcon as a fallback. */
export function linuxTrayScript(p: TrayPaths & { unit: string }): string {
  return `#!/usr/bin/env python3
# PuffinWatch top-bar indicator. Created by: puffinwatch agent install.
import json, os, subprocess, sys
from datetime import datetime
try:
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk, GLib
except Exception:
    sys.exit(0)  # no GTK on this machine: the agent keeps running without an icon
Indicator = None
for name in ("AyatanaAppIndicator3", "AppIndicator3"):
    try:
        gi.require_version(name, "0.1")
        Indicator = __import__("gi.repository." + name, fromlist=[name])
        break
    except Exception:
        pass

CMD = ${JSON.stringify(p.cmd)}
LOG = ${js(p.logFile)}
STATUS = ${js(p.statusFile)}
ICON = ${js(p.iconFile)}
UNIT = ${js(p.unit)}
paused = False

def systemctl(*args):
    return subprocess.run(["systemctl", "--user", *args], capture_output=True, text=True)

def status_text():
    if paused:
        return "Paused"
    if systemctl("is-active", UNIT).stdout.strip() != "active":
        return "Not running"
    try:
        with open(STATUS) as f:
            s = json.load(f)
    except Exception:
        return "Starting..."
    if s.get("state") == "error":
        return "Upload problem, retrying"
    if s.get("state") == "unlinked":
        return "Not linked - run puffinwatch login"
    t = "PuffinWatch %s running" % s["version"] if s.get("version") else "Running"
    if s.get("lastUpload"):
        t += ", last upload " + datetime.fromisoformat(s["lastUpload"].replace("Z", "+00:00")).astimezone().strftime("%H:%M")
    if s.get("todayUsd") is not None:
        t += ", today ~$%.2f" % s["todayUsd"]
    cp = s.get("cursorProblem")
    if cp == "no-login":
        t += ", Cursor: not signed in"
    elif cp == "expired":
        t += ", Cursor: open Cursor to renew login"
    elif cp == "new-login":
        t += ", Cursor: new Grok Build login (not counted yet)"
    elif cp:
        t += ", Cursor: problem, see log"
    elif s.get("cursorAt"):
        t += ", Cursor checked " + datetime.fromisoformat(s["cursorAt"].replace("Z", "+00:00")).astimezone().strftime("%H:%M")
    return t

menu = Gtk.Menu()
status_item = Gtk.MenuItem(label="Starting...")
status_item.set_sensitive(False)
menu.append(status_item)
menu.append(Gtk.SeparatorMenuItem())
def item(label, fn):
    m = Gtk.MenuItem(label=label)
    m.connect("activate", lambda _: fn())
    menu.append(m)
    return m
item("Open dashboard", lambda: subprocess.Popen(CMD + ["open"]))
def toggle():
    global paused
    paused = not paused
    systemctl("stop" if paused else "start", UNIT)
    update()
pause_item = item("Pause uploads", toggle)
item("Show log", lambda: subprocess.Popen(["xdg-open", LOG]))
menu.append(Gtk.SeparatorMenuItem())
item("Quit PuffinWatch icon", Gtk.main_quit)
menu.show_all()

if Indicator is not None:
    ind = Indicator.Indicator.new("puffinwatch", ICON if os.path.exists(ICON) else "utilities-system-monitor", Indicator.IndicatorCategory.APPLICATION_STATUS)
    ind.set_status(Indicator.IndicatorStatus.ACTIVE)
    ind.set_menu(menu)
    set_tip = lambda t: ind.set_title("PuffinWatch: " + t)
else:
    icon = Gtk.StatusIcon()
    icon.set_from_file(ICON) if os.path.exists(ICON) else icon.set_from_icon_name("utilities-system-monitor")
    icon.connect("popup-menu", lambda i, b, t: menu.popup(None, None, Gtk.StatusIcon.position_menu, i, b, t))
    set_tip = lambda t: icon.set_tooltip_text("PuffinWatch: " + t)

def update():
    t = status_text()
    status_item.set_label(t)
    pause_item.set_label("Resume uploads" if paused else "Pause uploads")
    set_tip(t)
    return True

update()
GLib.timeout_add_seconds(15, update)
Gtk.main()
`;
}
