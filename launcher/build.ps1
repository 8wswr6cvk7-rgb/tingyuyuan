# Build 听雨园.exe using built-in Windows .NET Framework 4.x C# compiler (no VS / SDK needed)
$ErrorActionPreference = 'Stop'
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
& $csc /nologo /target:winexe /optimize+ /out:"$PSScriptRoot\听雨园.exe" "$PSScriptRoot\Launcher.cs"
Write-Host "Built: $PSScriptRoot\听雨园.exe"
