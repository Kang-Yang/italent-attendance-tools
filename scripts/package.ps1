$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$manifestPath = Join-Path $repoRoot 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version

$distDir = Join-Path $repoRoot 'dist'
$stagingDir = Join-Path $distDir '_package'
$zipName = "italent-attendance-tools-v$version.zip"
$zipPath = Join-Path $distDir $zipName
$releaseDir = Join-Path $repoRoot 'release'

$includePaths = @(
    'manifest.json',
    'popup.html',
    'changelog.html',
    'CHANGELOG.md',
    'LICENSE',
    'src',
    'icons',
    'vendor'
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

# 更新发布目录：latest.json 指向 jsDelivr 多镜像，zip 同步到 release/
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$releaseZip = Join-Path $releaseDir $zipName
Copy-Item -LiteralPath $zipPath -Destination $releaseZip -Force
Get-ChildItem -LiteralPath $releaseDir -Filter 'italent-attendance-tools-v*.zip' |
    Where-Object { $_.Name -ne $zipName } |
    Remove-Item -Force

$notes = @()
$inLatestSection = $false
$changelogPath = Join-Path $repoRoot 'CHANGELOG.md'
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
$sha256 = ([System.BitConverter]::ToString($sha.ComputeHash($zipBytes)) -replace '-', '').ToLowerInvariant()
$sha.Dispose()
$packageRelPath = "release/$zipName"
$latest = [ordered]@{
    version    = $version
    packageUrl = $packageRelPath
    sha256     = $sha256
    notes      = $notes
    sources    = @(
        "https://cdn.jsdelivr.net/gh/Kang-Yang/italent-attendance-tools@master/$packageRelPath",
        "https://fastly.jsdelivr.net/gh/Kang-Yang/italent-attendance-tools@master/$packageRelPath",
        "https://gcore.jsdelivr.net/gh/Kang-Yang/italent-attendance-tools@master/$packageRelPath"
    )
}
$latest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $releaseDir 'latest.json') -Encoding UTF8
$latest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $distDir 'latest.json') -Encoding UTF8

Write-Host "Package created: $zipPath"
Write-Host "Release zip synced: $releaseZip"
Write-Host "latest.json updated: $(Join-Path $releaseDir 'latest.json')"
