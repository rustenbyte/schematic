<#
.SYNOPSIS
Installs schematic on this Windows machine. No administrator rights are needed.

.DESCRIPTION
What ops/install.sh does on the Mac: it checks what the app needs, sets up the map engine, builds the web app, writes
a first config, and starts the hub now and at each sign-in (a shortcut in the Startup folder, which runs ops\hub.ps1).
Run it again after pulling changes; it keeps your config.

  ops\install.ps1 [-Node <node.exe>] [-Claude <claude.exe>] [-NoStartup]

-Node     the Node to use (24.15 or later), when the one on the PATH is older or there is none. The zip from
          nodejs.org unpacks into any folder.
-Claude   Claude Code's claude.exe, when it is not on the PATH or in %USERPROFILE%\.local\bin.
-NoStartup  build and configure only: start the hub yourself, with ops\hub.ps1 start.
#>
param([string]$Node, [string]$Claude, [switch]$NoStartup)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$data = Join-Path $env:USERPROFILE '.schematic'
$utf8 = New-Object System.Text.UTF8Encoding $false

function Fail($message) { Write-Error "install: $message"; exit 1 }
function Find($name) {
  $found = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $found) { return $null }
  return $found.Source
}
# A program's own failure ends the install: PowerShell goes on after one unless told.
function Run($what, [scriptblock]$command) {
  & $command
  if ($LASTEXITCODE -ne 0) { Fail "$what failed (exit $LASTEXITCODE)" }
}

if (-not $Node) { $Node = Find 'node.exe' }
if (-not $Node -or -not (Test-Path $Node)) { Fail 'node is missing (Node 24.15 or later): unpack the Windows zip from nodejs.org and pass its node.exe with -Node' }
& $Node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||(a===24&&b>=15)?0:1)'
if ($LASTEXITCODE -ne 0) { Fail "node $(& $Node --version) is too old: the web app's build needs 24.15 or later. Pass a newer one with -Node" }
if (-not (Find 'git.exe')) { Fail 'git is missing' }
if (-not (Find 'uv.exe')) { Fail 'uv is missing (for the map engine): https://docs.astral.sh/uv/' }
if (-not $Claude) {
  $usual = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
  $Claude = if (Test-Path $usual) { $usual } else { Find 'claude.exe' }
}
if (-not $Claude -or -not (Test-Path $Claude)) { Fail 'claude is missing: pass Claude Code''s claude.exe with -Claude' }

# The chosen Node first, for npm and for what the build starts.
$env:Path = (Split-Path -Parent $Node) + ';' + $env:Path

'Setting up the map engine'
Push-Location (Join-Path $repo 'schematic')
try {
  # A Python path set for the whole machine would put its packages before the engine's own.
  $kept = $env:PYTHONPATH
  $env:PYTHONPATH = $null
  Run 'uv sync' { uv sync --no-dev }
  $env:PYTHONPATH = $kept
} finally { Pop-Location }

'Building the web app'
Push-Location (Join-Path $repo 'web')
try {
  Run 'npm ci' { npm ci --no-audit --no-fund }
  Run 'npm run build' { npm run build }
} finally { Pop-Location }

New-Item -ItemType Directory -Force $data | Out-Null
[System.IO.File]::WriteAllText((Join-Path $data 'node.txt'), $Node, $utf8)
$config = Join-Path $data 'config.json'
if (-not (Test-Path $config)) {
  $first = [ordered]@{ roots = @('~/dev/projects'); pinned = @(); allowedLogins = @() }
  # Named only where the hub would not find it by itself.
  if ($Claude -ne (Join-Path $env:USERPROFILE '.local\bin\claude.exe') -and $Claude -ne (Find 'claude.exe')) { $first.claudeBin = $Claude }
  # Kept here: the variable may be gone at the next sign-in, or absent where the hub starts.
  if ($env:CLAUDE_CONFIG_DIR) { $first.claudeConfigDir = $env:CLAUDE_CONFIG_DIR }
  [System.IO.File]::WriteAllText($config, (($first | ConvertTo-Json) + "`n"), $utf8)
  "Wrote ${config}: set roots to the folders that hold your projects"
}
if (-not (Find 'gh.exe')) { 'gh is not on the PATH: the GitHub view and Work to accept are off until it is (or ghBin in config.json names it)' }

if ($NoStartup) {
  'Built. Start the hub with ops\hub.ps1 start'
} else {
  $shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'schematic hub.lnk'
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
  $link.TargetPath = (Get-Process -Id $PID).Path
  $link.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" run' -f (Join-Path $repo 'ops\hub.ps1')
  $link.WorkingDirectory = $repo
  $link.WindowStyle = 7
  $link.Description = 'Starts the schematic hub at sign-in'
  $link.Save()
  & (Join-Path $repo 'ops\hub.ps1') restart
  "The hub runs: http://127.0.0.1:4400 (log: $(Join-Path $data 'hub.log')). It starts at each sign-in: $shortcut"
}
'Projects on a network share: git refuses a worktree there until its folder is a safe.directory in your git settings.'
'Not on Windows yet: speech, and the phone (ops/tailscale-serve.sh).'
