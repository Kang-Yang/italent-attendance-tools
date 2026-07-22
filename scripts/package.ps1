$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$manifestPath = Join-Path $repoRoot 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version

$distDir = Join-Path $repoRoot 'dist'
$stagingDir = Join-Path $distDir '_package'
$zipPath = Join-Path $distDir "italent-attendance-tools-v$version.zip"

$includePaths = @(
    'manifest.json',
    'popup.html',
    'changelog.html',
    'CHANGELOG.md',
    'LICENSE',
    'src',
    'icons'
)

if (Test-Path -LiteralPath $stagingDir) {
    Remove-Item -LiteralPath $stagingDir -Recurse -Force
}

New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null

foreach ($relativePath in $includePaths) {
    $sourcePath = Join-Path $repoRoot $relativePath
    if (-not (Test-Path -LiteralPath $sourcePath)) {
        throw "Required package path is missing: $relativePath"
    }

    Copy-Item -LiteralPath $sourcePath -Destination $stagingDir -Recurse -Force
}

New-Item -ItemType Directory -Path $distDir -Force | Out-Null
Compress-Archive -Path (Join-Path $stagingDir '*') -DestinationPath $zipPath -Force
Remove-Item -LiteralPath $stagingDir -Recurse -Force

Write-Host "Package created: $zipPath"
