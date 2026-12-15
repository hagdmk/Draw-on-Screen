<#
.SYNOPSIS
  Packs the Windows release build into an MSIX for the Microsoft Store.

.DESCRIPTION
  Run after `npx tauri build --no-bundle`. Uses MakePri and MakeAppx from the Windows SDK
  (installed on GitHub's windows-latest runners, and with Visual Studio). The package is left
  unsigned: the Store signs it after certification.

  Writes:
    out/msix/DrawOnScreen-<version>-x64.msix   upload this to Partner Center
    out/msix/package/                          the unpacked package, for a local test with
                                               Add-AppxPackage -Register (Developer Mode)

.PARAMETER IdentityName
  Partner Center > Product identity > Package/Identity/Name, e.g. 12345Mutlu.DrawonScreen

.PARAMETER Publisher
  Partner Center > Product identity > Package/Identity/Publisher, e.g. CN=1A2B3C4D-...

.PARAMETER PublisherDisplayName
  Partner Center > Product identity > Package/Properties/PublisherDisplayName

.PARAMETER DisplayName
  The app name reserved in Partner Center (Product management > Manage app name reservations).
  The Store rejects a package whose name is not reserved for the app.
#>
param(
  [Parameter(Mandatory)] [string] $IdentityName,
  [Parameter(Mandatory)] [string] $Publisher,
  [Parameter(Mandatory)] [string] $PublisherDisplayName,
  [string] $DisplayName = "Draw on Screen"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root "src-tauri/target/release/draw-on-screen.exe"
if (-not (Test-Path $exe)) { throw "Build the app first: npx tauri build --no-bundle" }

# The Store needs a.b.c.0 with a first part above 0, and every update must be higher than the
# last. App version 0.6.0 becomes 1.6.0.0 and 1.0.0 becomes 2.0.0.0, so the order always holds.
$conf = Get-Content (Join-Path $root "src-tauri/tauri.conf.json") -Raw | ConvertFrom-Json
$parts = $conf.version.Split("-")[0].Split(".") | ForEach-Object { [int]$_ }
$version = "{0}.{1}.{2}.0" -f ($parts[0] + 1), $parts[1], $parts[2]

$sdk = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\makeappx.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $sdk) { throw "Windows SDK not found: install it with Visual Studio Installer." }
$makeappx = $sdk.FullName
$makepri = Join-Path $sdk.DirectoryName "makepri.exe"

$out = Join-Path $root "out/msix"
$pkg = Join-Path $out "package"
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $pkg | Out-Null
Copy-Item $exe $pkg
Copy-Item (Join-Path $root "src-tauri/msix/Assets") $pkg -Recurse

function Escape([string] $s) { [Security.SecurityElement]::Escape($s) }
$manifest = (Get-Content (Join-Path $root "src-tauri/msix/AppxManifest.xml") -Raw).
  Replace('$IDENTITY_NAME$', (Escape $IdentityName)).
  Replace('$PUBLISHER$', (Escape $Publisher)).
  Replace('$PUBLISHER_DISPLAY_NAME$', (Escape $PublisherDisplayName)).
  Replace('$DISPLAY_NAME$', (Escape $DisplayName)).
  Replace('$VERSION$', $version)
[IO.File]::WriteAllText((Join-Path $pkg "AppxManifest.xml"), $manifest)

# resources.pri lets Windows pick the right logo size for each scale and taskbar size.
$priconfig = Join-Path $out "priconfig.xml"
& $makepri createconfig /cf $priconfig /dq en-US /pv 10.0.0 /o
if ($LASTEXITCODE) { throw "makepri createconfig failed" }
& $makepri new /pr $pkg /cf $priconfig /mn (Join-Path $pkg "AppxManifest.xml") /of (Join-Path $pkg "resources.pri") /o
if ($LASTEXITCODE) { throw "makepri new failed" }

$msix = Join-Path $out "DrawOnScreen-$version-x64.msix"
& $makeappx pack /d $pkg /p $msix /o
if ($LASTEXITCODE) { throw "makeappx pack failed" }

Write-Host "Built $msix (package version $version)"
