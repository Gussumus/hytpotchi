$ErrorActionPreference='Stop'
$tag=$env:GITHUB_REF_NAME
$version=(Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
if ($tag -ne "v$version" -or !$env:RELEASE_NOTES) {throw 'Expected matching tag, version and release notes'}
$out=Join-Path $PWD 'src-tauri/target/setup'
$setup="Hytpotchi_${version}_x64-setup.exe"
$update="Hytpotchi_${version}_x64-update.exe"
$payload=Join-Path $PWD "src-tauri/target/release/bundle/nsis/$setup"
$signature=(Get-Content -Raw "$payload.sig").Trim()
if (!$signature) {throw 'Missing signed updater'}
& ./src-tauri/installer/build.ps1 -Package $payload
Copy-Item "$out/Hytpotchi-Setup-$version.exe" "$out/$setup"
Copy-Item $payload "$out/$update"
Copy-Item "$payload.sig" "$out/$update.sig"
$test=Start-Process "$out/$setup" -ArgumentList '--self-test' -WindowStyle Hidden -PassThru
if (!$test.WaitForExit(60000) -or $test.ExitCode -ne 0) {throw 'Wizard self-test failed'}

# Test the embedded installer only on a fresh GitHub-hosted Windows runner.
if ($env:RUNNER_ENVIRONMENT -eq 'github-hosted') {
    $target=Join-Path $env:RUNNER_TEMP 'Hytpotchi test'
    $test=Start-Process $payload -ArgumentList "/S /NS /D=$target" -WindowStyle Hidden -PassThru
    if (!$test.WaitForExit(180000) -or $test.ExitCode -ne 0) {throw 'NSIS installation failed'}
    if ((Get-Item "$target/hytpotchi.exe").VersionInfo.ProductVersion -ne $version) {throw 'Installed version mismatch'}
}
& node node_modules/@tauri-apps/cli/tauri.js signer sign --app-version $version "$out/$setup"
if ($LASTEXITCODE -ne 0 -or !(Test-Path "$out/$setup.sig")) {throw 'Setup signing failed'}
$platform=@{
    signature=$signature
    url="https://github.com/$env:GITHUB_REPOSITORY/releases/download/$tag/$update"
}
@{
    version=$version
    notes=$env:RELEASE_NOTES
    pub_date=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms=@{'windows-x86_64'=$platform; 'windows-x86_64-nsis'=$platform}
} | ConvertTo-Json -Depth 5 | Set-Content "$out/latest.json" -Encoding utf8NoBOM
@"
$env:RELEASE_NOTES

---

**Первая установка или ручное обновление** — скачайте **$setup**.
Если лаунчер уже установлен, он получит обновление автоматически. Файл **$update** предназначен для автообновления.
"@ | Set-Content "$out/notes.md" -Encoding utf8NoBOM
& gh release create $tag --verify-tag --title "Hytpotchi $tag" --notes-file "$out/notes.md" "$out/$setup" "$out/$setup.sig" "$out/$update" "$out/$update.sig" "$out/latest.json"
if ($LASTEXITCODE -ne 0) {throw 'GitHub release failed'}
