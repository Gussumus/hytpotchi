<#
  Резервная копия того, чего нет в GitHub (аудит С3): сайт (site/hosting, site/vps), docs/ и личные скрипты
  выпуска — в архив ВНЕ OneDrive, с проверкой, что из архива всё восстанавливается байт в байт.

    powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1              # копия в C:\HytpotchiBackup
    powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -To D:\Копии  # в другую папку (лучше — флешка/другой диск)
    powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -Vps          # и ещё копию на VPS (/root/backups)

  Хранит последние 30 архивов. Восстановить: tar -xzf <архив> -C <папка проекта>.
#>
param(
  [string]$To = 'C:\HytpotchiBackup',
  [switch]$Vps,
  [string]$Server = 'root@95.170.127.194',
  [int]$Keep = 30
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) { throw "Нет $tar (нужна Windows 10 1803 или новее)" }
if ($To -like '*OneDrive*') { throw 'Копия должна лежать вне OneDrive — выберите другую папку (-To)' }

# Что не попадает в GitHub (см. .gitignore и .git/info/exclude)
$items = @('site/hosting', 'site/vps', 'site/build.ts', 'docs', 'SPEC.md', 'tools/release.ps1', 'tools/release.bat', 'tools/grant-cosmetics.ps1') |
  Where-Object { Test-Path (Join-Path $root $_) }
$exclude = @('*.zip', '*.bak', '*.tgz')

New-Item -ItemType Directory -Force $To | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$archive = Join-Path $To "hytpotchi-private-$stamp.tgz"

# 1. Архив (tar из папки проекта: так надёжнее с русскими буквами в пути)
Push-Location $root
try {
  $tarArgs = @('-czf', $archive) + ($exclude | ForEach-Object { "--exclude=$_" }) + $items
  & $tar @tarArgs
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать архив' }
} finally { Pop-Location }

# 2. Проверка восстановления: распаковать во временную папку и сравнить каждый файл с оригиналом
$check = Join-Path $env:TEMP "hyt-restore-check-$stamp"
$check = (New-Item -ItemType Directory -Force $check).FullName
try {
  & $tar -xzf $archive -C $check
  if ($LASTEXITCODE -ne 0) { throw 'Архив не распаковывается' }
  $files = Get-ChildItem $check -Recurse -File
  $bad = @()
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($check.Length + 1)
    $orig = Join-Path $root $rel
    if (-not (Test-Path $orig) -or (Get-FileHash $orig).Hash -ne (Get-FileHash $f.FullName).Hash) { $bad += $rel }
  }
  if ($bad.Count) { throw ("Восстановленные файлы не совпали с оригиналом: " + ($bad -join ', ')) }
  Write-Host ('Копия: {0} — {1:N0} КБ, файлов: {2}, восстановление проверено' -f $archive, ((Get-Item $archive).Length / 1KB), $files.Count)
} finally {
  Remove-Item -Recurse -Force $check -ErrorAction SilentlyContinue
}

# 3. Старые копии — оставить последние $Keep
Get-ChildItem $To -Filter 'hytpotchi-private-*.tgz' | Sort-Object Name -Descending | Select-Object -Skip $Keep | Remove-Item -Force

# 4. По желанию — ещё копия на VPS (другой компьютер: переживёт поломку этого диска)
if ($Vps) {
  & ssh $Server 'mkdir -p /root/backups && chmod 700 /root/backups'
  & scp $archive "${Server}:/root/backups/"
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось скопировать на VPS' }
  & ssh $Server "cd /root/backups && ls -1t hytpotchi-private-*.tgz | tail -n +$($Keep + 1) | xargs -r rm -f"
  Write-Host "Копия на VPS: /root/backups/$(Split-Path -Leaf $archive)"
}
