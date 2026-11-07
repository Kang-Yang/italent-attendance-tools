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

# 刷新 latest.json：版本号、zip 校验值、最新版本说明
$changelogPath = Join-Path $repoRoot 'CHANGELOG.md'
$latestJsonPath = Join-Path $distDir 'latest.json'
$notes = @()
$inLatestSection = $false
foreach ($line in (Get-Content -LiteralPath $changelogPath -Encoding UTF8)) {
    if ($line -match '^##\s+v?([\d.]+)\s*\(') {
        if ($inLatestSection) { break }
        $inLatestSection = $true
        continue
    }
    if ($inLatestSection -and $line -match '^\s*[-*]\s+(.+)$') {
        $notes += $Matches[1].Trim()
    }
}
$sha = [System.Security.Cryptography.SHA256]::Create()
$zipBytes = [System.IO.File]::ReadAllBytes($zipPath)
$sha256 = [System.BitConverter]::ToString($sha.ComputeHash($zipBytes)).Replace('-', '').ToLowerInvariant()
$latest = [ordered]@{
    version    = $version
    packageUrl = "italent-attendance-tools-v$version.zip"
    sha256     = $sha256
    notes      = $notes
}
$latest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $latestJsonPath -Encoding UTF8

Write-Host "Package created: $zipPath"
Write-Host "latest.json updated: $latestJsonPath"
