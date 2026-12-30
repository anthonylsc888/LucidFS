param(
    [Parameter(Mandatory=$true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"
$clean = $Version.TrimStart('v')
$tag = "v$clean"

$jsonFiles = @(
    "package.json",
    "src-tauri/tauri.conf.json",
    "installer/tauri.conf.json"
)
foreach ($f in $jsonFiles) {
    $content = Get-Content $f -Raw
    $content = $content -replace '"version"\s*:\s*"[^"]+"', "`"version`": `"$clean`""
    Set-Content -Path $f -Value $content -NoNewline
}

$tomlFiles = @(
    "src-tauri/Cargo.toml",
    "installer/Cargo.toml"
)
foreach ($f in $tomlFiles) {
    $content = Get-Content $f -Raw
    $content = [regex]::Replace($content, '(?m)^version\s*=\s*"[^"]+"', "version = `"$clean`"", 1)
    Set-Content -Path $f -Value $content -NoNewline
}

$git = "C:\Program Files\Git\cmd\git.exe"
if (-not (Test-Path $git)) { $git = "git" }

& $git add $jsonFiles $tomlFiles
& $git commit -m "chore: release $tag"
& $git tag $tag
& $git push origin main --tags

Write-Host "Release $tag pushed to GitHub!" -ForegroundColor Green
