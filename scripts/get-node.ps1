# Downloads a private copy of Node.js into the ".node" folder for Coldmail (Windows).
# Called by start.bat when this computer has no Node.js, or one that is too old.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$version = 'v26.14.0'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root '.node'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
$name = "node-$version-win-$arch"
$base = "https://nodejs.org/dist/$version"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("coldmail-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  Write-Host '  Downloading Node.js for Coldmail (only the first time, about 30 MB)...'
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$name.zip" -OutFile "$tmp\$name.zip"
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
  $line = ($sums -split "`n") | Where-Object { $_ -match " $name\.zip$" } | Select-Object -First 1
  $expected = ($line -split '\s+')[0]
  $actual = (Get-FileHash -Algorithm SHA256 "$tmp\$name.zip").Hash
  if (-not $expected -or $expected.ToLower() -ne $actual.ToLower()) { throw 'The download was damaged. Please try again.' }

  Expand-Archive -Path "$tmp\$name.zip" -DestinationPath $tmp -Force
  if (Test-Path $target) { Remove-Item -Recurse -Force $target }
  Move-Item "$tmp\$name" $target
  # A new Node.js may need the packages rebuilt.
  $modules = Join-Path $root 'node_modules'
  if (Test-Path $modules) { Remove-Item -Recurse -Force $modules }
} catch {
  Write-Host ''
  Write-Host "  Could not download Node.js: $($_.Exception.Message)"
  Write-Host '  Check your internet connection and try again.'
  exit 1
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
