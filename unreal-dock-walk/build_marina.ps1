<#
Builds the Unreal version of the dock walk, start to finish.

  powershell -ExecutionPolicy Bypass -File build_marina.ps1                 everything
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Time dusk      a different time of day: golden, afternoon or dusk
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only shots     just one step: export, game, trees, level, shots or walktest
  powershell -ExecutionPolicy Bypass -File build_marina.ps1 -Only level -Reuse   rebuild the level quickly, importing only what changed

The Unreal project goes in  <your user folder>\NewBernMarinaUE  (outside OneDrive, because it is large).
#>
param(
  [ValidateSet('all','export','game','trees','level','shots','walktest')][string]$Only = 'all',
  [ValidateSet('golden','afternoon','dusk')][string]$Time = 'golden',
  [string]$Project = (Join-Path $env:USERPROFILE 'NewBernMarinaUE'),
  [string]$Engine = '',
  [switch]$Reuse
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
function Say($t) { Write-Host "`n== $t" -ForegroundColor Cyan }

if (-not $Engine) {   # look where the Epic Games Launcher puts it, newest first
  $spots = @("$env:USERPROFILE\Epic Games\UE_5.*", "$env:ProgramFiles\Epic Games\UE_5.*", 'D:\Epic Games\UE_5.*')
  $found = Get-ChildItem $spots -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path "$($_.FullName)\Engine\Binaries\Win64\UnrealEditor.exe" } | Sort-Object { [int]($_.Name -replace 'UE_5\.', '') } -Descending | Select-Object -First 1
  if (-not $found) { throw 'Unreal Engine 5 was not found. Install it from the Epic Games Launcher, or add -Engine "C:\path\to\UE_5.9".' }
  $Engine = $found.FullName
}
$bin = "$Engine\Engine\Binaries\Win64"; $up = "$Project\NewBernMarina.uproject"
Write-Host "Unreal:  $Engine`nProject: $Project"
$do = if ($Only -eq 'all') { 'export','game','trees','level','shots' } else { @($Only) }

function Editor($script, $what) {
  $log = "$Project\Saved\Logs\$what.log"
  $env:MARINA_QUIT = '1'; $env:MARINA_TIME = $Time; $env:MARINA_REUSE = if ($Reuse) { '1' } else { '' }
  $a = @("`"$up`"", "-ExecCmds=`"py $($script -replace '\\','/')`"", '-RenderOffscreen', '-unattended', '-nosplash', '-nosound', "-abslog=`"$log`"")
  $p = Start-Process "$bin\UnrealEditor-Cmd.exe" $a -PassThru -Wait -WindowStyle Hidden
  Remove-Item Env:MARINA_QUIT
  Get-Content $log | Select-String 'MARINA |TREES |LogPython: Error|Fatal error' | ForEach-Object { ($_.Line -replace '^\[[^\]]*\]\[[^\]]*\]', '') } | Write-Host
}

New-Item -ItemType Directory -Force $Project | Out-Null
Copy-Item "$here\project\*" $Project -Recurse -Force

if ($do -contains 'export') { Say 'Exporting the dock walk from the website files'
  python "$here\tools\export_dock_walk.py" "$Project\Import"; if ($LASTEXITCODE) { throw 'The export failed.' }
  python "$here\tools\check_export.py" "$Project\Import" | Select-Object -Last 6; if ($LASTEXITCODE) { throw 'The exported files have problems (see above).' } }
if ($do -contains 'game') { Say 'Compiling the walking game (about a minute)'
  & "$Engine\Engine\Build\BatchFiles\Build.bat" NewBernMarinaEditor Win64 Development "-Project=$up" -WaitMutex | Select-String 'error|warning C|Result:|Total execution' | Write-Host
  if ($LASTEXITCODE) { throw 'Compiling failed. Is Visual Studio with "Desktop development with C++" installed, and is the Unreal editor closed?' } }
if ($do -contains 'trees' -and $Reuse -and (Test-Path "$Project\Content\Marina\Trees\SM_Tree_*.uasset")) { Say 'Trees are already grown' }
elseif ($do -contains 'trees') { Say 'Growing trees'; Editor "$here\unreal\grow_trees.py" 'grow_trees' }
if ($do -contains 'level') { Say "Building the marina ($Time)"; Editor "$here\unreal\setup_marina.py" 'setup_marina' }
if ($do -contains 'shots') { Say 'Taking pictures'
  $out = "$Project\Pictures\$Time"; New-Item -ItemType Directory -Force $out | Out-Null
  $p = Start-Process "$bin\UnrealEditor.exe" @("`"$up`"", '-game', '-RenderOffscreen', '-windowed', '-ResX=1920', '-ResY=1080', '-ForceRes', '-unattended', '-nosound', "-MarinaShots=`"$($out -replace '\\','/')`"", "-abslog=`"$Project\Saved\Logs\shots.log`"") -PassThru -Wait
  Get-Content "$Project\Saved\Logs\shots.log" | Select-String 'LogMarina|Fatal error|Failed to compile Material' | ForEach-Object { ($_.Line -replace '^\[[^\]]*\]\[[^\]]*\]', '') } | Write-Host
  Write-Host "Pictures are in $out" }
if ($do -contains 'walktest') { Say 'Walking C Dock by itself to test the floor (no picture, faster than real time)'
  $p = Start-Process "$bin\UnrealEditor.exe" @("`"$up`"", '-game', '-nullrhi', '-benchmark', '-fps=30', '-unattended', '-nosound', '-MarinaWalkTest', "-abslog=`"$Project\Saved\Logs\walktest.log`"") -PassThru -Wait
  Get-Content "$Project\Saved\Logs\walktest.log" | Select-String 'WALKTEST' | ForEach-Object { ($_.Line -replace '^\[[^\]]*\]\[[^\]]*\]', '') } | Write-Host }
Say 'Done'
