param([string]$Package,[switch]$Preview)
$ErrorActionPreference='Stop'
$root=Resolve-Path "$PSScriptRoot/../.."
$version=(Get-Content -Raw "$root/src-tauri/tauri.conf.json"|ConvertFrom-Json).version
$out="$root/src-tauri/target/setup"
New-Item $out -ItemType Directory -Force | Out-Null
if(!$Preview -and !$Package){$Package="$root/src-tauri/target/release/bundle/nsis/Hytpotchi_"+$version+"_x64-setup.exe"}
$framework="$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319"
$name=if($Preview){"SakuraPreview"}else{"Setup"}
$file="$out/Hytpotchi-$name-$version.exe"
@"
using System.Reflection;
[assembly:AssemblyTitle("Hytpotchi $name")]
[assembly:AssemblyProduct("Hytpotchi")]
[assembly:AssemblyVersion("$version.0")]
[assembly:AssemblyInformationalVersion("$version")]
internal static class Build {public const string Release="$version";public const bool Preview=$($Preview.IsPresent.ToString().ToLowerInvariant());}
"@ | Set-Content "$out/Build.cs" -Encoding UTF8
$opts=@('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',"/out:$file","/win32icon:$root/src-tauri/icons/icon.ico",
 "/resource:$PSScriptRoot/Setup.xaml,layout","/resource:$root/src-tauri/icons/128x128.png,logo",
 "/reference:$framework/WPF/PresentationCore.dll","/reference:$framework/WPF/WindowsBase.dll",
 "/reference:$framework/WPF/PresentationFramework.dll",'/reference:System.Xaml.dll','/reference:System.Windows.Forms.dll')
if(!$Preview){
  $payload=Get-Item -LiteralPath $Package
  if($payload.VersionInfo.ProductVersion -ne $version){throw "Expected NSIS $version. Got $($payload.VersionInfo.ProductVersion)"}
  $opts+="/resource:$($payload.FullName),package"
}
$opts+="/resource:$root/src/assets/profile/sakura.jpg,sakura"
$opts=$opts | ForEach-Object { $_.Substring(0,1)+$_.Substring(1).Replace('/','\') }
& "$framework/csc.exe" @opts (Join-Path $PSScriptRoot Setup.cs) (Join-Path $out Build.cs)
if($LASTEXITCODE -ne 0){throw 'Setup build failed'}
Get-Item $file | Select-Object FullName,Length
