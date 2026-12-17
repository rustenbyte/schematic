<#
.SYNOPSIS
The hub on Windows: started, stopped, and kept running.

.DESCRIPTION
On the Mac launchd runs the hub (com.schematic.hub.plist). Windows has no launchd: ops\install.ps1 puts a shortcut in
the Startup folder, which runs this script at sign-in. It starts the hub, and starts it again when it stops, so the hub
restarts itself when accepted work changed its code.

  ops\hub.ps1 start      start it now, in a hidden window
  ops\hub.ps1 stop       stop it; the workflows keep running, and the next hub finds them
  ops\hub.ps1 restart    after a change to the hub, or to config.json
  ops\hub.ps1 status
  ops\hub.ps1 run        what the shortcut runs: the hub in this window, again when it stops

What the hub writes is in hub.log in its data folder (%USERPROFILE%\.schematic).
#>
param([Parameter(Position = 0)][ValidateSet('start', 'stop', 'restart', 'status', 'run')][string]$Verb = 'status')

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$data = if ($env:CI_DATA_DIR) { $env:CI_DATA_DIR } else { Join-Path $env:USERPROFILE '.schematic' }
$pidFile = Join-Path $data 'run\hub.pid'
$log = Join-Path $data 'hub.log'

# The Node that runs the hub: the one install.ps1 found (node.txt in the data folder), else the one on the PATH.
function Get-HubNode {
  $kept = Join-Path $data 'node.txt'
  if (Test-Path $kept) {
    $node = (Get-Content $kept -TotalCount 1).Trim()
    if (Test-Path $node) { return $node }
  }
  $found = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $found) { throw 'node is missing: run ops\install.ps1' }
  return $found.Source
}

# The two processes of a running hub, from hub.pid: this script as `run`, and the hub's node. A number another program
# took since is not ours: each is taken only with the name it had.
function Get-HubProcesses {
  if (-not (Test-Path $pidFile)) { return @() }
  $found = @()
  foreach ($line in Get-Content $pidFile) {
    $id, $name = $line -split ' ', 2
    $process = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
    if ($null -ne $process -and $process.ProcessName -eq $name) { $found += $process }
  }
  return $found
}

function Stop-Hub {
  $running = @(Get-HubProcesses)
  # Each by itself, never with what it started: the workflows' terminals are the hub's children, and stay.
  foreach ($process in $running) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  if ($running.Count -gt 0) { 'The hub is stopped. Its workflows keep running.' } else { 'The hub was not running.' }
}

function Start-Hub {
  if (@(Get-HubProcesses).Count -gt 0) { 'The hub runs already.'; return }
  $shell = (Get-Process -Id $PID).Path
  $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" run' -f $PSCommandPath
  Start-Process -FilePath $shell -ArgumentList $arguments -WindowStyle Hidden | Out-Null
  "The hub starts: its output is in $log"
}

# The hub, again each time it stops, as launchd keeps it (KeepAlive, with ten seconds between two starts).
function Invoke-Hub {
  New-Item -ItemType Directory -Force (Join-Path $data 'run') | Out-Null
  $node = Get-HubNode
  # That Node first on the PATH, as install.ps1 builds with it: what the hub starts runs on it too, where an older one
  # comes first (an app's npm, the web app's build for accepted work, the workflows' shells).
  $env:Path = (Split-Path -Parent $node) + ';' + $env:Path
  $main = Join-Path $repo 'hub\src\main.ts'
  # Tells the hub that it is started again here: it then restarts itself for accepted work (hub\src\kept-windows.ts).
  $env:CI_KEPT_BY = 'hub.ps1'
  while ($true) {
    # cmd.exe adds the hub's output to the log. The hub keeps this window's console, hidden, so that the programs it
    # starts (git, gh) open no window of their own.
    $line = '/d /s /c ""{0}" "{1}" >> "{2}" 2>&1"' -f $node, $main, $log
    $started = Start-Process -FilePath $env:ComSpec -ArgumentList $line -WorkingDirectory (Join-Path $repo 'hub') -NoNewWindow -PassThru
    $hub = $null
    for ($tries = 0; $tries -lt 50 -and $null -eq $hub -and -not $started.HasExited; $tries++) {
      Start-Sleep -Milliseconds 100
      $hub = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($started.Id) AND Name='node.exe'" | Select-Object -First 1
    }
    $lines = @("$PID $((Get-Process -Id $PID).ProcessName)")
    if ($null -ne $hub) { $lines += "$($hub.ProcessId) node" }
    Set-Content -Path $pidFile -Value $lines
    $started.WaitForExit()
    Add-Content -Path $log -Value "$(Get-Date -Format o) the hub stopped: it starts again in 10 seconds"
    Start-Sleep -Seconds 10
  }
}

switch ($Verb) {
  'run' { Invoke-Hub }
  'start' { Start-Hub }
  'stop' { Stop-Hub }
  'restart' { Stop-Hub; Start-Hub }
  'status' {
    $running = @(Get-HubProcesses | Where-Object { $_.ProcessName -eq 'node' })
    if ($running.Count -gt 0) { "The hub runs (process $($running[0].Id)). Its output is in $log" } else { 'The hub is not running: ops\hub.ps1 start' }
  }
}
