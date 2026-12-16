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

start and restart start the hub apart from the terminal they are typed in. A workflow's terminal ends all it started
when the workflow stops: a hub a chat restarted there would stop with it.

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

# Starts a program in a hidden console of its own, outside the job this shell may be in. A workflow's terminal is a job
# that ends all it started when the workflow stops (hub\src\conpty_host.py): a hub a chat restarted there would stop
# with it. Says the new process's id, or the Windows error as a negative number: 5 where the job lets nothing leave it.
function Start-OutsideJob([string]$program, [string]$arguments) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HubStart {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInformation { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation started);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  const uint CREATE_NEW_CONSOLE = 0x10, CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
  const int STARTF_USESHOWWINDOW = 1;
  const short SW_HIDE = 0;
  public static int Start(string program, string arguments, string directory) {
    StartupInfo startup = new StartupInfo { cb = Marshal.SizeOf(typeof(StartupInfo)), dwFlags = STARTF_USESHOWWINDOW, wShowWindow = SW_HIDE };
    ProcessInformation started;
    StringBuilder line = new StringBuilder("\"" + program + "\" " + arguments);
    if (!CreateProcessW(program, line, IntPtr.Zero, IntPtr.Zero, false, CREATE_NEW_CONSOLE | CREATE_BREAKAWAY_FROM_JOB, IntPtr.Zero, directory, ref startup, out started)) return -Marshal.GetLastWin32Error();
    CloseHandle(started.hThread);
    CloseHandle(started.hProcess);
    return started.dwProcessId;
  }
}
'@
  return [HubStart]::Start($program, $arguments, $repo)
}

function Start-Hub {
  if (@(Get-HubProcesses).Count -gt 0) { 'The hub runs already.'; return }
  $shell = (Get-Process -Id $PID).Path
  $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" run' -f $PSCommandPath
  $started = Start-OutsideJob $shell $arguments
  if ($started -eq -5) {
    # A workflow's terminal from before its job let anything leave: the hub runs, until that workflow stops.
    Start-Process -FilePath $shell -ArgumentList $arguments -WorkingDirectory $repo -WindowStyle Hidden | Out-Null
    'This terminal ends all it started when it stops, the hub too: start the hub again from a terminal outside schematic.'
  } elseif ($started -lt 0) {
    throw "the hub did not start: Windows error $(-$started)"
  }
  "The hub starts: its output is in $log"
}

# The hub, again each time it stops, as launchd keeps it (KeepAlive, with ten seconds between two starts).
function Invoke-Hub {
  New-Item -ItemType Directory -Force (Join-Path $data 'run') | Out-Null
  $node = Get-HubNode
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
