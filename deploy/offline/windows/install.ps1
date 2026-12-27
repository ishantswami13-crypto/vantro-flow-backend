# Installs the offline Halvor on a Windows PC that has WSL 2 but no Docker.
# Everything comes from where it is published: the code from GitHub, the
# database from the official Postgres image, Node.js from nodejs.org and the
# packages from npm. The big downloads are checked against fixed fingerprints.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Dir D:\Halvor -Backend <commit> -Frontend <commit>
#
# It makes one new WSL machine named Halvor inside -Dir and changes no other. Run
# again with newer commits, with Halvor closed, it updates that machine: the
# accounts and everything in them stay.
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$Backend,
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$Frontend
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$node = 'v22.24.0'
$nodeHash = '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463'
# postgres:17-bookworm for amd64, 17.12, manifest sha256:c971265bf9c7e0a53d124a8d1d08ec8ced4d51476eba8ae119301a925f8b83f5
$layers = @(
  '4f533ded413922a274cb1da49863b31e97ccade8007d1238b7644a7534bc3200',
  '874fa737613a5df47658c45526dd5feb9c99eee9a52de4408f3072c41eefffc8',
  '9874add2db3640ee3d481763484755726218c79aca3bd71ebdd855f867843b07',
  '115d934598731909de38f5e2a000e5b3d8f6878930877a087ebd4d8d32cbce84',
  'fd9b637ab687ef7af80d76caac3f97f1bb504ded8365dd1d7b2edd54c82d3c57',
  '8f6e645526191385a508eba49a32a194a5c41b879dd03c8c008529733e684767',
  '4bf4895930ec80e784a78b292f5f9dc7d8340eb2d6a254c4ce153f7cb8e9057a',
  '1a22273b9e846e49858c695a57e411629b3a156f42062a83e754f54d2715be3d',
  '1dd8efd4222518d4e04ad9ccccf61ecbe6967ac540f41c981d624d564a378b34',
  'f439c8fcacb431819017d83ef0b8ab37b9d41d9cfef206c43b03adfba08e2160',
  '3e74bd71323f524ee712a2d1bbf2ca99d0e7ce49703ea21145a070449de85f24',
  'e83aa9dfadac24066416c0c323ae69282d09ba7188feddbe011f40dba525e891',
  'e0d4d13ac81ecfc0e92fb7048ddad1b871edd940a9e4fa1fa0643db9b8f87604'
)

$Dir = [IO.Path]::GetFullPath($Dir)
$parts = Join-Path $Dir 'parts'
$machine = Join-Path $Dir 'machine'
$update = (wsl.exe --list --quiet) -contains 'Halvor'
if ($update -and (wsl.exe --list --running --quiet) -contains 'Halvor') { throw 'Halvor is open. Close it, wait a minute and run this again.' }
if (-not $update -and (Test-Path $machine)) { throw "$machine already exists, so nothing was changed." }
New-Item -ItemType Directory -Force $parts | Out-Null

function Get-Part([string]$Name, [string]$Url, [string]$Hash, [string]$Token) {
  $file = Join-Path $parts $Name
  if ($Hash -and (Test-Path $file) -and (Get-FileHash $file -Algorithm SHA256).Hash -eq $Hash) { return }
  Write-Host "Downloading $Name"
  $more = @(); if ($Token) { $more = @('-H', "Authorization: Bearer $Token") }
  curl.exe -fsSL --retry 4 --retry-delay 3 @more -o $file $Url
  if ($LASTEXITCODE -ne 0) { throw "Could not download $Url" }
  if ($Hash -and (Get-FileHash $file -Algorithm SHA256).Hash -ne $Hash) { Remove-Item $file; throw "$Name is not the file that was expected." }
}

if (-not $update) {
  $token = (Invoke-RestMethod 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/postgres:pull').token
  for ($i = 0; $i -lt $layers.Count; $i++) {
    $name = if ($i -eq 0) { 'base.tar.gz' } else { 'layer-{0:d2}.tar.gz' -f $i }
    Get-Part $name "https://registry-1.docker.io/v2/library/postgres/blobs/sha256:$($layers[$i])" $layers[$i] $token
  }
}
Get-Part 'node.tar.gz' "https://nodejs.org/dist/$node/node-$node-linux-x64.tar.gz" $nodeHash ''
Get-Part 'backend.tar.gz' "https://codeload.github.com/ishantswami13-crypto/vantro-flow-backend/tar.gz/$Backend" '' ''
Get-Part 'frontend.tar.gz' "https://codeload.github.com/ishantswami13-crypto/vantro-flow-frontend/tar.gz/$Frontend" '' ''
Copy-Item (Join-Path $PSScriptRoot 'build.sh') $parts -Force

if (-not $update) {
  Write-Host 'Making the Halvor machine'
  wsl.exe --import Halvor $machine (Join-Path $parts 'base.tar.gz') --version 2
  if ($LASTEXITCODE -ne 0) { throw 'WSL could not make the machine.' }
}
# The machine sees none of the PC's folders by itself, so this one is lent to it for the build.
wsl.exe -d Halvor -u root --cd / -- mkdir -p /mnt/parts
wsl.exe -d Halvor -u root --cd / -- mount -t drvfs $parts.Replace('\', '/') /mnt/parts
if ($LASTEXITCODE -eq 0) { wsl.exe -d Halvor -u root --cd / -- bash /mnt/parts/build.sh /mnt/parts }
if ($LASTEXITCODE -ne 0) {
  if ($update) { throw 'The update could not be built. The messages above say why. Your data is safe.' }
  wsl.exe --unregister Halvor | Out-Null # made above, and still empty
  throw 'Halvor could not be built. The messages above say why. The downloads were kept.'
}
wsl.exe --terminate Halvor | Out-Null # so that it starts next with its own settings

foreach ($file in 'Halvor.ps1', 'Halvor.ico') { Copy-Item (Join-Path $PSScriptRoot $file) $Dir -Force }
foreach ($cmd in 'Back up Halvor.cmd', 'Restore Halvor.cmd', 'Reset password.cmd') {
  Get-Content (Join-Path $PSScriptRoot $cmd) | Set-Content (Join-Path $Dir $cmd) -Encoding Ascii
}
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Halvor.lnk'))
# conhost --headless: without it a black window flashes up before Halvor's own.
$link.TargetPath = "$env:SystemRoot\System32\conhost.exe"
$link.Arguments = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $Dir 'Halvor.ps1')`""
$link.IconLocation = Join-Path $Dir 'Halvor.ico'
$link.WorkingDirectory = $Dir
$link.Save()
Write-Host "Installed. Open Halvor from the Desktop. $parts is no longer needed."
