param(
    [switch]$NoServer,
    [int]$Port = 8123
)

$ErrorActionPreference = 'Stop'
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Push-Location $repoRoot
try {
    if ($Port -lt 1 -or $Port -gt 65535) { throw "Port must be from 1 to 65535" }
    $env:PORT = "$Port"
    node scripts/dev_local_update_prepare.js
    if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare sandbox' }
    node scripts/dev_local_update_feed.js
    if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare local feed' }
    node scripts/dev_local_update_wire.js
    if ($LASTEXITCODE -ne 0) { throw 'Failed to wire sandbox updater' }
    $latest = Get-Content -LiteralPath (Join-Path $repoRoot 'release/latest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $extDir = Join-Path $repoRoot 'dist\local-update-test\extension'
    $extManifest = Get-Content -LiteralPath (Join-Path $extDir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    Write-Host ''
    Write-Host '=== 本地更新模拟已就绪 ===' -ForegroundColor Green
    Write-Host "沙箱扩展目录: $extDir"
    Write-Host "沙箱扩展版本: $($extManifest.version)（真实版本见 release/latest.json）"
    Write-Host "本地更新源  : http://127.0.0.1:$Port"
    Write-Host ''
    Write-Host '后续步骤:'
    Write-Host "  1. Chrome 打开 chrome://extensions -> 开启开发者模式 -> 加载已解压的扩展程序 -> 选 $extDir"
    Write-Host "  2. 点顶栏更新提示；有新版时展开显示「发现新版本 v$($latest.version)」，无新版时可点击图标手动检查"
    Write-Host '  3. 点击升级；首次选择此沙箱 extension 目录，已授权沙箱可直接升级 -> 写入并重载'
    Write-Host "  4. 重载后页脚版本号应变为 v$($latest.version)，下次打开弹窗应自动展示本轮更新日志"
    Write-Host ''
    if (-not $NoServer) {
        Write-Host "按 Ctrl+C 停止本地更新源（端口 $Port）" -ForegroundColor Yellow
        node scripts/dev_local_update_server.js
        if ($LASTEXITCODE -ne 0) { throw 'Local feed server stopped with an error' }
    } else {
        Write-Host "已跳过启动服务，请自行运行: " -NoNewline; Write-Host "`$env:PORT=$Port; node scripts/dev_local_update_server.js"
    }
} finally {
    Pop-Location
}
